package nuri.foundation.core.persistence;

import jakarta.persistence.EntityManager;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.hibernate.Session;
import org.springframework.jdbc.core.JdbcOperations;
import org.springframework.jdbc.core.RowCallbackHandler;

/**
 * PostgreSQL 구현. 이 클래스가 돌려주는 문장은 포트를 만들기 전의 SQL 과 같다.
 *
 * <p>단위 시험의 H2 도 이 구현을 쓴다. H2 는 페이징·{@code EXISTS}·연결·잠금 절을 PostgreSQL 호환 문법으로 받는다. 트리거가 없는
 * H2 에서는 원장 표시를 건너뛴다.
 */
public class PostgresqlSqlDialect implements VendorSqlDialect {

    private static final String PRODUCT_NAME = "PostgreSQL";
    private static final String H2_PRODUCT_NAME = "H2";
    private static final String EMBEDDED_H2_MEM_PREFIX = "jdbc:h2:mem:";

    @Override
    public String paginate(String orderedSelect, long limit, long offset) {
        return orderedSelect + " LIMIT " + limit + " OFFSET " + offset;
    }

    @Override
    public String limit(String select, long limit) {
        return select + " LIMIT " + limit;
    }

    @Override
    public String existsQuery(String subquery) {
        return "SELECT EXISTS (" + subquery + ")";
    }

    @Override
    public String concat(String... operands) {
        return String.join(" || ", operands);
    }

    @Override
    public String containsText(String needle, String haystack) {
        return "POSITION(" + needle + " IN " + haystack + ")>0";
    }

    @Override
    public String castToVarchar(String expression, int length) {
        return "CAST(" + expression + " AS varchar(" + length + "))";
    }

    @Override
    public String selectForLock(String columns, String table, String tail, RowLock lock) {
        String clause = lock == RowLock.FOR_NO_KEY_UPDATE ? "FOR NO KEY UPDATE" : "FOR UPDATE";
        String middle = tail.isEmpty() ? "" : " " + tail;
        return "SELECT " + columns + " FROM " + table + middle + " " + clause;
    }

    @Override
    public String upsertAddingCounters(String table, String primaryKeyConstraint, List<UpsertColumn> keys,
            List<UpsertColumn> counters, String createdAtColumn, String modifiedAtColumn) {
        List<UpsertColumn> inserted = Stream.concat(keys.stream(), counters.stream()).toList();
        String columns = inserted.stream().map(UpsertColumn::column).collect(Collectors.joining(", "));
        String values = inserted.stream().map(column -> ":" + column.parameter()).collect(Collectors.joining(", "));
        String additions = counters.stream()
                .map(column -> column.column() + " = COALESCE(" + table + "." + column.column() + ", 0) + EXCLUDED."
                        + column.column())
                .collect(Collectors.joining(", "));
        return "INSERT INTO " + table + " (" + columns + ", " + createdAtColumn + ", " + modifiedAtColumn + ")"
                + " VALUES (" + values + ", now(), now())"
                + " ON CONFLICT ON CONSTRAINT " + primaryKeyConstraint + " DO UPDATE SET " + additions + ", "
                + modifiedAtColumn + " = now()";
    }

    @Override
    public String transactionLockWaitSql(Duration wait) {
        long milliseconds = wait.toMillis();
        if (milliseconds <= 0) {
            throw new IllegalArgumentException("잠금 대기는 1ms 이상이어야 한다 — PostgreSQL 의 0 은 무제한이다: " + wait);
        }
        return "SET LOCAL lock_timeout = '" + milliseconds + "ms'";
    }

    @Override
    public void lockForTransaction(JdbcOperations jdbc, long key) {
        jdbc.query("SELECT pg_advisory_xact_lock(?)", statement -> statement.setLong(1, key),
                (RowCallbackHandler) row -> { });
    }

    @Override
    public void lockForTransaction(JdbcOperations jdbc, int namespace, int key) {
        jdbc.query("SELECT pg_advisory_xact_lock(?, ?)", statement -> {
            statement.setInt(1, namespace);
            statement.setInt(2, key);
        }, (RowCallbackHandler) row -> { });
    }

    @Override
    public void lockForTransaction(JdbcOperations jdbc, int namespace, int key, Duration wait) {
        String waitSql = transactionLockWaitSql(wait);
        String previousTimeout = jdbc.queryForObject("SELECT current_setting('lock_timeout')", String.class);
        jdbc.execute(waitSql);
        // 잠금 획득이 55P03 으로 실패하면 트랜잭션이 이미 aborted 상태라 후속 set_config 없이 즉시 예외를 전파한다.
        lockForTransaction(jdbc, namespace, key);
        if (previousTimeout != null) {
            jdbc.query("SELECT set_config('lock_timeout', ?, true)",
                    statement -> statement.setString(1, previousTimeout),
                    (RowCallbackHandler) row -> { });
        }
    }

