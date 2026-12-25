package nuri.foundation.core.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import jakarta.persistence.EntityManager;
import jakarta.persistence.Query;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.util.List;
import nuri.foundation.core.persistence.VendorSqlDialect.LedgerDeletionPermit;
import nuri.foundation.core.persistence.VendorSqlDialect.RowLock;
import nuri.foundation.core.persistence.VendorSqlDialect.SessionLockAttempt;
import nuri.foundation.core.persistence.VendorSqlDialect.UpsertColumn;
import org.hibernate.Session;
import org.hibernate.jdbc.ReturningWork;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcOperations;
import org.springframework.jdbc.core.PreparedStatementSetter;
import org.springframework.jdbc.core.RowCallbackHandler;

/** PostgreSQL 문장은 포트를 만들기 전의 SQL 과 같아야 한다 — 이 시험이 그 문장을 글자 그대로 고정한다(ADR-0047). */
class PostgresqlSqlDialectTest {

    private final VendorSqlDialect dialect = new PostgresqlSqlDialect();

    @Test
    @DisplayName("원장 삭제 허가는 트랜잭션 지역 설정이라 커밋 뒤에 남을 수 없어 기동 때 볼 것이 없다")
    void noOpenPermitToCheckAtStartup() {
        JdbcOperations jdbc = mock(JdbcOperations.class);

        dialect.assertNoOpenLedgerPermit(jdbc);

        org.mockito.Mockito.verifyNoInteractions(jdbc);
    }

    @Test
    @DisplayName("검토한 정렬 함수·식 인덱스(V2_167)는 기준 스키마인 PostgreSQL 에만 있다 — 다른 벤더는 이식 가능한 식으로 정렬한다")
    void onlyPostgresqlHasTheReviewedOrderingIndexes() {
        assertThat(dialect.supportsReviewedOrderingIndexes()).isTrue();
        assertThat(dialect.supportsReviewedGeneratedColumns()).isTrue();
        for (VendorSqlDialect other : List.of(new OracleSqlDialect(), new MariaDbSqlDialect(), new MySqlSqlDialect(),
                new SqlServerSqlDialect(), new CubridSqlDialect())) {
            assertThat(other.supportsReviewedGeneratedColumns()).as(other.databaseProductName()).isFalse();
            assertThat(other.supportsReviewedOrderingIndexes()).as(other.databaseProductName()).isFalse();
        }
    }

    @Test
    @DisplayName("세션 시간대는 드라이버가 JVM 기본 시간대로 맞춰 접속 주소에 기대지 않으므로 기동 때 세션을 묻지 않는다")
    void noSessionPremiseToCheckAtStartup() {
        JdbcOperations jdbc = mock(JdbcOperations.class);

        dialect.assertSession(jdbc);

        org.mockito.Mockito.verifyNoInteractions(jdbc);
    }

    @Test
    @DisplayName("응답 분류는 SQLState 로만 한다 — 다른 벤더의 오류 번호를 빌려 쓰지 않는다")
    void classifiesBySqlStateOnly() {
        assertThat(dialect.errorCodes()).isSameAs(VendorErrorCodes.NONE);
        assertThat(VendorErrorCodes.NONE.invalidValues()).isEmpty();
        assertThat(VendorErrorCodes.NONE.duplicates()).isEmpty();
        assertThat(VendorErrorCodes.NONE.lockFailures()).isEmpty();
        assertThat(VendorErrorCodes.NONE.cancelled()).isEmpty();
    }

    @Test
    @DisplayName("페이징과 상한은 정렬 뒤에 붙는다")
    void pagination() {
        assertThat(dialect.paginate("SELECT a FROM t ORDER BY a", 20, 40)).isEqualTo("SELECT a FROM t ORDER BY a LIMIT 20 OFFSET 40");
        assertThat(dialect.limit("SELECT a FROM t", 5)).isEqualTo("SELECT a FROM t LIMIT 5");
    }

