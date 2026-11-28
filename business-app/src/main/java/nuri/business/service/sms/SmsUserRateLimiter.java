package nuri.business.service.sms;

import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.util.SafeLog;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.ArrayDeque;
import java.util.Iterator;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;

/**
 * 사용자별 문자 발송 한도 제한기.
 *
 * <p>외부 문자 발송은 수신자 1명당 1건의 게이트웨이 과금·발송으로 이어지므로 요청 횟수가 아니라 수신자 건수 기준으로
 * 사용자당 단조 시계(monotonic clock) 기반 롤링 1시간 슬라이딩 창 상한(기본 {@value #DEFAULT_DISPATCHES_PER_HOUR}건)을 적용한다.
 *
 * <p>유계 용량에 도달해도 만료되지 않은 활성 창을 크기 기반으로 조기 축출하지 않는다(만료된 빈 창을 먼저 정리하고
 * 여전히 포화 상태이면 신규 주체를 거부한다). 한도 상태는 단일 API 노드 프로세스 메모리에 유지되므로
 * 프로세스 재시작 시 초기화되며, 다중 API 노드로 수평 확장할 경우 노드 간 공유 집계(DB/Redis)가 필요하다.
 */
@Slf4j
@Component
public class SmsUserRateLimiter {

    public static final int DEFAULT_DISPATCHES_PER_HOUR = 30;
    public static final String REJECTION_METRIC = "nuri.sms.rate_limit.rejected";

    private static final long WINDOW_NANOS = Duration.ofHours(1).toNanos();
    static final int DEFAULT_MAX_BUCKETS = 100_000;

    /** 트랜잭션 롤백·작업 등록 실패 등 발송 접수가 완료되지 않았을 때 예약한 한도를 반환하는 핸들. */
    @FunctionalInterface
    public interface Reservation {
        Reservation NOOP = () -> {};

        void release();
    }

    private final int dispatchesPerHour;
    private final int maxBuckets;
    private final LongSupplier nanoClock;
    private final ObjectProvider<MeterRegistry> meterRegistryProvider;
    private final AtomicLong rejectedCount = new AtomicLong();
    private final ConcurrentHashMap<String, UserWindow> windows = new ConcurrentHashMap<>();
    private final Object windowCreationLock = new Object();

    @Autowired
    public SmsUserRateLimiter(
            @Value("${nuri.sms.rate-limit.dispatches-per-hour:" + DEFAULT_DISPATCHES_PER_HOUR + "}") int dispatchesPerHour,
            ObjectProvider<MeterRegistry> meterRegistryProvider) {
        this(dispatchesPerHour, meterRegistryProvider, System::nanoTime, DEFAULT_MAX_BUCKETS);
    }

    public SmsUserRateLimiter(int dispatchesPerHour) {
        this(dispatchesPerHour, null, System::nanoTime, DEFAULT_MAX_BUCKETS);
    }

    SmsUserRateLimiter(int dispatchesPerHour, LongSupplier nanoClock) {
        this(dispatchesPerHour, null, nanoClock, DEFAULT_MAX_BUCKETS);
    }

    SmsUserRateLimiter(int dispatchesPerHour, ObjectProvider<MeterRegistry> meterRegistryProvider,
            LongSupplier nanoClock, int maxBuckets) {
        if (dispatchesPerHour < 1) {
            throw new IllegalStateException(
                    "문자 발송 한도는 1 이상이어야 합니다: nuri.sms.rate-limit.dispatches-per-hour=" + dispatchesPerHour);
        }
        if (maxBuckets < 1) {
            throw new IllegalStateException("한도 버킷 상한은 1 이상이어야 합니다: maxBuckets=" + maxBuckets);
        }
        this.dispatchesPerHour = dispatchesPerHour;
        this.meterRegistryProvider = meterRegistryProvider;
        this.nanoClock = Objects.requireNonNull(nanoClock);
        this.maxBuckets = maxBuckets;
    }

    public int dispatchesPerHour() {
        return dispatchesPerHour;
    }

    /**
     * 지정한 사용자 창에서 {@code dispatchCount}만큼 발송 한도를 예약하고, 초과 시 429 예외를 던진다.
     */
    public Reservation reserveOrThrow(String actorKey, int dispatchCount) {
        String normalizedActor = normalizeActorOrThrow(actorKey);
        if (dispatchCount < 1) {
            return Reservation.NOOP;
        }
        if (dispatchCount > dispatchesPerHour) {
            reject(normalizedActor, dispatchCount, RejectReason.OVERSIZED_BATCH);
        }
        while (true) {
            UserWindow window = getOrCreateWindow(normalizedActor, dispatchCount);
            UserWindow.ReserveOutcome outcome = window.tryReserve(dispatchCount, nanoClock, dispatchesPerHour);
            if (outcome.retired()) {
                // 정리에 의해 막 은퇴한 빈 창이라면 새 창을 다시 획득한다.
                continue;
            }
            if (outcome.slice() == null) {
                reject(normalizedActor, dispatchCount, RejectReason.LIMIT_EXCEEDED);
            }
            DispatchSlice reserved = outcome.slice();
            return () -> window.release(reserved);
        }
    }

