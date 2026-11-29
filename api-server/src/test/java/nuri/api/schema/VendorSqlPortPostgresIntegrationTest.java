package nuri.api.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigInteger;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import javax.sql.DataSource;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import nuri.business.domain.log.LoginLogRepository;
import nuri.business.domain.log.UserLogRepository;
import nuri.business.domain.menu.MenuRepository;
import nuri.business.domain.notification.NotificationRepository;
import nuri.business.domain.system.job.DurableJob;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.service.notification.NotificationRetentionScheduler;
import nuri.business.service.system.job.DurableWorkMetrics;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.persistence.VendorSqlDialect;
import org.hibernate.resource.jdbc.spi.StatementInspector;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.hibernate.autoconfigure.HibernatePropertiesCustomizer;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import nuri.foundation.core.util.ServiceTime;

/**
 * 포트·HQL 로 옮긴 경로가 실제 PostgreSQL 에서 옮기기 전과 같게 도는지 본다(ADR-0047).
 *
 * <p>H2 단위 시험은 잠금 강도·{@code SKIP LOCKED}·벤더 함수를 증명하지 못한다. 그래서 진짜 저장소를 진짜 DB 에 붙여 돌린다.
 */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import({AuthorizationSchemaRehearsalTestConfiguration.class, VendorSqlPortPostgresIntegrationTest.CaptureTestConfiguration.class})
@ActiveProfiles({"test", "tc"})
class VendorSqlPortPostgresIntegrationTest {
    /** Hibernate 가 실제로 보낸 문장을 읽는다. 손으로 쓴 SQL 로 대조하면 HQL 과 어긋나도 모른다. */
    public static class CapturedSql implements StatementInspector {
        final List<String> statements = new CopyOnWriteArrayList<>();

        @Override
        public String inspect(String sql) {
            statements.add(sql);
            return sql;
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    public static class CaptureTestConfiguration {
        @Bean
        CapturedSql capturedSql() {
            return new CapturedSql();
        }

        @Bean
        HibernatePropertiesCustomizer captureStatements(CapturedSql collector) {
            return properties -> properties.put("hibernate.session_factory.statement_inspector", collector);
        }
    }

    private static final String DEPT = "VSQL_DEPT";
    private static final String JOB_TYPE = "VSQL_CLAIM";

    @Autowired private MenuRepository menus;
    @Autowired private DeptManageRepository departments;
    @Autowired private LoginLogRepository logins;
    @Autowired private UserLogRepository userLogs;
    @Autowired private NotificationRepository notifications;
    @Autowired private DurableJobRepository jobs;
    @Autowired private DurableWorkPort durableWork;
    @Autowired private DurableWorkMetrics metrics;
    @Autowired private DistributedSchedulerLock schedulerLock;
    @Autowired private VendorSqlDialect vendorSql;
    @Autowired private PlatformTransactionManager manager;
    @Autowired private DataSource dataSource;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private CapturedSql capturedSql;
    private TransactionTemplate transaction;
    private final List<Long> menuRows = new ArrayList<>();

    @BeforeEach
    void initialize() {
        transaction = new TransactionTemplate(manager);
        jdbc.update("INSERT INTO tb_ognz_info (ognz_id, ognz_nm) VALUES (?, '이식 검증')", DEPT);
        menuRows.add(VendorTestSql.insertKey(jdbc, "INSERT INTO tb_menu_info (menu_nm, menu_ordr, use_yn, modern_route, menu_expln)"
                + " VALUES ('이식 검증', 7, 'Y', '/vsql', '설명')", "menu_sn"));
    }

    @AfterEach
    void cleanup() {
        jdbc.update("DELETE FROM tb_ognz_info WHERE ognz_id = ?", DEPT);
        jdbc.update("DELETE FROM tb_login_log WHERE crt_dt >= TIMESTAMP '2031-01-01'");
        jdbc.update("DELETE FROM tb_sys_job WHERE job_se_nm = ?", JOB_TYPE);
        jdbc.update("DELETE FROM tb_user_log WHERE srvc_nm = 'VSQL_SERVICE'");
        menuRows.forEach(menu -> jdbc.update("DELETE FROM tb_menu_info WHERE menu_sn = ?", menu));
    }

    @Test
    @DisplayName("작업 선점은 잠긴 행을 건너뛰고 다음 행을 준다 — 기다리지 않는다")
    void claimSkipsLockedRows() throws Exception {
        enqueue();
        enqueue();
        LocalDateTime now = ServiceTime.now().plusSeconds(1);
        var executor = Executors.newSingleThreadExecutor();
        try {
            transaction.executeWithoutResult(status -> {
                BigInteger held = jobs.claimNext(now, List.of(JOB_TYPE)).orElseThrow().getJobSn();
                try {
                    Optional<BigInteger> other = executor.submit(() -> new TransactionTemplate(manager).execute(
                            inner -> jobs.claimNext(now, List.of(JOB_TYPE)).map(DurableJob::getJobSn)))
                            .get(5, TimeUnit.SECONDS);
                    assertThat(other).isPresent();
                    assertThat(other.orElseThrow()).isNotEqualTo(held);
                } catch (Exception failure) {
                    throw new AssertionError("잠긴 행을 기다렸다", failure);
                }
            });
        } finally {
            executor.shutdownNow();
        }
    }

    @Test
    @DisplayName("작업 선점은 Hibernate 가 FOR NO KEY UPDATE 로 만들지만, 이 표를 가리키는 FK 가 없어 FOR UPDATE 와 결과가 같다")
    void claimLockStaysEquivalentToForUpdate() throws Exception {
        capturedSql.statements.clear();
        transaction.executeWithoutResult(status -> jobs.claimNext(ServiceTime.now(), List.of(JOB_TYPE)));

        // 시간 지연 없이 실제 집계 SQL 을 다른 스레드에서 같은 수집 창에 넣는다.
        var executor = Executors.newSingleThreadExecutor(runnable -> new Thread(runnable, "vendor-sql-metrics-probe"));
        try {
            executor.submit(metrics::refresh).get(5, TimeUnit.SECONDS);
        } finally {
            executor.shutdownNow();
        }

        var jobStatements = List.copyOf(capturedSql.statements).stream()
                .filter(sql -> sql.toLowerCase(Locale.ROOT).contains("tb_sys_job")).toList();
        assertThat(jobStatements).as("한 선점 SQL 에 두 잠금 절이 모두 있어야 한다")
                .anyMatch(sql -> {
                    String normalized = sql.toLowerCase(Locale.ROOT);
                    return normalized.contains("for no key update") && normalized.contains("skip locked");
                });
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pg_constraint WHERE contype = 'f'"
                + " AND confrelid = 'tb_sys_job'::regclass", Long.class))
                .as("이 표를 가리키는 FK 가 생기면 KEY SHARE 를 쥔 행이 선점되므로 잠금 강도를 다시 정한다").isZero();
        assertThat(jobStatements).as("실제 백그라운드 집계 SQL 도 같은 수집기에 들어온다")
                .anyMatch(sql -> sql.toLowerCase(Locale.ROOT).contains("group by prcs_stts_nm"));
    }

