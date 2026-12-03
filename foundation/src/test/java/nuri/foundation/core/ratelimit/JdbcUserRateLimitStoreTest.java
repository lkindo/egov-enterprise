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
        result.reservation().release();

        verify(jdbcTemplate, times(1))
                .update(eq("delete from tb_sys_rate_lmt where dmnd_sn = ?"), eq(42L));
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
}