    private UserWindow getOrCreateWindow(String normalizedActor, int dispatchCount) {
        UserWindow existing = windows.get(normalizedActor);
        if (existing != null) {
            return existing;
        }
        synchronized (windowCreationLock) {
            existing = windows.get(normalizedActor);
            if (existing != null) {
                return existing;
            }
            if (windows.size() >= maxBuckets) {
                pruneExpiredWindows();
                if (windows.size() >= maxBuckets) {
                    reject(normalizedActor, dispatchCount, RejectReason.CAPACITY_EXHAUSTED);
                }
            }
            UserWindow created = new UserWindow();
            windows.put(normalizedActor, created);
            return created;
        }
    }

    private void pruneExpiredWindows() {
        long nowNanos = nanoClock.getAsLong();
        Iterator<Map.Entry<String, UserWindow>> iterator = windows.entrySet().iterator();
        while (iterator.hasNext()) {
            Map.Entry<String, UserWindow> entry = iterator.next();
            if (entry.getValue().retireIfEmpty(nowNanos)) {
                windows.remove(entry.getKey(), entry.getValue());
            }
        }
    }

    private static String normalizeActorOrThrow(String actorKey) {
        if (actorKey == null || actorKey.isBlank()) {
            throw new BusinessException(CommonErrorCode.UNAUTHORIZED);
        }
        return actorKey.trim();
    }

    private enum RejectReason {
        OVERSIZED_BATCH,
        LIMIT_EXCEEDED,
        CAPACITY_EXHAUSTED
    }

    private void reject(String normalizedActor, int dispatchCount, RejectReason reason) {
        recordRejection(normalizedActor, dispatchCount, reason);
        String message = switch (reason) {
            case OVERSIZED_BATCH -> "시간당 문자 발송 한도(" + dispatchesPerHour + "건)를 초과하여 한 번에 "
                    + dispatchCount + "건을 발송할 수 없습니다.";
            case LIMIT_EXCEEDED -> "시간당 문자 발송 한도(" + dispatchesPerHour + "건)를 초과했습니다. 잠시 후 다시 시도해 주세요.";
            case CAPACITY_EXHAUSTED -> "문자 발송 한도 관리 용량이 포화되었습니다. 잠시 후 다시 시도해 주세요.";
        };
        throw new BusinessException(CommonErrorCode.TOO_MANY_REQUESTS, message);
    }

    private void recordRejection(String actorKey, int dispatchCount, RejectReason reason) {
        long total = rejectedCount.incrementAndGet();
        MeterRegistry registry = meterRegistryProvider == null ? null : meterRegistryProvider.getIfAvailable();
        if (registry != null) {
            registry.counter(REJECTION_METRIC).increment();
        }
        log.warn("[SMS-RATE-LIMIT] 429 거절({}) — actor={} requested={} limitPerHour={} 누적={}",
                reason, SafeLog.text(actorKey), dispatchCount, dispatchesPerHour, total);
    }

    private static final class DispatchSlice {
        private final long nanoTime;
        private final int count;
        private boolean released;

        private DispatchSlice(long nanoTime, int count) {
            this.nanoTime = nanoTime;
            this.count = count;
        }
    }

    private static final class UserWindow {
        private record ReserveOutcome(boolean retired, DispatchSlice slice) {}

        private final ArrayDeque<DispatchSlice> slices = new ArrayDeque<>();
        private int activeCount;
        private boolean retired;

        synchronized ReserveOutcome tryReserve(int dispatchCount, LongSupplier nanoClock, int limitPerHour) {
            if (retired) {
                return new ReserveOutcome(true, null);
            }
            // 단조 시계를 잠금 내부에서 읽어 삽입 순서가 항상 단조 증가하도록 보장한다.
            long nowNanos = nanoClock.getAsLong();
            evictExpired(nowNanos);
            if ((long) activeCount + dispatchCount > limitPerHour) {
                return new ReserveOutcome(false, null);
            }
            DispatchSlice slice = new DispatchSlice(nowNanos, dispatchCount);
            slices.addLast(slice);
            activeCount += dispatchCount;
            return new ReserveOutcome(false, slice);
        }

        synchronized void release(DispatchSlice slice) {
            if (slice.released) {
                return;
            }
            slice.released = true;
            activeCount -= slice.count;
            slices.remove(slice);
        }

        synchronized boolean retireIfEmpty(long nowNanos) {
            evictExpired(nowNanos);
            if (slices.isEmpty() && activeCount == 0) {
                retired = true;
                return true;
            }
            return false;
        }

        private void evictExpired(long nowNanos) {
            while (!slices.isEmpty() && nowNanos - slices.peekFirst().nanoTime >= WINDOW_NANOS) {
                DispatchSlice expired = slices.removeFirst();
                if (!expired.released) {
                    expired.released = true;
                    activeCount -= expired.count;
                }
            }
        }
    }
}