    @Test
    @DisplayName("메뉴 잠금은 자식 FK 의 KEY SHARE 를 막지 않고 다른 쓰기는 막는다")
    void menuLockKeepsNoKeyUpdateStrength() throws SQLException {
        Long menu = menuRows.getFirst();
        assertLockStrength("tb_menu_info", "menu_sn", menu, () ->
                assertThat(menus.findParentLinksForUpdate()).anyMatch(link -> menu.equals(link.getMenuSn())));
        assertLockStrength("tb_menu_info", "menu_sn", menu, () ->
                assertThat(menus.findStructureRowsForUpdate()).anyMatch(row -> menu.equals(row.getMenuSn())));
    }

    @Test
    @DisplayName("메뉴 잠금 조회의 일곱 칸은 잠금 없는 조회와 같다")
    void lockedStructureRowsMatchPlainRows() {
        transaction.executeWithoutResult(status -> {
            var plain = menus.findStructureRows().stream().map(row -> List.of(String.valueOf(row.getMenuSn()),
                    String.valueOf(row.getUpMenuSn()), String.valueOf(row.getMenuOrdr()), String.valueOf(row.getMenuNm()),
                    String.valueOf(row.getUseYn()), String.valueOf(row.getModernRoute()), String.valueOf(row.getMenuExpln()))).toList();
            var locked = menus.findStructureRowsForUpdate().stream().map(row -> List.of(String.valueOf(row.getMenuSn()),
                    String.valueOf(row.getUpMenuSn()), String.valueOf(row.getMenuOrdr()), String.valueOf(row.getMenuNm()),
                    String.valueOf(row.getUseYn()), String.valueOf(row.getModernRoute()), String.valueOf(row.getMenuExpln()))).toList();
            assertThat(locked).isEqualTo(plain);
        });
    }

    @Test
    @DisplayName("부서 잠금도 같은 강도다")
    void departmentLockKeepsNoKeyUpdateStrength() throws SQLException {
        assertLockStrength("tb_ognz_info", "ognz_id", DEPT, () ->
                assertThat(departments.findParentLinksForUpdate()).anyMatch(link -> DEPT.equals(link.getOgnzId())));
    }