    @Test
    @DisplayName("문자열 식은 PostgreSQL 연산자를 그대로 쓴다")
    void textExpressions() {
        assertThat(dialect.existsQuery("SELECT 1 FROM t WHERE a = ?")).isEqualTo("SELECT EXISTS (SELECT 1 FROM t WHERE a = ?)");
        assertThat(dialect.concat("'/api/'", "m.id")).isEqualTo("'/api/' || m.id");
        assertThat(dialect.containsText(":keyword", "t.nm")).isEqualTo("POSITION(:keyword IN t.nm)>0");
        assertThat(dialect.castToVarchar("menu.menu_sn", 20)).isEqualTo("CAST(menu.menu_sn AS varchar(20))");
    }

    @Test
    @DisplayName("행 잠금은 강도를 지키고 빈 꼬리 절에 공백을 남기지 않는다")
    void rowLocks() {
        assertThat(dialect.selectForLock("a,b", "t", "ORDER BY a", RowLock.FOR_NO_KEY_UPDATE))
                .isEqualTo("SELECT a,b FROM t ORDER BY a FOR NO KEY UPDATE");
        assertThat(dialect.selectForLock("a", "t", "WHERE a=?", RowLock.FOR_UPDATE)).isEqualTo("SELECT a FROM t WHERE a=? FOR UPDATE");
        assertThat(dialect.selectForLock("a", "t", "", RowLock.FOR_UPDATE)).isEqualTo("SELECT a FROM t FOR UPDATE");
    }

    @Test
    @DisplayName("upsert 는 제약 이름으로 충돌을 잡고 NULL 카운터를 0 으로 보고 더한다")
    void upsertAddsCounters() {
        assertThat(dialect.upsertAddingCounters("tb_user_log", "pk_tb_user_log",
                List.of(new UpsertColumn("ocrn_ymd", "ocrnYmd")),
                List.of(new UpsertColumn("crt_cnt", "crtCnt"), new UpsertColumn("err_cnt", "errCnt")), "crt_dt", "mdfcn_dt"))
                .isEqualTo("INSERT INTO tb_user_log (ocrn_ymd, crt_cnt, err_cnt, crt_dt, mdfcn_dt)"
                        + " VALUES (:ocrnYmd, :crtCnt, :errCnt, now(), now())"
                        + " ON CONFLICT ON CONSTRAINT pk_tb_user_log DO UPDATE SET"
                        + " crt_cnt = COALESCE(tb_user_log.crt_cnt, 0) + EXCLUDED.crt_cnt,"
                        + " err_cnt = COALESCE(tb_user_log.err_cnt, 0) + EXCLUDED.err_cnt,"
                        + " mdfcn_dt = now()");
    }

    @Test
    @DisplayName("잠금 대기 상한은 트랜잭션 지역이다")
    void lockWaitIsTransactionLocal() {
        assertThat(dialect.transactionLockWaitSql(Duration.ofSeconds(5))).isEqualTo("SET LOCAL lock_timeout = '5000ms'");
        assertThat(dialect.transactionLockWaitSql(Duration.ofMillis(500))).isEqualTo("SET LOCAL lock_timeout = '500ms'");
    }