    @Override
    public SessionLockAttempt tryLockSession(Connection connection, int namespace, int key) throws SQLException {
        Objects.requireNonNull(connection, "connection");
        if (isEmbeddedInMemoryH2(connection)) {
            return SessionLockAttempt.LOCAL_TEST_FALLBACK;
        }
        DatabaseMetaData metaData = connection.getMetaData();
        String product = metaData != null ? metaData.getDatabaseProductName() : null;
        if (!PRODUCT_NAME.equalsIgnoreCase(product)) {
            return SessionLockAttempt.UNSUPPORTED;
        }
        boolean acquired;
        try (PreparedStatement statement = connection.prepareStatement("SELECT pg_try_advisory_lock(?, ?)")) {
            statement.setInt(1, namespace);
            statement.setInt(2, key);
            try (ResultSet rs = statement.executeQuery()) {
                acquired = rs.next() && rs.getBoolean(1);
            }
        }
        commitIfManual(connection);
        return acquired ? SessionLockAttempt.ACQUIRED : SessionLockAttempt.BUSY;
    }

    @Override
    public boolean isSessionLockHeld(Connection connection, int namespace, int key) throws SQLException {
        Objects.requireNonNull(connection, "connection");
        if (isEmbeddedInMemoryH2(connection)) {
            return true;
        }
        DatabaseMetaData metaData = connection.getMetaData();
        String product = metaData != null ? metaData.getDatabaseProductName() : null;
        if (!PRODUCT_NAME.equalsIgnoreCase(product)) {
            return false;
        }
        boolean held;
        try (PreparedStatement statement = connection.prepareStatement(
                "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = pg_backend_pid()"
                        + " AND locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2 AND granted = true)")) {
            statement.setInt(1, namespace);
            statement.setInt(2, key);
            try (ResultSet rs = statement.executeQuery()) {
                held = rs.next() && rs.getBoolean(1);
            }
        }
        commitIfManual(connection);
        return held;
    }

    @Override
    public boolean unlockSession(Connection connection, int namespace, int key) throws SQLException {
        Objects.requireNonNull(connection, "connection");
        if (isEmbeddedInMemoryH2(connection)) {
            return true;
        }
        DatabaseMetaData metaData = connection.getMetaData();
        String product = metaData != null ? metaData.getDatabaseProductName() : null;
        if (!PRODUCT_NAME.equalsIgnoreCase(product)) {
            return false;
        }
        boolean released;
        try (PreparedStatement statement = connection.prepareStatement("SELECT pg_advisory_unlock(?, ?)")) {
            statement.setInt(1, namespace);
            statement.setInt(2, key);
            try (ResultSet rs = statement.executeQuery()) {
                released = rs.next() && rs.getBoolean(1);
            }
        }
        commitIfManual(connection);
        return released;
    }

    private static boolean isEmbeddedInMemoryH2(Connection connection) throws SQLException {
        DatabaseMetaData metaData = connection.getMetaData();
        if (metaData == null || !H2_PRODUCT_NAME.equalsIgnoreCase(metaData.getDatabaseProductName())) {
            return false;
        }
        String url = metaData.getURL();
        if (url == null) {
            return false;
        }
        String normalized = url.trim().toLowerCase(Locale.ROOT);
        // TCP/SSL/file/AUTO_SERVER 모드는 다중 프로세스 공유가 가능하므로 단일 JVM 테스트용 mem 모드만 폴백을 허용한다.
        return normalized.startsWith(EMBEDDED_H2_MEM_PREFIX) && !normalized.contains("auto_server=true");
    }

    private static void commitIfManual(Connection connection) throws SQLException {
        if (!connection.getAutoCommit()) {
            // 수동 커밋 풀 연결이 자문 잠금 질의 뒤 idle in transaction 상태로 남아 장기 실행 배치를 막지 않게 바로 종료한다.
            connection.commit();
        }
    }

    @Override
    public String countTablesQuery(List<String> tables) {
        String names = tables.stream().map(table -> "'" + table + "'").collect(Collectors.joining(","));
        return "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN (" + names + ")";
    }

    @Override
    public String databaseProductName() {
        return PRODUCT_NAME;
    }

    /** 기준 스키마(PostgreSQL)는 정렬 함수와 식 인덱스를 마이그레이션으로 가진다(V2_167). */
    @Override
    public boolean supportsReviewedOrderingIndexes() {
        return true;
    }

    /** 기준 스키마(PostgreSQL)는 태그를 걷은 본문 열을 마이그레이션으로 가진다(V2_182). */
    @Override
    public boolean supportsReviewedGeneratedColumns() {
        return true;
    }

    /** SQLState 가 위반 종류를 가른다(23514·55P03 등). 드라이버는 오류 번호를 싣지 않는다. */
    @Override
    public VendorErrorCodes errorCodes() {
        return VendorErrorCodes.NONE;
    }

    @Override
    public void permitLedgerDeletion(EntityManager entityManager, LedgerDeletionPermit permit) {
        boolean postgres = entityManager.unwrap(Session.class).doReturningWork(
                connection -> PRODUCT_NAME.equalsIgnoreCase(connection.getMetaData().getDatabaseProductName()));
        if (postgres) {
            entityManager.createNativeQuery("SELECT set_config(?1, 'on', true)").setParameter(1, permit.key()).getSingleResult();
        }
    }
}
