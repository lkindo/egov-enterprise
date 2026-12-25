package nuri.foundation.core.persistence;

import jakarta.persistence.EntityManager;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.List;
import org.springframework.jdbc.core.JdbcOperations;

/**
 * DB 제품마다 달라야 하는 SQL 의 경계(ADR-0047).
 *
 * <p>Hibernate 가 HQL 로 대신 처리할 수 있는 차이는 여기에 두지 않는다. 이 포트는 벤더마다 문법이 다르거나 벤더 기능을 불러야 하는
 * 일만 맡는다. 포트 밖의 네이티브 SQL·JDBC 문자열에 PostgreSQL 전용 구문을 쓰면 {@code VendorSqlPortabilityLinterTest} 가 막는다.
 *
 * <p>모든 메서드의 식별자·식은 코드에 고정된 문자열만 받는다. 요청 값은 바인딩 자리표시자로만 넘긴다.
 */
public interface VendorSqlDialect {

    /** 행 잠금의 강도. 자식 FK 입력을 함께 막아야 하면 {@link #FOR_UPDATE}, 막지 않아야 하면 {@link #FOR_NO_KEY_UPDATE} 다. */
    enum RowLock { FOR_UPDATE, FOR_NO_KEY_UPDATE }

    /** 파기 경로만 지나는 불변 원장. 키는 트랜잭션 지역 표시의 이름이다. */
    enum LedgerDeletionPermit {
        AUDIT_RETENTION("app.audit_retention"),
        CMS_PURGE("nuri.cms_purge");

        private final String key;

        LedgerDeletionPermit(String key) {
            this.key = key;
        }

        public String key() {
            return key;
        }
    }

    /** upsert 의 한 컬럼과 그 바인딩 이름. */
    record UpsertColumn(String column, String parameter) { }

    /** 정렬이 끝난 조회에 행 수 상한과 건너뛸 수를 붙인다. 두 값은 정수라 문장에 그대로 싣는다. */
    String paginate(String orderedSelect, long limit, long offset);

    /** 조회 결과의 앞 {@code limit} 행만 남긴다. */
    String limit(String select, long limit);

    /** 하위 조회에 행이 있는지 한 행 한 컬럼으로 돌려주는 문장. 결과는 {@code ResultSet#getBoolean} 으로 읽을 수 있다. */
    String existsQuery(String subquery);

    /** 문자열 연결식. 피연산자는 코드에 고정된 SQL 식이다. */
    String concat(String... operands);

    /** {@code haystack} 안에 {@code needle} 이 있으면 참인 조건식. LIKE 와 달리 패턴 문자를 해석하지 않는다. */
    String containsText(String needle, String haystack);

    /** 값을 지정 길이의 문자열로 바꾸는 식. */
    String castToVarchar(String expression, int length);

    /**
     * 행을 잠그며 읽는 문장.
     *
     * @param columns 조회 컬럼
     * @param table   표 이름. 표에 잠금 힌트를 붙이는 벤더가 있어 따로 받는다.
     * @param tail    {@code WHERE}·{@code ORDER BY} 절. 없으면 빈 문자열이다.
     */
    String selectForLock(String columns, String table, String tail, RowLock lock);

    /**
     * 행이 없으면 넣고 있으면 카운터를 더하는 단일 문장. 경합을 DB 가 직렬화한다.
     *
     * @param primaryKeyConstraint 충돌 대상 제약. 컬럼 목록으로 쓰면 PK 순서가 바뀔 때 다른 인덱스를 잡을 수 있다.
     */
    String upsertAddingCounters(String table, String primaryKeyConstraint, List<UpsertColumn> keys,
            List<UpsertColumn> counters, String createdAtColumn, String modifiedAtColumn);

    /** 이후 잠금 대기를 이 트랜잭션 안에서만 제한하는 문장. 커넥션 풀로 새지 않는다. */
    String transactionLockWaitSql(Duration wait);

    /** 트랜잭션이 끝나면 풀리는 응용 잠금. 충돌은 작업을 직렬화할 뿐이다. */
    void lockForTransaction(JdbcOperations jdbc, long key);

    /** {@link #lockForTransaction(JdbcOperations, long)} 과 키 공간이 겹치지 않는 두 정수 키 잠금. */
    void lockForTransaction(JdbcOperations jdbc, int namespace, int key);

    /** 대기 상한을 이 잠금 호출에만 적용해 트랜잭션 응용 잠금을 잡는다. */
    default void lockForTransaction(JdbcOperations jdbc, int namespace, int key, Duration wait) {
        jdbc.execute(transactionLockWaitSql(wait));
        lockForTransaction(jdbc, namespace, key);
    }

    /** 세션 범위 비차단 응용 잠금 시도의 결과. 미지원 운영 DB 는 fail-closed 를 위해 임베디드 H2 와 구분한다. */
    enum SessionLockAttempt {
        ACQUIRED,
        BUSY,
        LOCAL_TEST_FALLBACK,
        UNSUPPORTED
    }