    @Test
    @DisplayName("잠금 대기 0 은 PostgreSQL 에서 무제한이라 받지 않는다")
    void lockWaitRejectsValuesThatMeanNoLimit() {
        assertThatThrownBy(() -> dialect.transactionLockWaitSql(Duration.ZERO)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> dialect.transactionLockWaitSql(Duration.ofNanos(1))).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("응용 잠금은 트랜잭션 잠금 함수를 키와 함께 부른다")
    void advisoryLocksBindKeys() throws SQLException {
        JdbcOperations jdbc = mock(JdbcOperations.class);
        ArgumentCaptor<PreparedStatementSetter> setter = ArgumentCaptor.forClass(PreparedStatementSetter.class);

        dialect.lockForTransaction(jdbc, 7L);
        verify(jdbc).query(eq("SELECT pg_advisory_xact_lock(?)"), setter.capture(), any(RowCallbackHandler.class));
        PreparedStatement single = mock(PreparedStatement.class);
        setter.getValue().setValues(single);
        verify(single).setLong(1, 7L);

        dialect.lockForTransaction(jdbc, 3, 4);
        verify(jdbc).query(eq("SELECT pg_advisory_xact_lock(?, ?)"), setter.capture(), any(RowCallbackHandler.class));
        PreparedStatement pair = mock(PreparedStatement.class);
        setter.getValue().setValues(pair);
        verify(pair).setInt(1, 3);
        verify(pair).setInt(2, 4);

        JdbcOperations scopedJdbc = mock(JdbcOperations.class);
        when(scopedJdbc.queryForObject("SELECT current_setting('lock_timeout')", String.class)).thenReturn("250ms");
        dialect.lockForTransaction(scopedJdbc, 3, 4, Duration.ofSeconds(5));
        org.mockito.InOrder order = org.mockito.Mockito.inOrder(scopedJdbc);
        order.verify(scopedJdbc).queryForObject("SELECT current_setting('lock_timeout')", String.class);
        order.verify(scopedJdbc).execute("SET LOCAL lock_timeout = '5000ms'");
        order.verify(scopedJdbc).query(eq("SELECT pg_advisory_xact_lock(?, ?)"), setter.capture(), any(RowCallbackHandler.class));
        order.verify(scopedJdbc).query(eq("SELECT set_config('lock_timeout', ?, true)"), setter.capture(), any(RowCallbackHandler.class));
        PreparedStatement restoreStmt = mock(PreparedStatement.class);
        setter.getValue().setValues(restoreStmt);
        verify(restoreStmt).setString(1, "250ms");

        JdbcOperations nullTimeoutJdbc = mock(JdbcOperations.class);
        when(nullTimeoutJdbc.queryForObject("SELECT current_setting('lock_timeout')", String.class)).thenReturn(null);
        dialect.lockForTransaction(nullTimeoutJdbc, 3, 4, Duration.ofSeconds(5));
        verify(nullTimeoutJdbc, never()).query(eq("SELECT set_config('lock_timeout', ?, true)"), any(PreparedStatementSetter.class), any(RowCallbackHandler.class));

        assertThatThrownBy(() -> dialect.lockForTransaction(scopedJdbc, 3, 4, Duration.ZERO))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("세션 자문 잠금은 PostgreSQL·H2·기타 벤더를 구분해 잠금·보유확인·해제를 수행한다")
    void sessionAdvisoryLocksTargetPostgresH2AndFailClosedElsewhere() throws SQLException {
        Connection pg = mock(Connection.class);
        DatabaseMetaData pgMeta = mock(DatabaseMetaData.class);
        when(pg.getMetaData()).thenReturn(pgMeta);
        when(pgMeta.getDatabaseProductName()).thenReturn("PostgreSQL");
        when(pg.getAutoCommit()).thenReturn(false);

        PreparedStatement tryStmt = mock(PreparedStatement.class);
        ResultSet tryRs = mock(ResultSet.class);
        when(pg.prepareStatement("SELECT pg_try_advisory_lock(?, ?)")).thenReturn(tryStmt);
        when(tryStmt.executeQuery()).thenReturn(tryRs);
        when(tryRs.next()).thenReturn(true);
        when(tryRs.getBoolean(1)).thenReturn(true, false);

        assertThat(dialect.tryLockSession(pg, 11, 22)).isEqualTo(SessionLockAttempt.ACQUIRED);
        assertThat(dialect.tryLockSession(pg, 11, 22)).isEqualTo(SessionLockAttempt.BUSY);
        verify(tryStmt, org.mockito.Mockito.times(2)).setInt(1, 11);
        verify(tryStmt, org.mockito.Mockito.times(2)).setInt(2, 22);
        verify(pg, org.mockito.Mockito.times(2)).commit();

        PreparedStatement heldStmt = mock(PreparedStatement.class);
        ResultSet heldRs = mock(ResultSet.class);
        when(pg.prepareStatement(org.mockito.ArgumentMatchers.contains("pg_locks"))).thenReturn(heldStmt);
        when(heldStmt.executeQuery()).thenReturn(heldRs);
        when(heldRs.next()).thenReturn(true);
        when(heldRs.getBoolean(1)).thenReturn(true, false);

        assertThat(dialect.isSessionLockHeld(pg, 11, 22)).isTrue();
        assertThat(dialect.isSessionLockHeld(pg, 11, 22)).isFalse();
        verify(heldStmt, org.mockito.Mockito.times(2)).setInt(1, 11);
        verify(heldStmt, org.mockito.Mockito.times(2)).setInt(2, 22);
        verify(pg, org.mockito.Mockito.times(4)).commit();

        PreparedStatement unlockStmt = mock(PreparedStatement.class);
        ResultSet unlockRs = mock(ResultSet.class);
        when(pg.prepareStatement("SELECT pg_advisory_unlock(?, ?)")).thenReturn(unlockStmt);
        when(unlockStmt.executeQuery()).thenReturn(unlockRs);
        when(unlockRs.next()).thenReturn(true);
        when(unlockRs.getBoolean(1)).thenReturn(true, false);
        when(pg.getAutoCommit()).thenReturn(true, false);

        assertThat(dialect.unlockSession(pg, 11, 22)).isTrue();
        assertThat(dialect.unlockSession(pg, 11, 22)).isFalse();
        verify(unlockStmt, org.mockito.Mockito.times(2)).setInt(1, 11);
        verify(unlockStmt, org.mockito.Mockito.times(2)).setInt(2, 22);
        verify(pg, org.mockito.Mockito.times(5)).commit();

        Connection h2 = mock(Connection.class);
        DatabaseMetaData h2Meta = mock(DatabaseMetaData.class);
        when(h2.getMetaData()).thenReturn(h2Meta);
        when(h2Meta.getDatabaseProductName()).thenReturn("H2");
        when(h2Meta.getURL()).thenReturn("jdbc:h2:mem:testdb;DB_CLOSE_DELAY=-1");

        assertThat(dialect.tryLockSession(h2, 11, 22)).isEqualTo(SessionLockAttempt.LOCAL_TEST_FALLBACK);
        assertThat(dialect.isSessionLockHeld(h2, 11, 22)).isTrue();
        assertThat(dialect.unlockSession(h2, 11, 22)).isTrue();
        verify(h2, never()).prepareStatement(anyString());

        for (String nonEmbeddedUrl : List.of(
                "jdbc:h2:tcp://localhost/mem:testdb",
                "jdbc:h2:ssl://localhost/mem:testdb",
                "jdbc:h2:file:/tmp/testdb",
                "jdbc:h2:file:/tmp/testdb;AUTO_SERVER=TRUE",
                "jdbc:h2:mem:testdb;AUTO_SERVER=TRUE")) {
            Connection sharedH2 = mock(Connection.class);
            DatabaseMetaData sharedMeta = mock(DatabaseMetaData.class);
            when(sharedH2.getMetaData()).thenReturn(sharedMeta);
            when(sharedMeta.getDatabaseProductName()).thenReturn("H2");
            when(sharedMeta.getURL()).thenReturn(nonEmbeddedUrl);

            assertThat(dialect.tryLockSession(sharedH2, 11, 22))
                    .as("url=%s", nonEmbeddedUrl)
                    .isEqualTo(SessionLockAttempt.UNSUPPORTED);
            assertThat(dialect.isSessionLockHeld(sharedH2, 11, 22)).isFalse();
            assertThat(dialect.unlockSession(sharedH2, 11, 22)).isFalse();
            verify(sharedH2, never()).prepareStatement(anyString());
        }

        Connection nullUrlH2 = mock(Connection.class);
        DatabaseMetaData nullUrlMeta = mock(DatabaseMetaData.class);
        when(nullUrlH2.getMetaData()).thenReturn(nullUrlMeta);
        when(nullUrlMeta.getDatabaseProductName()).thenReturn("H2");
        when(nullUrlMeta.getURL()).thenReturn(null);
        assertThat(dialect.tryLockSession(nullUrlH2, 11, 22)).isEqualTo(SessionLockAttempt.UNSUPPORTED);
        assertThat(dialect.isSessionLockHeld(nullUrlH2, 11, 22)).isFalse();
        assertThat(dialect.unlockSession(nullUrlH2, 11, 22)).isFalse();

        Connection oracle = mock(Connection.class);
        DatabaseMetaData oracleMeta = mock(DatabaseMetaData.class);
        when(oracle.getMetaData()).thenReturn(oracleMeta);
        when(oracleMeta.getDatabaseProductName()).thenReturn("Oracle");

        assertThat(dialect.tryLockSession(oracle, 11, 22)).isEqualTo(SessionLockAttempt.UNSUPPORTED);
        assertThat(dialect.isSessionLockHeld(oracle, 11, 22)).isFalse();
        assertThat(dialect.unlockSession(oracle, 11, 22)).isFalse();
        verify(oracle, never()).prepareStatement(anyString());

        VendorSqlDialect minimalDefaultDialect = new VendorSqlDialect() {
            @Override public String paginate(String orderedSelect, long limit, long offset) { return orderedSelect; }
            @Override public String limit(String select, long limit) { return select; }
            @Override public String existsQuery(String subquery) { return subquery; }
            @Override public String concat(String... operands) { return ""; }
            @Override public String containsText(String needle, String haystack) { return ""; }
            @Override public String castToVarchar(String expression, int length) { return expression; }
            @Override public String selectForLock(String columns, String table, String tail, RowLock lock) { return ""; }
            @Override public String upsertAddingCounters(String table, String pk, List<UpsertColumn> keys,
                    List<UpsertColumn> counters, String createdAtColumn, String modifiedAtColumn) { return ""; }
            @Override public String transactionLockWaitSql(Duration wait) { return ""; }
            @Override public void lockForTransaction(JdbcOperations jdbc, long key) { }
            @Override public void lockForTransaction(JdbcOperations jdbc, int namespace, int key) { }
            @Override public void permitLedgerDeletion(EntityManager em, LedgerDeletionPermit permit) { }
            @Override public String countTablesQuery(List<String> tables) { return ""; }
            @Override public String databaseProductName() { return "CUSTOM"; }
            @Override public VendorErrorCodes errorCodes() { return VendorErrorCodes.NONE; }
        };
        assertThat(minimalDefaultDialect.tryLockSession(oracle, 11, 22)).isEqualTo(SessionLockAttempt.UNSUPPORTED);
        assertThat(minimalDefaultDialect.isSessionLockHeld(oracle, 11, 22)).isFalse();
        assertThat(minimalDefaultDialect.unlockSession(oracle, 11, 22)).isFalse();
        JdbcOperations defaultJdbc = mock(JdbcOperations.class);
        minimalDefaultDialect.lockForTransaction(defaultJdbc, 3, 4, Duration.ofSeconds(5));
        verify(defaultJdbc).execute("");
    }

    @Test
    @DisplayName("원장 허가는 PostgreSQL 에서만 트랜잭션 지역 표시를 켠다 — 트리거가 없는 H2 는 건너뛴다")
    void ledgerPermitIsPostgresOnly() throws SQLException {
        EntityManager postgres = entityManagerOn("PostgreSQL");
        Query query = mock(Query.class);
        when(postgres.createNativeQuery("SELECT set_config(?1, 'on', true)")).thenReturn(query);
        when(query.setParameter(1, "nuri.cms_purge")).thenReturn(query);
        dialect.permitLedgerDeletion(postgres, LedgerDeletionPermit.CMS_PURGE);
        verify(query).getSingleResult();

        EntityManager h2 = entityManagerOn("H2");
        dialect.permitLedgerDeletion(h2, LedgerDeletionPermit.AUDIT_RETENTION);
        verify(h2, never()).createNativeQuery(anyString());
        assertThat(LedgerDeletionPermit.AUDIT_RETENTION.key()).isEqualTo("app.audit_retention");
    }

    @SuppressWarnings("unchecked")
    private static EntityManager entityManagerOn(String product) throws SQLException {
        EntityManager entityManager = mock(EntityManager.class);
        Session session = mock(Session.class);
        Connection connection = mock(Connection.class);
        DatabaseMetaData metaData = mock(DatabaseMetaData.class);
        when(entityManager.unwrap(Session.class)).thenReturn(session);
        when(connection.getMetaData()).thenReturn(metaData);
        when(metaData.getDatabaseProductName()).thenReturn(product);
        when(session.doReturningWork(any(ReturningWork.class)))
                .thenAnswer(call -> call.<ReturningWork<Boolean>>getArgument(0).execute(connection));
        return entityManager;
    }
}
