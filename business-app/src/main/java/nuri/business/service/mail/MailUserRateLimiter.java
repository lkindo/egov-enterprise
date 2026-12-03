package nuri.business.service.mail;

import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.ratelimit.InMemoryUserRateLimitStore;
import nuri.foundation.core.ratelimit.UserRateLimitStore;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.util.SafeLog;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 사용자별 메일 발송 한도 제한기 (GAP-MAIL-001 ②).
 *
 * <p>외부 메일 발송은 수신자 1명당 1건의 SMTP 발송으로 이어지므로 요청 횟수가 아니라 수신자 건수 기준으로
 * 사용자당 롤링 1시간 슬라이딩 창 상한(기본 {@value #DEFAULT_DISPATCHES_PER_HOUR}건)을 적용한다.
 *
 * <p>저장소는 {@link UserRateLimitStore} SPI 로 분리되어 있으며 기본값은 단일 API 노드 프로세스 메모리
 * ({@link InMemoryUserRateLimitStore})다. 다중 API 노드 수평 확장 시 DB/Redis 기반 {@code UserRateLimitStore}
 * 빈을 등록해 공유 집계로 전환할 수 있다(known-gaps {@code GAP-MAIL-001}).
 */
@Slf4j
@Component
public class MailUserRateLimiter {

    public static final int DEFAULT_DISPATCHES_PER_HOUR = 30;
    public static final String REJECTION_METRIC = "nuri.mail.rate_limit.rejected";
    static final String STORE_NAMESPACE = "mail";

    private static final long WINDOW_NANOS = Duration.ofHours(1).toNanos();

    /** 트랜잭션 롤백·차지 실패 등 발송이 성사되지 않았을 때 예약한 한도를 반환하는 핸들. */
    @FunctionalInterface
    public interface Reservation {
        Reservation NOOP = () -> {};

        void release();
    }

    private final int dispatchesPerHour;
    private final UserRateLimitStore store;
    private final ObjectProvider<MeterRegistry> meterRegistryProvider;
    private final AtomicLong rejectedCount = new AtomicLong();

    @Autowired
    public MailUserRateLimiter(
            @Value("${nuri.mail.rate-limit.dispatches-per-hour:" + DEFAULT_DISPATCHES_PER_HOUR + "}") int dispatchesPerHour,
            ObjectProvider<MeterRegistry> meterRegistryProvider,
            ObjectProvider<UserRateLimitStore> storeProvider) {
        this(dispatchesPerHour, meterRegistryProvider,
                resolveStore(storeProvider));
    }

    public MailUserRateLimiter(int dispatchesPerHour, ObjectProvider<MeterRegistry> meterRegistryProvider) {
        this(dispatchesPerHour, meterRegistryProvider, new InMemoryUserRateLimitStore());
    }

    public MailUserRateLimiter(int dispatchesPerHour) {
        this(dispatchesPerHour, null, new InMemoryUserRateLimitStore());
    }

    MailUserRateLimiter(int dispatchesPerHour, Clock clock) {
        this(dispatchesPerHour, null, new InMemoryUserRateLimitStore(
                () -> TimeUnit.MILLISECONDS.toNanos(Objects.requireNonNull(clock, "clock").millis()),
                InMemoryUserRateLimitStore.DEFAULT_MAX_BUCKETS));
    }

    MailUserRateLimiter(int dispatchesPerHour, ObjectProvider<MeterRegistry> meterRegistryProvider, UserRateLimitStore store) {
        if (dispatchesPerHour < 1) {
            throw new IllegalStateException(
                    "메일 발송 한도는 1 이상이어야 합니다: nuri.mail.rate-limit.dispatches-per-hour=" + dispatchesPerHour);
        }
        this.dispatchesPerHour = dispatchesPerHour;
        this.meterRegistryProvider = meterRegistryProvider;
        this.store = Objects.requireNonNull(store, "store");
    }

    private static UserRateLimitStore resolveStore(ObjectProvider<UserRateLimitStore> provider) {
        UserRateLimitStore supplied = provider == null ? null : provider.getIfAvailable();
        return supplied != null ? supplied : new InMemoryUserRateLimitStore();
    }

    public int dispatchesPerHour() {
        return dispatchesPerHour;
    }

    /**
     * 한도를 차감하지 않고 현재 롤링 1시간 창에서 {@code dispatchCount}건 수용 가능한지만 사전 점검한다.
     */
    public void assertWithinLimit(String actorKey, int dispatchCount) {
        String normalizedActor = normalizeActorOrThrow(actorKey);
        if (dispatchCount < 1) {
            return;
        }
        if (dispatchCount > dispatchesPerHour) {
            reject(normalizedActor, dispatchCount, UserRateLimitStore.RejectReason.OVERSIZED_BATCH);
        }
        if (!store.canConsume(STORE_NAMESPACE, normalizedActor, dispatchCount, dispatchesPerHour, WINDOW_NANOS)) {
            reject(normalizedActor, dispatchCount, UserRateLimitStore.RejectReason.LIMIT_EXCEEDED);
        }
    }

    /**
     * 지정한 사용자 창에서 {@code dispatchCount}만큼 발송 한도를 예약하고, 초과 시 429 예외를 던진다.
     */
    public Reservation reserveOrThrow(String actorKey, int dispatchCount) {
        String normalizedActor = normalizeActorOrThrow(actorKey);
        if (dispatchCount < 1) {
            return Reservation.NOOP;
        }
        UserRateLimitStore.ReserveResult outcome =
                store.tryReserve(STORE_NAMESPACE, normalizedActor, dispatchCount, dispatchesPerHour, WINDOW_NANOS);
        if (!outcome.isReserved()) {
            reject(normalizedActor, dispatchCount, outcome.rejectReason());
        }
        return outcome.reservation()::release;
    }

    /**
     * 지정한 사용자 창에서 {@code dispatchCount}만큼 발송 한도를 차감하고, 초과 시 429 예외를 던진다.
     */
    public void consumeOrThrow(String actorKey, int dispatchCount) {
        reserveOrThrow(actorKey, dispatchCount);
    }

    private static String normalizeActorOrThrow(String actorKey) {
        if (actorKey == null || actorKey.isBlank()) {
            throw new BusinessException(CommonErrorCode.UNAUTHORIZED);
        }
        return actorKey.trim();
    }

    private void reject(String normalizedActor, int dispatchCount, UserRateLimitStore.RejectReason reason) {
        recordRejection(normalizedActor, dispatchCount, reason);
        String message = switch (reason) {
            case OVERSIZED_BATCH -> "시간당 메일 발송 한도(" + dispatchesPerHour + "건)를 초과하여 한 번에 "
                    + dispatchCount + "건을 발송할 수 없습니다.";
            case LIMIT_EXCEEDED -> "시간당 메일 발송 한도(" + dispatchesPerHour + "건)를 초과했습니다. 잠시 후 다시 시도해 주세요.";
            case CAPACITY_EXHAUSTED -> "메일 발송 한도 관리 용량이 포화되었습니다. 잠시 후 다시 시도해 주세요.";
        };
        throw new BusinessException(CommonErrorCode.TOO_MANY_REQUESTS, message);
    }

    private void recordRejection(String actorKey, int dispatchCount, UserRateLimitStore.RejectReason reason) {
        long total = rejectedCount.incrementAndGet();
        MeterRegistry registry = meterRegistryProvider == null ? null : meterRegistryProvider.getIfAvailable();
        if (registry != null) {
            registry.counter(REJECTION_METRIC).increment();
        }
        log.warn("[MAIL-RATE-LIMIT] 429 거절({}) — actor={} requested={} limitPerHour={} 누적={}",
                reason, SafeLog.text(actorKey), dispatchCount, dispatchesPerHour, total);
    }
}
