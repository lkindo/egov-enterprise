package nuri.foundation.core.ratelimit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.SimpleTransactionStatus;

@DisplayName("JdbcUserRateLimitStore 단위 테스트")
class JdbcUserRateLimitStoreTest {

    private JdbcTemplate jdbcTemplate;
    private PlatformTransactionManager transactionManager;
    private VendorSqlDialect vendorSql;
    private AtomicReference<Instant> currentInstant;
    private JdbcUserRateLimitStore store;

    @BeforeEach
    void setUp() {
        jdbcTemplate = mock(JdbcTemplate.class);
        transactionManager = mock(PlatformTransactionManager.class);
        when(transactionManager.getTransaction(any(TransactionDefinition.class)))
                .thenReturn(new SimpleTransactionStatus());
        vendorSql = mock(VendorSqlDialect.class);
        currentInstant = new AtomicReference<>(Instant.parse("2026-12-03T00:00:00Z"));
        Clock mutableClock = new Clock() {
            @Override
            public ZoneId getZone() {
                return ServiceTime.ZONE;
            }

            @Override
            public Clock withZone(java.time.ZoneId zone) {
                return this;
            }

            @Override
            public Instant instant() {
                return currentInstant.get();
            }
        };
        store = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql, mutableClock);
    }

    @Test
    void quotaMetricReportsTheSelectedStoreWithoutReadingUserBuckets() {
        var registry = new io.micrometer.prometheusmetrics.PrometheusMeterRegistry(
                io.micrometer.prometheusmetrics.PrometheusConfig.DEFAULT);
        try {
            new DispatchQuotaMetrics(store).bindTo(registry);
            assertThat(registry.scrape()).contains("nuri_dispatch_quota_jdbc 1.0");
            registry.clear();
            new DispatchQuotaMetrics(new InMemoryUserRateLimitStore(System::nanoTime, 10)).bindTo(registry);
            assertThat(registry.scrape()).contains("nuri_dispatch_quota_jdbc 0.0");
            org.mockito.Mockito.verifyNoInteractions(jdbcTemplate);
        } finally {
            registry.close();
        }
    }

    @Test
    @DisplayName("0 이하 요청과 한도 초과 배치는 DB 접근 없이 판정한다")
    void fastPathValidationsAvoidDatabaseRoundTrips() {
        long window = Duration.ofHours(1).toNanos();

        assertThat(store.canConsume("mail", "user1", 0, 5, window)).isTrue();
        assertThat(store.canConsume("mail", "user1", 6, 5, window)).isFalse();

        UserRateLimitStore.ReserveResult noop = store.tryReserve("mail", "user1", 0, 5, window);
        assertThat(noop.isReserved()).isTrue();
        noop.reservation().release();

        UserRateLimitStore.ReserveResult oversized = store.tryReserve("mail", "user1", 6, 5, window);
        assertThat(oversized.isReserved()).isFalse();
        assertThat(oversized.rejectReason()).isEqualTo(UserRateLimitStore.RejectReason.OVERSIZED_BATCH);

        verify(vendorSql, never()).lockForTransaction(any(), anyInt(), anyInt(), any());
    }

    @Test
    @DisplayName("예약 시 트랜잭션 자문 잠금·만료 정리·합계 검사·삽입 후 idempotent release 를 수행한다")
    void tryReserveAcquiresLockPrunesExpiredInsertsAndSupportsIdempotentRelease() {
        long window = Duration.ofHours(1).toNanos();
        String expectedNs = JdbcUserRateLimitStore.storageKey("mail", 100);
        String expectedActor = JdbcUserRateLimitStore.storageKey("user1", 50);
        when(jdbcTemplate.queryForObject(anyString(), eq(Long.class), eq(expectedNs), eq(expectedActor), any(Timestamp.class)))
                .thenReturn(2L);
        when(jdbcTemplate.update(any(PreparedStatementCreator.class), any(KeyHolder.class))).thenAnswer(inv -> {
            KeyHolder keyHolder = inv.getArgument(1);
            keyHolder.getKeyList().add(Map.of("dmnd_sn", 42L));
            return 1;
        });

        UserRateLimitStore.ReserveResult result = store.tryReserve("mail", "user1", 3, 5, window);

        assertThat(result.isReserved()).isTrue();
        verify(vendorSql).lockForTransaction(
                eq(jdbcTemplate),
                eq(JdbcUserRateLimitStore.LOCK_NAMESPACE),
                eq(JdbcUserRateLimitStore.advisoryLockKey(expectedNs, expectedActor)),
                eq(JdbcUserRateLimitStore.LOCK_WAIT));
        verify(jdbcTemplate).update(
                eq("delete from tb_sys_rate_lmt where se_nm = ? and mng_no = ? and expry_dt <= ?"),
                eq(expectedNs),
                eq(expectedActor),
                any(Timestamp.class));

        result.reservation().release();
        verify(jdbcTemplate, times(1))
                .update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(42L));
        result.reservation().release();

        verify(jdbcTemplate, times(1))
                .update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(42L));
    }

    @Test
    @DisplayName("예약 행 삽입은 저장 키·건수·창 만료 시각·작성자·현재 시각을 자리마다 바인딩하고 그 문장을 돌려준다")
    void insertBindsEveryColumnOfTheReservationRow() throws Exception {
        long window = Duration.ofMinutes(30).toNanos();
        String expectedNs = JdbcUserRateLimitStore.storageKey("mail", 100);
        String expectedActor = JdbcUserRateLimitStore.storageKey("user1", 50);
        when(jdbcTemplate.queryForObject(anyString(), eq(Long.class), eq(expectedNs), eq(expectedActor), any(Timestamp.class)))
                .thenReturn(0L);
        AtomicReference<PreparedStatementCreator> creator = new AtomicReference<>();
        when(jdbcTemplate.update(any(PreparedStatementCreator.class), any(KeyHolder.class))).thenAnswer(inv -> {
            creator.set(inv.getArgument(0));
            KeyHolder keyHolder = inv.getArgument(1);
            keyHolder.getKeyList().add(Map.of("dmnd_sn", 7L));
            return 1;
        });

        assertThat(store.tryReserve("mail", "user1", 5, 5, window).isReserved())
                .as("요청 건수가 상한과 같으면 한 번에 예약할 수 있다").isTrue();

        Connection connection = mock(Connection.class);
        PreparedStatement statement = mock(PreparedStatement.class);
        when(connection.prepareStatement(anyString(), any(String[].class))).thenReturn(statement);
        assertThat(creator.get().createPreparedStatement(connection)).isSameAs(statement);

        Instant now = currentInstant.get();
        Timestamp nowTs = Timestamp.valueOf(ServiceTime.toLocal(now));
        Timestamp expiresAt = Timestamp.valueOf(ServiceTime.toLocal(now.plusNanos(window)));
        verify(connection).prepareStatement(anyString(), eq(new String[] {"dmnd_sn"}));
        verify(statement).setString(1, expectedNs);
        verify(statement).setString(2, expectedActor);
        verify(statement).setInt(3, 5);
        verify(statement).setTimestamp(4, expiresAt);
        verify(statement).setString(5, "SYSTEM");
        verify(statement).setTimestamp(6, nowTs);
        verify(statement).setString(7, "SYSTEM");
        verify(statement).setTimestamp(8, nowTs);
    }

    @Test
    @DisplayName("소비 가능 여부는 읽기 전용 참여 트랜잭션에서 현재 창 합계에 요청 건수를 더해 상한과 비교한다")
    void canConsumeComparesActiveSumPlusCountInReadOnlySupportingTransaction() {
        long window = Duration.ofHours(1).toNanos();
        String ns = JdbcUserRateLimitStore.storageKey("mail", 100);
        String actor = JdbcUserRateLimitStore.storageKey("user1", 50);
        when(jdbcTemplate.queryForObject(anyString(), eq(Long.class), eq(ns), eq(actor), any(Timestamp.class)))
                .thenReturn(3L);

        assertThat(store.canConsume("mail", "user1", 2, 5, window)).as("3 + 2 = 상한 5").isTrue();
        assertThat(store.canConsume("mail", "user1", 3, 5, window)).as("3 + 3 > 상한 5").isFalse();
        assertThat(store.canConsume("mail", "user1", 1, 3, window)).as("한 건도 DB 합계로 판정한다").isFalse();

        when(jdbcTemplate.queryForObject(anyString(), eq(Long.class), eq(ns), eq(actor), any(Timestamp.class)))
                .thenReturn(0L);
        assertThat(store.canConsume("mail", "user1", 5, 5, window)).as("상한과 같은 건수는 소비할 수 있다").isTrue();
        when(jdbcTemplate.queryForObject(anyString(), eq(Long.class), eq(ns), eq(actor), any(Timestamp.class)))
                .thenReturn(null);
        assertThat(store.canConsume("mail", "user1", 5, 5, window)).as("합계가 없으면 0 으로 본다").isTrue();

        ArgumentCaptor<TransactionDefinition> definitions = ArgumentCaptor.forClass(TransactionDefinition.class);
        verify(transactionManager, times(5)).getTransaction(definitions.capture());
        assertThat(definitions.getAllValues()).allSatisfy(definition -> {
            assertThat(definition.getPropagationBehavior()).isEqualTo(TransactionDefinition.PROPAGATION_SUPPORTS);
            assertThat(definition.isReadOnly()).isTrue();
        });
    }

    @Test
    @DisplayName("예약은 상위 트랜잭션에 참여하는 쓰기 트랜잭션에서 수행한다")
    void tryReserveRunsInWritableRequiredTransaction() {
        when(jdbcTemplate.queryForObject(anyString(), eq(Long.class), anyString(), anyString(), any(Timestamp.class)))
                .thenReturn(5L);

        store.tryReserve("mail", "user1", 1, 5, Duration.ofHours(1).toNanos());

        ArgumentCaptor<TransactionDefinition> definition = ArgumentCaptor.forClass(TransactionDefinition.class);
        verify(transactionManager).getTransaction(definition.capture());
        assertThat(definition.getValue().getPropagationBehavior()).isEqualTo(TransactionDefinition.PROPAGATION_REQUIRED);
        assertThat(definition.getValue().isReadOnly()).isFalse();
    }

    @Test
    @DisplayName("만료 행 일괄 정리는 기준 시각 이전 행을 지우고 지운 건수를 돌려준다")
    void purgeExpiredBeforeDeletesRowsAndReturnsCount() {
        Instant cutoff = Instant.parse("2026-12-03T01:00:00Z");
        Timestamp cutoffTs = Timestamp.valueOf(ServiceTime.toLocal(cutoff));
        when(jdbcTemplate.update("delete from tb_sys_rate_lmt where expry_dt <= ?", cutoffTs)).thenReturn(7);

        assertThat(store.purgeExpiredBefore(cutoff)).isEqualTo(7);
    }

    @Test
    @DisplayName("저장 키 길이가 접두를 더해 칸을 넘으면 해시 키로 바꾸고, 잠금 키는 행위자마다 다르다")
    void storageKeyHashesWhenPrefixWouldOverflowAndLockKeysDifferPerActor() {
        String justTooLong = "a".repeat(49);

        assertThat(JdbcUserRateLimitStore.storageKey(justTooLong, 50)).hasSize(50).startsWith("h:");
        assertThat(JdbcUserRateLimitStore.storageKey("a".repeat(48), 50)).isEqualTo("r:" + "a".repeat(48));
        // 네임스페이스 칸(100)은 해시 키(접두 + 64자 = 66자)보다 넓다 — 자르지 않고 그대로 쓴다.
        assertThat(JdbcUserRateLimitStore.storageKey("n".repeat(98), 100)).isEqualTo("r:" + "n".repeat(98));
        assertThat(JdbcUserRateLimitStore.storageKey("n".repeat(99), 100)).hasSize(66).startsWith("h:");

        int first = JdbcUserRateLimitStore.advisoryLockKey("r:mail", "r:user1");
        int second = JdbcUserRateLimitStore.advisoryLockKey("r:mail", "r:user2");
        assertThat(first).isNotZero().isNotEqualTo(second);
    }

    @Test
    @DisplayName("현재 창 합계와 요청 건수가 상한을 넘으면 LIMIT_EXCEEDED 를 반환하고 삽입하지 않는다")
    void rejectWhenUsedPlusCountExceedsLimit() {
        long window = Duration.ofHours(1).toNanos();
        when(jdbcTemplate.queryForObject(
                anyString(),
                eq(Long.class),
                eq(JdbcUserRateLimitStore.storageKey("sms", 100)),
                eq(JdbcUserRateLimitStore.storageKey("user1", 50)),
                any(Timestamp.class)))
                .thenReturn(4L);

        UserRateLimitStore.ReserveResult result = store.tryReserve("sms", "user1", 2, 5, window);

        assertThat(result.isReserved()).isFalse();
        assertThat(result.rejectReason()).isEqualTo(UserRateLimitStore.RejectReason.LIMIT_EXCEEDED);
        verify(jdbcTemplate, never()).update(any(PreparedStatementCreator.class), any(KeyHolder.class));
    }

    @Test
    @DisplayName("생성 키가 반환되지 않으면 예외를 던지고 원문/긴 해시 키 접두가 충돌하지 않는다")
    void missingGeneratedKeyThrowsAndStorageKeysNeverCollideAcrossRawAndHashedPrefixes() {
        String longActor = "user-" + "a".repeat(80);
        String hashed = JdbcUserRateLimitStore.storageKey(longActor, 50);
        String hashedDiff = JdbcUserRateLimitStore.storageKey(longActor + "diff", 50);
        String rawLookalike = hashed.substring(0, 48);

        assertThat(hashed).hasSize(50).startsWith("h:");
        assertThat(hashedDiff).hasSize(50).startsWith("h:");
        assertThat(hashed).isNotEqualTo(hashedDiff);
        assertThat(JdbcUserRateLimitStore.storageKey("short-key", 50)).isEqualTo("r:short-key");
        assertThat(JdbcUserRateLimitStore.storageKey(rawLookalike, 50)).startsWith("r:h:").isNotEqualTo(hashed);

        when(jdbcTemplate.queryForObject(
                anyString(),
                eq(Long.class),
                eq(JdbcUserRateLimitStore.storageKey("mail", 100)),
                eq(JdbcUserRateLimitStore.storageKey("actor", 50)),
                any(Timestamp.class)))
                .thenReturn(0L);
        when(jdbcTemplate.update(any(PreparedStatementCreator.class), any(KeyHolder.class))).thenReturn(1);

        assertThatThrownBy(() -> store.tryReserve("mail", "actor", 1, 5, Duration.ofMinutes(1).toNanos()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("dmnd_sn");
    }

    @Test
    @DisplayName("외부 동기화 트랜잭션 안의 release() 는 즉시 DELETE 하지 않고 롤백 시 생략, 커밋 직전(beforeCommit)에 1회 삭제한다")
    void outerTransactionReleaseDefersDeleteToBeforeCommitAndSkipsOnRollback() {
        stubNextReservationId(101L);
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            UserRateLimitStore.ReserveResult rolledBack = store.tryReserve("mail", "actor", 1, 5, Duration.ofHours(1).toNanos());
            rolledBack.reservation().release();
            verify(jdbcTemplate, never()).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(101L));

            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_ROLLED_BACK);
            }
            verify(jdbcTemplate, never()).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(101L));
            rolledBack.reservation().release();
            verify(jdbcTemplate, never()).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(101L));
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }

        stubNextReservationId(102L);
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            UserRateLimitStore.ReserveResult committed = store.tryReserve("mail", "actor", 1, 5, Duration.ofHours(1).toNanos());
            committed.reservation().release();
            verify(jdbcTemplate, never()).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(102L));

            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.beforeCommit(false);
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_COMMITTED);
            }
            verify(jdbcTemplate, times(1)).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(102L));
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }

        stubNextReservationId(103L);
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        UserRateLimitStore.ReserveResult lateRelease;
        try {
            lateRelease = store.tryReserve("mail", "actor", 1, 5, Duration.ofHours(1).toNanos());
            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.beforeCommit(false);
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_COMMITTED);
            }
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }
        verify(jdbcTemplate, never()).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(103L));
        lateRelease.reservation().release();
        lateRelease.reservation().release();
        verify(jdbcTemplate, times(1)).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(103L));

        // 커밋된 예약을 다른 활성 트랜잭션 안에서 해제하면 그 TX 에 참여하지 않고 afterCompletion 에서 별도 정리한다.
        stubNextReservationId(104L);
        UserRateLimitStore.ReserveResult committedInA;
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            committedInA = store.tryReserve("mail", "actor", 1, 5, Duration.ofHours(1).toNanos());
            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.beforeCommit(false);
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_COMMITTED);
            }
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            committedInA.reservation().release();
            verify(jdbcTemplate, never()).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(104L));
            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_ROLLED_BACK);
            }
            verify(jdbcTemplate, times(1)).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(104L));
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    @DisplayName("단독 예약 후 다른 활성 트랜잭션 안에서 release() 하면 즉시 DELETE 하지 않고 트랜잭션 종료 후 정리한다")
    void standaloneReservationReleasedInsideAnotherActiveTxDefersToAfterCompletion() {
        stubNextReservationId(201L);
        UserRateLimitStore.ReserveResult standalone = store.tryReserve("mail", "actor", 1, 5, Duration.ofHours(1).toNanos());

        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            standalone.reservation().release();
            verify(jdbcTemplate, never()).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(201L));

            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_ROLLED_BACK);
            }
            verify(jdbcTemplate, times(1)).update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(201L));
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }
    }

    private void stubNextReservationId(long id) {
        when(jdbcTemplate.queryForObject(
                anyString(),
                eq(Long.class),
                eq(JdbcUserRateLimitStore.storageKey("mail", 100)),
                eq(JdbcUserRateLimitStore.storageKey("actor", 50)),
                any(Timestamp.class)))
                .thenReturn(0L);
        when(jdbcTemplate.update(any(PreparedStatementCreator.class), any(KeyHolder.class))).thenAnswer(inv -> {
            KeyHolder keyHolder = inv.getArgument(1);
            keyHolder.getKeyList().add(Map.of("dmnd_sn", id));
            return 1;
        });
    }
}