    /**
     * 세션 범위 비차단 응용 잠금을 시도한다.
     *
     * <p>트랜잭션 경계 밖에서 배치를 조율하므로 잠금 수명은 호출자가 전달한 {@code connection} 세션에 묶인다. 호출자는
     * 동일 연결에서 {@link #unlockSession(Connection, int, int)} 으로 해제하고, 해제에 실패하면 연결을 풀에 돌려주지
     * 않고 폐기해야 다른 노드가 다음 주기에 굶지 않는다.
     *
     * <p>임베디드 H2 테스트 DB 에서는 {@link SessionLockAttempt#LOCAL_TEST_FALLBACK} 을, 세션 자문 잠금을 구현하지 않은
     * 운영 벤더에서는 {@link SessionLockAttempt#UNSUPPORTED} 를 반환해 호출자가 다중 노드에서 fail-closed 로 멈추게 한다.
     */
    default SessionLockAttempt tryLockSession(Connection connection, int namespace, int key) throws SQLException {
        return SessionLockAttempt.UNSUPPORTED;
    }

    /** 현재 세션 연결이 {@link #tryLockSession(Connection, int, int)} 으로 잡은 자문 잠금을 계속 보유 중인지 확인한다. */
    default boolean isSessionLockHeld(Connection connection, int namespace, int key) throws SQLException {
        return false;
    }

    /** {@link #tryLockSession(Connection, int, int)} 로 획득한 세션 범위 응용 잠금을 같은 연결에서 해제한다. */
    default boolean unlockSession(Connection connection, int namespace, int key) throws SQLException {
        return false;
    }

    /** 이 트랜잭션에서만 불변 원장의 삭제를 허용한다. 호출자는 쓰기 트랜잭션 안에 있어야 한다. */
    void permitLedgerDeletion(EntityManager entityManager, LedgerDeletionPermit permit);

    /** 현재 스키마에 있는 표의 수를 세는 문장. 이름은 코드에 고정된 소문자 값만 받는다. */
    String countTablesQuery(List<String> tables);

    /** JDBC 제품명에 든 이름. 설정과 실제 DB 가 다르면 기동을 멈춘다. */
    String databaseProductName();

    /** 응답 분류에 쓰는 이 벤더의 오류 번호. 번호의 뜻이 벤더마다 달라 다른 벤더의 표를 쓰면 400·409 가 뒤바뀐다. */
    VendorErrorCodes errorCodes();

    /**
     * 연결 세션이 이 구현의 전제를 지키는지 기동 때 본다. 접속 주소의 세션 변수처럼 설정 한 줄에 기대는 전제가 빠지면 오류 없이 값이 틀어진다.
     * 전제가 드라이버·서버 기본값으로 보장되는 벤더는 볼 것이 없다.
     */
    default void assertSession(JdbcOperations jdbc) {
    }

    /** 불변 원장 삭제 허가가 커밋된 채 남지 않았는지 기동 때 본다. 트랜잭션 지역 설정을 쓰는 벤더는 남을 수 없다. */
    default void assertNoOpenLedgerPermit(JdbcOperations jdbc) {
    }

    /**
     * 이 벤더가 저장하는 시각. 앱이 만든 시각을 토큰으로 저장한 뒤 다시 읽어 Java 에서 같은지 보는 곳(메일 접수 시각, 메모 첫 열람 시각)은 이 값을 만든다 —
     * 아래 자리를 버리고 저장하는 벤더에서는 메모리의 값과 읽은 값이 달라 같은 시도를 다른 시도로 본다. 표준 스키마는 마이크로초({@code timestamp(6)})다.
     */
    default java.time.LocalDateTime storedTimestamp(java.time.LocalDateTime value) {
        return value.truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    }

    /**
     * 이 벤더 스키마에 PostgreSQL 전용으로 검토한 정렬 함수와 그 식 인덱스(V2_167 의 게시 기준일 등)가 있는가. 벤더 번역기는 그 인덱스를
     * 옮기지 않으므로({@code REVIEWED_POSTGRESQL_ONLY_INDEXES}) 다른 벤더는 거짓이다 — 질의가 그 함수를 부르지 않고 이식 가능한 식으로 같은
     * 순서를 계산한다.
     */
    default boolean supportsReviewedOrderingIndexes() {
        return false;
    }

    /**
     * 이 벤더 스키마에 PostgreSQL 전용으로 검토한 생성 열(V2_182 의 게시물검색내용)이 있는가. 벤더 번역기는 그 열을 옮기지 않으므로
     * ({@code REVIEWED_POSTGRESQL_ONLY_COLUMNS}) 다른 벤더는 거짓이고, 질의가 그 열을 부르지 않는다. 엔티티에 매핑하지 않은 열이라 벤더를
     * 모르는 채 부르면 다른 DB 에서 질의가 실패한다.
     */
    default boolean supportsReviewedGeneratedColumns() {
        return false;
    }
}