    @Test
    @DisplayName("로그인 집계는 성공만 세고, 시작일 0시와 종료일 마지막 소수초를 포함하며 앞뒤 날짜를 뺀다")
    void loginCountsKeepOnlySuccessesThroughTheEndDay() {
        jdbc.update("""
                INSERT INTO tb_login_log(err_ocrn_yn,crt_dt) VALUES
                  ('N',timestamp '2099-09-01 00:00:00'),
                  ('N',timestamp '2099-09-02 23:59:59.999999'),
                  ('Y',timestamp '2099-09-01 12:00:00'),
                  (NULL,timestamp '2099-09-01 13:00:00'),
                  ('N',timestamp '2099-08-31 23:59:59.999999'),
                  ('N',timestamp '2099-09-03 00:00:00')
                """);

        List<Object[]> rows = logins.countLoginsByDate("20990901", "20990902");

        assertThat(rows).hasSize(2);
        assertThat(rows.get(0)[0]).isEqualTo("2099-09-01");
        assertThat(((Number) rows.get(0)[1]).longValue()).as("성공 로그인만 집계하며 실패·미상 시도를 제외한다").isEqualTo(1);
        assertThat(rows.get(1)[0]).isEqualTo("2099-09-02");
        assertThat(((Number) rows.get(1)[1]).longValue()).as("종료일 마지막 소수초를 포함한다").isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_login_log WHERE crt_dt >= timestamp '2099-09-01'"
                + " AND crt_dt < timestamp '2099-09-03'", Long.class)).as("실패·미상 시도 원본 이력을 지우지 않는다").isEqualTo(4);
    }

    @Test
    @DisplayName("로그인 집계 문장은 작성일 인덱스를 쓸 수 있다 — 컬럼을 문자열로 바꿔 비교하지 않는다")
    void loginCountsCanUseTheCreatedAtIndex() {
        capturedSql.statements.clear();
        logins.countLoginsByDate("20260101", "20260102");
        String generated = capturedSql.statements.stream().filter(sql -> sql.contains("tb_login_log")).findFirst().orElseThrow();
        String bound = generated.replaceFirst("\\?", "timestamp '2026-01-01'").replaceFirst("\\?", "timestamp '2026-01-03'");

        transaction.executeWithoutResult(status -> {
            jdbc.execute("SET LOCAL enable_seqscan = off");
            assertThat(String.join("\n", jdbc.queryForList("EXPLAIN " + bound, String.class))).contains("ix_tb_login_log_crt_dt");
        });
    }

    @Test
    @DisplayName("활동 카운터 upsert 는 포트 문장으로 누적하고 NULL 카운터도 잇는다")
    void activityUpsertAccumulates() {
        String user = jdbc.queryForObject("SELECT esntl_id FROM tb_user_info LIMIT 1", String.class);
        userLogs.upsertActivityCounts("20310305", user, "VSQL_SERVICE", "m", 1, 0, 2, 0, 0, 1);
        jdbc.update("UPDATE tb_user_log SET crt_cnt = NULL WHERE srvc_nm = 'VSQL_SERVICE'");
        assertThat(userLogs.upsertActivityCounts("20310305", user, "VSQL_SERVICE", "m", 1, 3, 1, 1, 0, 0)).isEqualTo(1);

        assertThat(jdbc.queryForList("SELECT crt_cnt, mdfcn_cnt, inq_cnt, del_cnt, otpt_cnt, err_cnt FROM tb_user_log WHERE srvc_nm = 'VSQL_SERVICE'"))
                .singleElement().satisfies(row -> assertThat(row.values().stream().map(value -> ((Number) value).intValue()).toList())
                        .containsExactly(1, 3, 3, 1, 0, 1));
    }

    @Test
    @DisplayName("알림 보존 정리는 동시 작업자를 건너뛰고 한 회차에 만료 읽음 10,000건만 삭제한다")
    void notificationRetentionLimitsRowsAndResumesAfterTheLeaseIsReleased() {
        String receiver = "VSN" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        LocalDateTime now = ServiceTime.now();
        LocalDateTime expired = now.minusYears(1);
        jdbc.update("INSERT INTO tb_user_info(esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn,sbscrb_ymd) "
                + "VALUES (?,?,'test-fixture-only',?,'P','N','20260928')", receiver, receiver, receiver);
        try {
            jdbc.update("INSERT INTO tb_user_noti(rcvr_id,noti_ttl_nm,read_yn,crt_dt) "
                    + "SELECT ?, 'expired-read', 'Y', ? FROM generate_series(1, 10001)", receiver, expired);
            jdbc.update("INSERT INTO tb_user_noti(rcvr_id,noti_ttl_nm,read_yn,crt_dt) "
                    + "VALUES (?, 'expired-unread', 'N', ?), (?, 'recent-read', 'Y', ?)",
                    receiver, expired, receiver, now);
            Long lastExpiredId = jdbc.queryForObject(
                    "SELECT max(noti_sn) FROM tb_user_noti WHERE rcvr_id = ? AND noti_ttl_nm = 'expired-read'",
                    Long.class, receiver);

            var worker = notificationRetentionWorker(schedulerLock);
            var peer = notificationRetentionWorker(new DistributedSchedulerLock(dataSource, vendorSql, null));
            assertThat(schedulerLock.runExclusive("notification-retention", peer::purgeReadNotifications)).isTrue();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id = ?", Integer.class, receiver))
                    .isEqualTo(10_003);

            worker.purgeReadNotifications();
            assertThat(jdbc.queryForList(
                    "SELECT noti_sn FROM tb_user_noti WHERE rcvr_id = ? AND noti_ttl_nm = 'expired-read'",
                    Long.class, receiver)).containsExactly(lastExpiredId);

            peer.purgeReadNotifications();
            assertThat(jdbc.queryForList("SELECT noti_ttl_nm FROM tb_user_noti WHERE rcvr_id = ?", String.class, receiver))
                    .containsExactlyInAnyOrder("expired-unread", "recent-read");
        } finally {
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id = ?", receiver);
            jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", receiver);
        }
    }

    private NotificationRetentionScheduler notificationRetentionWorker(DistributedSchedulerLock lock) {
        var worker = new NotificationRetentionScheduler(notifications, manager, lock);
        ReflectionTestUtils.setField(worker, "readMonths", 6);
        return worker;
    }

    @Test
    @DisplayName("스케줄러 분산 자문 잠금은 정확한 키로 다른 인스턴스 실행을 차단하고 수동 커밋에서도 idle in transaction 을 남기지 않는다")
    void schedulerAdvisoryLockSerializesAcrossConnectionsAndReleasesCleanly() throws Exception {
        String lockName = "pg-it-scheduler-" + UUID.randomUUID();
        int key = DistributedSchedulerLock.lockKey(lockName);
        DistributedSchedulerLock peerNodeLock = new DistributedSchedulerLock(dataSource, vendorSql, null);
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicBoolean peerRanWhileHeld = new AtomicBoolean();
        AtomicBoolean peerRanAfterRelease = new AtomicBoolean();

        var executor = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> owner = executor.submit(() -> schedulerLock.runExclusive(lockName, lease -> {
                assertThat(lease.isHeld()).isTrue();
                entered.countDown();
                try {
                    assertThat(release.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }));
            assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();

            Integer heldCount = jdbc.queryForObject(
                    "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid "
                            + "WHERE l.locktype = 'advisory' AND l.classid = ? AND l.objid = ? AND l.objsubid = 2 "
                            + "AND l.granted = true AND a.state = 'idle'",
                    Integer.class,
                    DistributedSchedulerLock.SCHEDULER_NAMESPACE,
                    key);
            assertThat(heldCount).isEqualTo(1);

            boolean peerOutcome = peerNodeLock.runExclusive(lockName, () -> peerRanWhileHeld.set(true));
            assertThat(peerOutcome).isFalse();
            assertThat(peerRanWhileHeld).isFalse();

            release.countDown();
            assertThat(owner.get(5, TimeUnit.SECONDS)).isTrue();

            boolean afterReleaseOutcome = peerNodeLock.runExclusive(lockName, () -> peerRanAfterRelease.set(true));
            assertThat(afterReleaseOutcome).isTrue();
            assertThat(peerRanAfterRelease).isTrue();
        } finally {
            release.countDown();
            executor.shutdownNow();
        }

        // 수동 커밋(autoCommit=false) 연결에서도 자문 잠금·보유확인·해제 직후 트랜잭션이 열려 남지 않아야 한다.
        String manualLock = "pg-it-manual-" + UUID.randomUUID();
        int manualKey = DistributedSchedulerLock.lockKey(manualLock);
        try (Connection manualConn = dataSource.getConnection()) {
            manualConn.setAutoCommit(false);
            assertThat(vendorSql.tryLockSession(manualConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, manualKey))
                    .isEqualTo(VendorSqlDialect.SessionLockAttempt.ACQUIRED);
            assertThat(vendorSql.isSessionLockHeld(manualConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, manualKey))
                    .isTrue();
            Integer ownerPid = jdbc.queryForObject(
                    "SELECT l.pid FROM pg_locks l WHERE l.locktype = 'advisory' "
                            + "AND l.classid = ? AND l.objid = ? AND l.objsubid = 2 AND l.granted = true",
                    Integer.class,
                    DistributedSchedulerLock.SCHEDULER_NAMESPACE,
                    manualKey);
            String state = jdbc.queryForObject("SELECT state FROM pg_stat_activity WHERE pid = ?", String.class, ownerPid);
            assertThat(state).isEqualTo("idle");
            assertThat(vendorSql.unlockSession(manualConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, manualKey))
                    .isTrue();
        }
    }

    @Test
    @DisplayName("자문 잠금 보유 세션이 DB 측에서 강제 종료되면 LockLease 가 즉시 상실을 감지하고 다른 노드가 새 잠금을 획득할 수 있다")
    void schedulerAdvisoryLockDetectsTerminatedSessionAndAllowsPeerRecovery() throws Exception {
        String lockName = "pg-it-terminate-" + UUID.randomUUID();
        int key = DistributedSchedulerLock.lockKey(lockName);
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch terminated = new CountDownLatch(1);
        AtomicBoolean leaseAfterKill = new AtomicBoolean(true);

        var executor = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> owner = executor.submit(() -> schedulerLock.runExclusive(lockName, lease -> {
                entered.countDown();
                try {
                    assertThat(terminated.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                leaseAfterKill.set(lease.isHeld());
            }));
            assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();

            Integer ownerPid = jdbc.queryForObject(
                    "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2 AND granted = true",
                    Integer.class,
                    DistributedSchedulerLock.SCHEDULER_NAMESPACE,
                    key);
            assertThat(ownerPid).isNotNull();
            assertThat(jdbc.queryForObject("SELECT pg_terminate_backend(?)", Boolean.class, ownerPid)).isTrue();
            org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(5)).until(() ->
                    jdbc.queryForObject(
                            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2",
                            Integer.class,
                            DistributedSchedulerLock.SCHEDULER_NAMESPACE,
                            key) == 0);

            terminated.countDown();
            assertThat(owner.get(5, TimeUnit.SECONDS)).isTrue();
            assertThat(leaseAfterKill).isFalse();

            DistributedSchedulerLock peerNode = new DistributedSchedulerLock(dataSource, vendorSql, null);
            AtomicBoolean peerRan = new AtomicBoolean();
            assertThat(peerNode.runExclusive(lockName, () -> peerRan.set(true))).isTrue();
            assertThat(peerRan).isTrue();
        } finally {
            terminated.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    @DisplayName("자문 잠금 해제에 실패하면 연결을 풀에서 폐기해 pg_locks 에서 잠금이 사라지고 다른 노드가 획득할 수 있다")
    void schedulerAdvisoryLockEvictsConnectionWhenUnlockFails() {
        String lockName = "pg-it-evict-" + UUID.randomUUID();
        int key = DistributedSchedulerLock.lockKey(lockName);
        VendorSqlDialect failingUnlockDialect = new VendorSqlDialect() {
            private final VendorSqlDialect delegate = vendorSql;

            @Override public String paginate(String orderedSelect, long limit, long offset) { return delegate.paginate(orderedSelect, limit, offset); }
            @Override public String limit(String select, long limit) { return delegate.limit(select, limit); }
            @Override public String existsQuery(String subquery) { return delegate.existsQuery(subquery); }
            @Override public String concat(String... operands) { return delegate.concat(operands); }
            @Override public String containsText(String needle, String haystack) { return delegate.containsText(needle, haystack); }
            @Override public String castToVarchar(String expression, int length) { return delegate.castToVarchar(expression, length); }
            @Override public String selectForLock(String columns, String table, String tail, RowLock lock) { return delegate.selectForLock(columns, table, tail, lock); }
            @Override public String upsertAddingCounters(String table, String primaryKeyConstraint, List<UpsertColumn> keys, List<UpsertColumn> counters, String createdAtColumn, String modifiedAtColumn) { return delegate.upsertAddingCounters(table, primaryKeyConstraint, keys, counters, createdAtColumn, modifiedAtColumn); }
            @Override public String transactionLockWaitSql(Duration wait) { return delegate.transactionLockWaitSql(wait); }
            @Override public void lockForTransaction(org.springframework.jdbc.core.JdbcOperations jdbcOps, long key) { delegate.lockForTransaction(jdbcOps, key); }
            @Override public void lockForTransaction(org.springframework.jdbc.core.JdbcOperations jdbcOps, int namespace, int key) { delegate.lockForTransaction(jdbcOps, namespace, key); }
            @Override public void permitLedgerDeletion(jakarta.persistence.EntityManager entityManager, LedgerDeletionPermit permit) { delegate.permitLedgerDeletion(entityManager, permit); }
            @Override public String countTablesQuery(List<String> tables) { return delegate.countTablesQuery(tables); }
            @Override public String databaseProductName() { return delegate.databaseProductName(); }
            @Override public nuri.foundation.core.persistence.VendorErrorCodes errorCodes() { return delegate.errorCodes(); }

            @Override
            public SessionLockAttempt tryLockSession(Connection connection, int namespace, int lockKey) throws SQLException {
                return delegate.tryLockSession(connection, namespace, lockKey);
            }

            @Override
            public boolean isSessionLockHeld(Connection connection, int namespace, int lockKey) throws SQLException {
                return delegate.isSessionLockHeld(connection, namespace, lockKey);
            }

            @Override
            public boolean unlockSession(Connection connection, int namespace, int lockKey) {
                return false;
            }
        };

        DistributedSchedulerLock failingUnlockNode = new DistributedSchedulerLock(dataSource, failingUnlockDialect, null);
        assertThat(failingUnlockNode.runExclusive(lockName, () -> { })).isTrue();

        DistributedSchedulerLock peerNode = new DistributedSchedulerLock(dataSource, vendorSql, null);
        AtomicBoolean peerRan = new AtomicBoolean();
        org.awaitility.Awaitility.await()
                .atMost(Duration.ofSeconds(5))
                .pollInterval(Duration.ofMillis(25))
                .untilAsserted(() -> {
                    Integer remainingLocks = jdbc.queryForObject(
                            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2",
                            Integer.class,
                            DistributedSchedulerLock.SCHEDULER_NAMESPACE,
                            key);
                    assertThat(remainingLocks).isZero();
                });
        assertThat(peerNode.runExclusive(lockName, () -> peerRan.set(true))).isTrue();
        assertThat(peerRan).isTrue();
    }

    @Test
    @DisplayName("실제 PostgreSQL 소형 풀(max=2)에서 잠금 연결과 작업 연결이 기아 없이 공존하고 max=1 은 즉시 fail-closed 로 건너뛴다")
    void schedulerLockPreventsPoolStarvationAgainstRealPostgres() throws Exception {
        HikariDataSource mainHikari = dataSource.unwrap(HikariDataSource.class);
        HikariConfig twoConfig = new HikariConfig();
        twoConfig.setJdbcUrl(mainHikari.getJdbcUrl());
        twoConfig.setUsername(mainHikari.getUsername());
        twoConfig.setPassword(mainHikari.getPassword());
        twoConfig.setMaximumPoolSize(2);
        twoConfig.setMinimumIdle(1);
        twoConfig.setConnectionTimeout(1500);

        HikariConfig oneConfig = new HikariConfig();
        oneConfig.setJdbcUrl(mainHikari.getJdbcUrl());
        oneConfig.setUsername(mainHikari.getUsername());
        oneConfig.setPassword(mainHikari.getPassword());
        oneConfig.setMaximumPoolSize(1);
        oneConfig.setMinimumIdle(1);
        oneConfig.setConnectionTimeout(1500);

        try (HikariDataSource pool2 = new HikariDataSource(twoConfig);
             HikariDataSource pool1 = new HikariDataSource(oneConfig)) {
            DistributedSchedulerLock lockOnOne = new DistributedSchedulerLock(pool1, vendorSql, null);
            assertThat(lockOnOne.runExclusive("pg-it-pool1-" + UUID.randomUUID(), () -> { })).isFalse();

            DistributedSchedulerLock lockOnTwo = new DistributedSchedulerLock(pool2, vendorSql, null);
            CountDownLatch entered = new CountDownLatch(1);
            CountDownLatch release = new CountDownLatch(1);
            AtomicInteger workResult = new AtomicInteger();

            var executor = Executors.newSingleThreadExecutor();
            try {
                Future<Boolean> first = executor.submit(() -> lockOnTwo.runExclusive("pg-it-pool2-a-" + UUID.randomUUID(), lease -> {
                    try (Connection workConn = pool2.getConnection();
                         PreparedStatement ps = workConn.prepareStatement("SELECT 1");
                         ResultSet rs = ps.executeQuery()) {
                        assertThat(rs.next()).isTrue();
                        workResult.set(rs.getInt(1));
                    } catch (SQLException e) {
                        throw new AssertionError(e);
                    } finally {
                        entered.countDown();
                    }
                    try {
                        assertThat(release.await(5, TimeUnit.SECONDS)).isTrue();
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                }));
                assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(workResult.get()).isEqualTo(1);

                // maxPoolSize=2 이므로 동시 잠금 슬롯 1개가 사용 중인 동안 두 번째 다른 잠금은 작업용 연결을 굶기지 않도록 건너뛴다.
                assertThat(lockOnTwo.runExclusive("pg-it-pool2-b-" + UUID.randomUUID(), () -> { })).isFalse();

                release.countDown();
                assertThat(first.get(5, TimeUnit.SECONDS)).isTrue();
                assertThat(lockOnTwo.runExclusive("pg-it-pool2-b-" + UUID.randomUUID(), () -> { })).isTrue();
            } finally {
                release.countDown();
                executor.shutdownNow();
            }
        }
    }

    @Test
    @DisplayName("배치 트랜잭션 도중 SCHD 세션이 강제 종료되어도 SCHW 배리어가 두 노드의 DML 중첩을 막고 직렬화한다")
    void schedulerBarrierSerializesInFlightBatchTransactionWhenSessionTerminatedMidBatch() throws Exception {
        String lockName = "pg-it-barrier-" + UUID.randomUUID();
        int key = DistributedSchedulerLock.lockKey(lockName);

        // 테스트 프로파일 기본 풀(max=4)에서 두 노드가 각 2연결씩 쓰면 관측 쿼리가 풀 고갈로 막히므로
        // 실제 다중 인스턴스와 동일하게 두 번째 노드는 별도 Hikari 풀을 사용한다.
        HikariDataSource mainHikari = dataSource.unwrap(HikariDataSource.class);
        HikariConfig peerConfig = new HikariConfig();
        peerConfig.setJdbcUrl(mainHikari.getJdbcUrl());
        peerConfig.setUsername(mainHikari.getUsername());
        peerConfig.setPassword(mainHikari.getPassword());
        peerConfig.setMaximumPoolSize(4);
        peerConfig.setMinimumIdle(1);
        peerConfig.setConnectionTimeout(3000);

        CountDownLatch workerAEnteredTx = new CountDownLatch(1);
        CountDownLatch allowWorkerACommit = new CountDownLatch(1);
        CountDownLatch workerBStarted = new CountDownLatch(1);
        CopyOnWriteArrayList<String> events = new CopyOnWriteArrayList<>();
        AtomicBoolean workerBEnteredDml = new AtomicBoolean();
        AtomicBoolean workerASecondBatchProceeded = new AtomicBoolean(true);
        AtomicBoolean workerBBarrierSucceeded = new AtomicBoolean();

        var executor = Executors.newFixedThreadPool(2);
        try (HikariDataSource peerDataSource = new HikariDataSource(peerConfig)) {
            DistributedSchedulerLock peerNode = new DistributedSchedulerLock(peerDataSource, vendorSql, null);
            TransactionTemplate peerTransaction = new TransactionTemplate(
                    new org.springframework.jdbc.datasource.DataSourceTransactionManager(peerDataSource));

            Future<Boolean> workerA = executor.submit(() -> schedulerLock.runExclusive(lockName, lease -> {
                transaction.executeWithoutResult(status -> {
                    assertThat(lease.acquireTransactionBarrier(status)).isTrue();
                    events.add("A:batch1-start");
                    workerAEnteredTx.countDown();
                    try {
                        assertThat(allowWorkerACommit.await(10, TimeUnit.SECONDS)).isTrue();
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new AssertionError(e);
                    }
                    events.add("A:batch1-commit");
                });
                transaction.executeWithoutResult(status -> {
                    boolean proceeded = lease.acquireTransactionBarrier(status);
                    workerASecondBatchProceeded.set(proceeded);
                    if (proceeded) {
                        events.add("A:batch2-unexpected");
                    } else {
                        assertThat(status.isRollbackOnly()).isTrue();
                    }
                });
            }));

            assertThat(workerAEnteredTx.await(5, TimeUnit.SECONDS)).isTrue();
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2 AND granted = true",
                    Integer.class, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key)).isEqualTo(1);
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2 AND granted = true",
                    Integer.class, DistributedSchedulerLock.SCHEDULER_WORK_NAMESPACE, key)).isEqualTo(1);

            Integer workerASessionPid = jdbc.queryForObject(
                    "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2 AND granted = true",
                    Integer.class, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key);
            assertThat(jdbc.queryForObject("SELECT pg_terminate_backend(?)", Boolean.class, workerASessionPid)).isTrue();
            org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(5)).until(() ->
                    jdbc.queryForObject(
                            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2",
                            Integer.class, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key) == 0);

            Future<Boolean> workerB = executor.submit(() -> peerNode.runExclusive(lockName, lease -> {
                workerBStarted.countDown();
                peerTransaction.executeWithoutResult(status -> {
                    boolean acquired = lease.acquireTransactionBarrier(status);
                    workerBBarrierSucceeded.set(acquired);
                    if (acquired) {
                        workerBEnteredDml.set(true);
                        events.add("B:batch1-dml");
                    }
                });
            }));

            assertThat(workerBStarted.await(5, TimeUnit.SECONDS)).isTrue();
            org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(3)).until(() ->
                    jdbc.queryForObject(
                            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND objsubid = 2 AND granted = false",
                            Integer.class, DistributedSchedulerLock.SCHEDULER_WORK_NAMESPACE, key) == 1);
            assertThat(workerBEnteredDml).isFalse();

            allowWorkerACommit.countDown();
            assertThat(workerA.get(10, TimeUnit.SECONDS)).isTrue();
            assertThat(workerB.get(10, TimeUnit.SECONDS)).isTrue();
            assertThat(workerASecondBatchProceeded).isFalse();
            assertThat(workerBBarrierSucceeded).isTrue();
            assertThat(events).containsExactly("A:batch1-start", "A:batch1-commit", "B:batch1-dml");
        } finally {
            allowWorkerACommit.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    @DisplayName("다른 트랜잭션이 SCHW 배리어를 오래 점유해 lock_timeout 이 초과되면 배치를 롤백 전용으로 표시하고 예외 없이 종료한다")
    void schedulerBarrierRollsBackCleanlyOnLockTimeout() throws Exception {
        String lockName = "pg-it-barrier-timeout-" + UUID.randomUUID();
        int key = DistributedSchedulerLock.lockKey(lockName);
        CountDownLatch holderLocked = new CountDownLatch(1);
        CountDownLatch releaseHolder = new CountDownLatch(1);
        AtomicBoolean holderSawRollback = new AtomicBoolean();

        var executor = Executors.newSingleThreadExecutor();
        try {
            Future<?> holder = executor.submit(() -> transaction.executeWithoutResult(status -> {
                vendorSql.lockForTransaction(jdbc, DistributedSchedulerLock.SCHEDULER_WORK_NAMESPACE, key);
                holderLocked.countDown();
                try {
                    assertThat(releaseHolder.await(12, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    holderSawRollback.set(true);
                }
            }));
            assertThat(holderLocked.await(5, TimeUnit.SECONDS)).isTrue();

            AtomicBoolean barrierAcquired = new AtomicBoolean(true);
            AtomicBoolean statusRollbackOnly = new AtomicBoolean(false);
            AtomicBoolean bodyReached = new AtomicBoolean(false);
            assertThat(schedulerLock.runExclusive(lockName, lease -> transaction.executeWithoutResult(status -> {
                boolean acquired = lease.acquireTransactionBarrier(status);
                barrierAcquired.set(acquired);
                statusRollbackOnly.set(status.isRollbackOnly());
                if (acquired) {
                    bodyReached.set(true);
                }
            }))).isTrue();

            assertThat(barrierAcquired).isFalse();
            assertThat(statusRollbackOnly).isTrue();
            assertThat(bodyReached).isFalse();

            releaseHolder.countDown();
            holder.get(5, TimeUnit.SECONDS);
            assertThat(holderSawRollback).isFalse();
        } finally {
            releaseHolder.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    @DisplayName("SCHW 배리어 획득 직후 트랜잭션의 기존 lock_timeout 설정이 그대로 복원되어 후속 삭제 DML 에 5초 제한이 새지 않는다")
    void schedulerBarrierRestoresPreviousLockTimeoutInsideTransaction() {
        String lockName = "pg-it-timeout-restore-" + UUID.randomUUID();
        assertThat(schedulerLock.runExclusive(lockName, lease -> {
            transaction.executeWithoutResult(status -> {
                assertThat(jdbc.queryForObject("SELECT current_setting('lock_timeout')", String.class)).isEqualTo("0");
                assertThat(lease.acquireTransactionBarrier(status)).isTrue();
                assertThat(jdbc.queryForObject("SELECT current_setting('lock_timeout')", String.class)).isEqualTo("0");
            });
            transaction.executeWithoutResult(status -> {
                jdbc.execute("SET LOCAL lock_timeout = '250ms'");
                assertThat(lease.acquireTransactionBarrier(status)).isTrue();
                assertThat(jdbc.queryForObject("SELECT current_setting('lock_timeout')", String.class)).isEqualTo("250ms");
            });
        })).isTrue();
    }

    private void enqueue() {
        transaction.executeWithoutResult(status ->
                durableWork.enqueue(new DurableWork(UUID.randomUUID(), JOB_TYPE, "vendor-sql-claim")));
    }

    /** 잠금을 쥔 채 다른 연결로 본다. FK 검사의 KEY SHARE 는 지나가고 쓰기 잠금은 막혀야 NO KEY UPDATE 다. */
    private void assertLockStrength(String table, String key, Object id, Runnable lock) throws SQLException {
        String keyShare = "SELECT 1 FROM " + table + " WHERE " + key + " = ? FOR KEY SHARE";
        String update = "SELECT 1 FROM " + table + " WHERE " + key + " = ? FOR UPDATE";
        transaction.executeWithoutResult(status -> {
            lock.run();
            try (Connection other = dataSource.getConnection()) {
                other.setAutoCommit(false);
                try (var timeout = other.createStatement()) {
                    timeout.execute("SET LOCAL lock_timeout = '300ms'");
                }
                try (var share = other.prepareStatement(keyShare)) {
                    share.setObject(1, id);
                    assertThat(share.executeQuery().next()).isTrue();
                }
                assertThatThrownBy(() -> {
                    try (var strong = other.prepareStatement(update)) {
                        strong.setObject(1, id);
                        strong.executeQuery();
                    }
                }).isInstanceOf(SQLException.class).hasMessageContaining("lock");
                other.rollback();
            } catch (SQLException failure) {
                throw new AssertionError(failure);
            }
        });
    }
}
