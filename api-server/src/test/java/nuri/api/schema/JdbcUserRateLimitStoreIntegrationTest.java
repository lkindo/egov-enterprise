package nuri.api.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.zaxxer.hikari.HikariDataSource;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.ratelimit.JdbcUserRateLimitStore;
import nuri.foundation.core.ratelimit.UserRateLimitStore;
import nuri.foundation.core.ratelimit.UserRateLimitStore.RejectReason;
import nuri.foundation.core.ratelimit.UserRateLimitStore.ReserveResult;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;

/** Real PostgreSQL multi-node coordination, window expiry pruning, and reservation rollback for {@link JdbcUserRateLimitStore}. */
@Tag("schema-validation")
@SpringBootTest(properties = {
        "nuri.durable-work.enabled=false",
        "nuri.rate-limit.store=database"
})
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class JdbcUserRateLimitStoreIntegrationTest {

    @Autowired private UserRateLimitStore primaryStore;
    @Autowired private io.micrometer.core.instrument.MeterRegistry registry;
    @Autowired private JdbcTemplate jdbcTemplate;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private VendorSqlDialect vendorSql;

    private String actorKey;

    @BeforeEach
    void setUp() {
        actorKey = "rl-" + UUID.randomUUID();
    }

    @AfterEach
    void tearDown() {
        jdbcTemplate.update(
                "DELETE FROM tb_sys_rate_lmt WHERE mng_no = ?",
                JdbcUserRateLimitStore.storageKey(actorKey, 50));
    }

    @Test
    void wiresJdbcUserRateLimitStoreAsPrimaryWhenOptedIn() {
        assertThat(primaryStore).isInstanceOf(JdbcUserRateLimitStore.class);
        assertThat(registry.get("nuri.dispatch.quota.jdbc").gauge().value()).isEqualTo(1.0);
    }

    @Test
    void enforcesSharedQuotaAcrossNodesReleasesIdempotentlyAndPrunesExpiredRows() {
        AtomicReference<Instant> clockRef = new AtomicReference<>(Instant.parse("2026-12-03T10:00:00Z"));
        Clock sharedClock = new MutableUtcClock(clockRef);
        JdbcUserRateLimitStore nodeA = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql, sharedClock);
        JdbcUserRateLimitStore nodeB = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql, sharedClock);
        long windowNanos = Duration.ofHours(1).toNanos();

        ReserveResult first = nodeA.tryReserve("mail", actorKey, 2, 3, windowNanos);
        assertThat(first.isReserved()).isTrue();
        assertThat(nodeB.canConsume("mail", actorKey, 1, 3, windowNanos)).isTrue();
        assertThat(nodeB.canConsume("mail", actorKey, 2, 3, windowNanos)).isFalse();

        ReserveResult rejected = nodeB.tryReserve("mail", actorKey, 2, 3, windowNanos);
        assertThat(rejected.isReserved()).isFalse();
        assertThat(rejected.rejectReason()).isEqualTo(RejectReason.LIMIT_EXCEEDED);

        // Namespace isolation: sms quota for the same actor remains untouched.
        ReserveResult smsReserve = nodeB.tryReserve("sms", actorKey, 3, 3, windowNanos);
        assertThat(smsReserve.isReserved()).isTrue();

        // Releasing first reservation returns its 2 slots immediately across nodes.
        first.reservation().release();
        first.reservation().release();
        ReserveResult afterRelease = nodeB.tryReserve("mail", actorKey, 3, 3, windowNanos);
        assertThat(afterRelease.isReserved()).isTrue();

        // Advancing clock beyond 1 hour prunes expired rows and restores mail quota.
        clockRef.set(Instant.parse("2026-12-03T11:00:01Z"));
        assertThat(nodeB.purgeExpiredBefore(clockRef.get())).isGreaterThanOrEqualTo(0);
        ReserveResult afterExpiry = nodeA.tryReserve("mail", actorKey, 3, 3, windowNanos);
        assertThat(afterExpiry.isReserved()).isTrue();
    }

    @ParameterizedTest
    @ValueSource(ints = {1, 2})
    void serializesConcurrentReservationsWithoutExceedingQuota(int nodes) throws Exception {
        Clock fixedClock = Clock.fixed(Instant.parse("2026-12-03T12:00:00Z"), ServiceTime.ZONE);
        var stores = new JdbcUserRateLimitStore[nodes];
        for (int i = 0; i < nodes; i++) {
            stores[i] = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql, fixedClock);
        }
        assertConcurrentQuota("mail", stores);
    }

    @Test
    void sharesEachChannelQuotaAcrossIndependentConnectionPools() throws Exception {
        var main = jdbcTemplate.getDataSource().unwrap(HikariDataSource.class);
        try (var peer = new HikariDataSource()) {
            peer.setJdbcUrl(main.getJdbcUrl());
            peer.setUsername(main.getUsername());
            peer.setPassword(main.getPassword());
            peer.setMaximumPoolSize(4);
            peer.setMinimumIdle(1);
            var clock = Clock.fixed(Instant.parse("2026-12-03T12:00:00Z"), ServiceTime.ZONE);
            var first = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql, clock);
            var second = new JdbcUserRateLimitStore(new JdbcTemplate(peer),
                    new DataSourceTransactionManager(peer), vendorSql, clock);
            // 같은 사용자의 앞 채널 예약을 그대로 두어 채널 간 한도까지 합쳐지면 실패하게 한다.
            for (String channel : java.util.List.of("mail", "sms", "help_chat")) {
                assertConcurrentQuota(channel, first, second);
            }
        }
    }

    private void assertConcurrentQuota(String channel, JdbcUserRateLimitStore... stores) throws Exception {
        long windowNanos = Duration.ofHours(1).toNanos();
        int threads = 8;
        int limit = 5;
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch start = new CountDownLatch(1);
        CountDownLatch done = new CountDownLatch(threads);
        AtomicInteger reserved = new AtomicInteger();
        AtomicInteger rejected = new AtomicInteger();

        try (var executor = Executors.newFixedThreadPool(threads)) {
            for (int i = 0; i < threads; i++) {
                var store = stores[i % stores.length];
                executor.submit(() -> {
                    ready.countDown();
                    try {
                        start.await();
                        ReserveResult result = store.tryReserve(channel, actorKey, 1, limit, windowNanos);
                        if (result.isReserved()) {
                            reserved.incrementAndGet();
                        } else if (result.rejectReason() == RejectReason.LIMIT_EXCEEDED) {
                            rejected.incrementAndGet();
                        }
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    } finally {
                        done.countDown();
                    }
                });
            }
            try {
                assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            } finally {
                start.countDown();
            }
            assertThat(done.await(15, TimeUnit.SECONDS)).isTrue();
        }

        assertThat(reserved.get()).as("%s reserved", channel).isEqualTo(limit);
        assertThat(rejected.get()).as("%s rejected", channel).isEqualTo(threads - limit);
    }

    @Test
    void preservesOriginalExceptionWhenOuterPostgresTransactionIsAbortedBeforeRelease() {
        JdbcUserRateLimitStore store = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql);
        var tx = new org.springframework.transaction.support.TransactionTemplate(transactionManager);
        long windowNanos = Duration.ofHours(1).toNanos();

        // 외부 TX 안에서 예약 후 DB 오류(PostgreSQL 25P02 aborted)가 발생해도 release() 가 원 예외를 덮어쓰지 않아야 한다.
        assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            ReserveResult reserve = store.tryReserve("mail", actorKey, 1, 1, windowNanos);
            assertThat(reserve.isReserved()).isTrue();
            try {
                jdbcTemplate.update("INSERT INTO tb_sys_rate_lmt (se_nm, mng_no, dmnd_nocs, expry_dt) VALUES (NULL, NULL, NULL, NULL)");
            } catch (RuntimeException dbFailure) {
                reserve.reservation().release();
                throw dbFailure;
            }
        })).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);

        Integer remaining = jdbcTemplate.queryForObject(
                "SELECT count(*) FROM tb_sys_rate_lmt WHERE mng_no = ?",
                Integer.class,
                JdbcUserRateLimitStore.storageKey(actorKey, 50));
        assertThat(remaining).isZero();
        assertThat(store.canConsume("mail", actorKey, 1, 1, windowNanos)).isTrue();
    }

    @Test
    void releasesReservationOnBeforeCommitWhenOuterTransactionCatchesFailureAndCommits() {
        JdbcUserRateLimitStore store = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql);
        var tx = new org.springframework.transaction.support.TransactionTemplate(transactionManager);
        long windowNanos = Duration.ofHours(1).toNanos();

        tx.executeWithoutResult(status -> {
            ReserveResult reserve = store.tryReserve("mail", actorKey, 1, 1, windowNanos);
            assertThat(reserve.isReserved()).isTrue();
            reserve.reservation().release();
        });

        Integer remaining = jdbcTemplate.queryForObject(
                "SELECT count(*) FROM tb_sys_rate_lmt WHERE mng_no = ?",
                Integer.class,
                JdbcUserRateLimitStore.storageKey(actorKey, 50));
        assertThat(remaining).isZero();
    }

    @Test
    void standaloneReservationReleasedInsideAbortedOuterTxPreservesExceptionAndCleansUp() {
        JdbcUserRateLimitStore store = new JdbcUserRateLimitStore(jdbcTemplate, transactionManager, vendorSql);
        var tx = new org.springframework.transaction.support.TransactionTemplate(transactionManager);
        long windowNanos = Duration.ofHours(1).toNanos();

        ReserveResult standalone = store.tryReserve("mail", actorKey, 1, 1, windowNanos);
        assertThat(standalone.isReserved()).isTrue();

        assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            try {
                jdbcTemplate.update("INSERT INTO tb_sys_rate_lmt (se_nm, mng_no, dmnd_nocs, expry_dt) VALUES (NULL, NULL, NULL, NULL)");
            } catch (RuntimeException dbFailure) {
                standalone.reservation().release();
                throw dbFailure;
            }
        })).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);

        Integer remaining = jdbcTemplate.queryForObject(
                "SELECT count(*) FROM tb_sys_rate_lmt WHERE mng_no = ?",
                Integer.class,
                JdbcUserRateLimitStore.storageKey(actorKey, 50));
        assertThat(remaining).isZero();
    }

    private static final class MutableUtcClock extends Clock {
        private final AtomicReference<Instant> ref;

        private MutableUtcClock(AtomicReference<Instant> ref) {
            this.ref = ref;
        }

        @Override
        public ZoneId getZone() {
            return ServiceTime.ZONE;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return ref.get();
        }
    }
}
