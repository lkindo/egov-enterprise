package nuri.business.service.sms;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@DisplayName("SmsUserRateLimiter 단위 테스트")
class SmsUserRateLimiterTest {

    @Test
    @DisplayName("기본 시간당 30건까지 허용하고 31번째 발송은 429(C015) 및 메트릭으로 차단한다")
    void allowsUpToHourlyLimitAndRejectsBeyondLimit() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        @SuppressWarnings("unchecked")
        ObjectProvider<io.micrometer.core.instrument.MeterRegistry> provider = mock(ObjectProvider.class);
        when(provider.getIfAvailable()).thenReturn(registry);
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(SmsUserRateLimiter.DEFAULT_DISPATCHES_PER_HOUR, provider);

        assertThat(limiter.dispatchesPerHour()).isEqualTo(30);
        for (int i = 0; i < 30; i++) {
            limiter.reserveOrThrow("user-a", 1);
        }

        assertThatThrownBy(() -> limiter.reserveOrThrow("user-a", 1))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("잠시 후 다시 시도해 주세요")
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
        assertThat(registry.counter(SmsUserRateLimiter.REJECTION_METRIC).count()).isEqualTo(1.0);

        // 다른 사용자는 독립 창을 사용한다.
        limiter.reserveOrThrow("user-b", 1);
    }

    @Test
    @DisplayName("한 요청의 수신자 수가 시간당 한도를 넘으면 잔여 한도를 깎지 않고 즉시 429로 거부한다")
    void rejectsOversizedBatchWithoutConsumingRemainingTokens() {
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(30);
        limiter.reserveOrThrow("user-batch", 20);

        assertThatThrownBy(() -> limiter.reserveOrThrow("user-batch", 31))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("한 번에 31건")
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);

        // 앞서 남은 10건은 보존된다.
        limiter.reserveOrThrow("user-batch", 10);
    }

    @Test
    @DisplayName("수신 건수가 0 이하이면 NOOP 예약을 반환하고 한도를 소모하지 않는다")
    void zeroOrNegativeDispatchCountReturnsNoopWithoutConsumingQuota() {
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(1);
        SmsUserRateLimiter.Reservation noop = limiter.reserveOrThrow("user-zero", 0);
        noop.release();
        limiter.reserveOrThrow("user-zero", 1);
        assertThatThrownBy(() -> limiter.reserveOrThrow("user-zero", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
    }

    @Test
    @DisplayName("단조 시계 롤링 1시간 슬라이딩 창은 2분 경과에도 추가 보충하지 않고 만료분만 정확히 복구한다")
    void slidingWindowEnforcesStrictHourlyCapAcrossTimeBoundaries() {
        MutableNanoClock clock = new MutableNanoClock(1_000_000_000L);
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(30, clock);

        limiter.reserveOrThrow("user-slide", 15);
        clock.advance(Duration.ofMinutes(2));
        limiter.reserveOrThrow("user-slide", 15);

        assertThatThrownBy(() -> limiter.reserveOrThrow("user-slide", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);

        clock.advance(Duration.ofMinutes(57).plusSeconds(59)); // t+59m59s: 첫 15건도 아직 1시간 이내
        assertThatThrownBy(() -> limiter.reserveOrThrow("user-slide", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);

        clock.advance(Duration.ofSeconds(1)); // t+60m00s: 첫 15건만 만료, +2분 분 15건은 유효
        limiter.reserveOrThrow("user-slide", 15);

        assertThatThrownBy(() -> limiter.reserveOrThrow("user-slide", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
    }

    @Test
    @DisplayName("버킷 상한 도달 시 활성 한도 창은 조기 축출되지 않고 신규 주체를 fail-closed 차단하며, 만료된 빈 창만 회수한다")
    void capacitySaturationNeverEvictsActiveWindowsAndReclaimsExpiredOnes() {
        MutableNanoClock clock = new MutableNanoClock(10_000L);
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(2, null, clock, 2);

        limiter.reserveOrThrow("active-1", 2);
        clock.advance(Duration.ofMinutes(10));
        limiter.reserveOrThrow("active-2", 2);

        // 버킷 2개가 모두 활성 상태이면 3번째 신규 주체는 429 로 거부되고 기존 창은 유지된다.
        assertThatThrownBy(() -> limiter.reserveOrThrow("overflow-user", 1))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("포화")
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
        assertThatThrownBy(() -> limiter.reserveOrThrow("active-1", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);

        // active-1 이 1시간 만료되면 빈 창을 회수해 신규 주체를 허용하되 active-2 는 여전히 보존된다.
        clock.advance(Duration.ofMinutes(50));
        limiter.reserveOrThrow("new-user", 1);
        assertThatThrownBy(() -> limiter.reserveOrThrow("active-2", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
    }

    @Test
    @DisplayName("예약 해제는 멱등이며 이미 만료된 슬라이스를 해제해도 다른 슬라이스 한도를 늘리지 않는다")
    void reservationReleaseIsIdempotentAndDoesNotOverCreditAfterExpiry() {
        MutableNanoClock clock = new MutableNanoClock(5_000_000_000L);
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(5, clock);

        SmsUserRateLimiter.Reservation r1 = limiter.reserveOrThrow("user-res", 3);
        r1.release();
        r1.release(); // 2회 해제는 1회만 복구
        limiter.reserveOrThrow("user-res", 5);
        assertThatThrownBy(() -> limiter.reserveOrThrow("user-res", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);

        clock.advance(Duration.ofHours(2));
        SmsUserRateLimiter.Reservation stale = limiter.reserveOrThrow("user-res", 2);
        clock.advance(Duration.ofMinutes(61));
        limiter.reserveOrThrow("user-res", 4);
        stale.release();
        assertThatThrownBy(() -> limiter.reserveOrThrow("user-res", 2))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
        limiter.reserveOrThrow("user-res", 1);
    }

    @Test
    @DisplayName("동시 요청·버킷 회수 경합에서도 한도를 초과해 예약을 승인하지 않는다")
    void concurrentReservationsNeverExceedLimit() throws Exception {
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(30);
        int threads = 10;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch startGate = new CountDownLatch(1);
        AtomicInteger succeeded = new AtomicInteger();
        AtomicInteger rejected = new AtomicInteger();
        try {
            List<Callable<Void>> tasks = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                tasks.add(() -> {
                    startGate.await();
                    try {
                        limiter.reserveOrThrow("user-concurrent", 5);
                        succeeded.incrementAndGet();
                    } catch (BusinessException ex) {
                        if (ex.getErrorCode() == CommonErrorCode.TOO_MANY_REQUESTS) {
                            rejected.incrementAndGet();
                        } else {
                            throw ex;
                        }
                    }
                    return null;
                });
            }
            List<Future<Void>> futures = new ArrayList<>();
            for (Callable<Void> task : tasks) {
                futures.add(pool.submit(task));
            }
            startGate.countDown();
            for (Future<Void> future : futures) {
                future.get();
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(succeeded.get()).isEqualTo(6);
        assertThat(rejected.get()).isEqualTo(4);
    }

    @Test
    @DisplayName("발송자 식별자·한도·버킷 상한 경계값을 검증한다")
    void rejectsBlankActorAndNonPositiveConfig() {
        SmsUserRateLimiter limiter = new SmsUserRateLimiter(30);
        assertThatThrownBy(() -> limiter.reserveOrThrow("  ", 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.UNAUTHORIZED);
        assertThatThrownBy(() -> limiter.reserveOrThrow(null, 1))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.UNAUTHORIZED);

        assertThatThrownBy(() -> new SmsUserRateLimiter(0))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new SmsUserRateLimiter(10, null, System::nanoTime, 0))
                .isInstanceOf(IllegalStateException.class);
    }

    private static final class MutableNanoClock implements LongSupplier {
        private final AtomicLong currentNanos;

        private MutableNanoClock(long initialNanos) {
            this.currentNanos = new AtomicLong(initialNanos);
        }

        private void advance(Duration delta) {
            currentNanos.addAndGet(delta.toNanos());
        }

        @Override
        public long getAsLong() {
            return currentNanos.get();
        }
    }
}
