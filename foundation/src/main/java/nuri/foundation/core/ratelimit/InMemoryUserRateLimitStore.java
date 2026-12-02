package nuri.foundation.core.ratelimit;

import org.springframework.stereotype.Component;

import java.util.ArrayDeque;
import java.util.Iterator;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;

/**
 * 단일 API 노드 프로세스 메모리 기반의 유계(bounded) 슬라이딩 창 {@link UserRateLimitStore}.
 *
 * <p>네임스페이스(mail·sms 등)별로 용량 상한과 만료 정리를 독립 유지하며, 유계 용량에 도달해도 미만료 활성 창을
 * 조기 축출하지 않고 만료된 빈 창을 먼저 정리한 뒤 여전히 포화 상태이면 신규 주체를
 * {@link UserRateLimitStore.RejectReason#CAPACITY_EXHAUSTED} 로 거부한다.
 */
@Component
public class InMemoryUserRateLimitStore implements UserRateLimitStore {

    public static final int DEFAULT_MAX_BUCKETS = 100_000;

    private final LongSupplier nanoClock;
    private final int maxBucketsPerNamespace;
    private final ConcurrentHashMap<String, NamespaceWindows> namespaces = new ConcurrentHashMap<>();

    public InMemoryUserRateLimitStore() {
        this(System::nanoTime, DEFAULT_MAX_BUCKETS);
    }

    public InMemoryUserRateLimitStore(LongSupplier nanoClock, int maxBucketsPerNamespace) {
        if (maxBucketsPerNamespace < 1) {
            throw new IllegalStateException("한도 버킷 상한은 1 이상이어야 합니다: maxBuckets=" + maxBucketsPerNamespace);
        }
        this.nanoClock = Objects.requireNonNull(nanoClock, "nanoClock");
        this.maxBucketsPerNamespace = maxBucketsPerNamespace;
    }

    @Override
    public boolean canConsume(String namespace, String actorKey, int count, int maxPerWindow, long windowNanos) {
        if (count < 1) {
            return true;
        }
        if (count > maxPerWindow) {
            return false;
        }
        NamespaceWindows ns = namespaces.get(namespace);
        UserWindow window = ns == null ? null : ns.windows.get(actorKey);
        return window == null || window.canConsume(count, nanoClock.getAsLong(), maxPerWindow);
    }

    @Override
    public ReserveResult tryReserve(String namespace, String actorKey, int count, int maxPerWindow, long windowNanos) {
        if (count < 1) {
            return ReserveResult.reserved(Reservation.NOOP);
        }
        if (count > maxPerWindow) {
            return ReserveResult.rejected(RejectReason.OVERSIZED_BATCH);
        }
        NamespaceWindows ns = namespaces.computeIfAbsent(namespace, ignored -> new NamespaceWindows(maxBucketsPerNamespace));
        while (true) {
            UserWindow window = ns.getOrCreateWindow(actorKey, nanoClock);
            if (window == null) {
                return ReserveResult.rejected(RejectReason.CAPACITY_EXHAUSTED);
            }
            UserWindow.ReserveOutcome outcome = window.tryReserve(count, nanoClock, maxPerWindow, windowNanos);
            if (outcome.retired()) {
                continue;
            }
            if (outcome.slice() == null) {
                return ReserveResult.rejected(RejectReason.LIMIT_EXCEEDED);
            }
            DispatchSlice reserved = outcome.slice();
            return ReserveResult.reserved(() -> window.release(reserved));
        }
    }

    private static final class NamespaceWindows {
        private final int maxBuckets;
        private final ConcurrentHashMap<String, UserWindow> windows = new ConcurrentHashMap<>();
        private final Object creationLock = new Object();

        private NamespaceWindows(int maxBuckets) {
            this.maxBuckets = maxBuckets;
        }

        private UserWindow getOrCreateWindow(String actorKey, LongSupplier nanoClock) {
            UserWindow existing = windows.get(actorKey);
            if (existing != null) {
                return existing;
            }
            synchronized (creationLock) {
                existing = windows.get(actorKey);
                if (existing != null) {
                    return existing;
                }
                if (windows.size() >= maxBuckets) {
                    pruneExpiredWindows(nanoClock.getAsLong());
                    if (windows.size() >= maxBuckets) {
                        return null;
                    }
                }
                UserWindow created = new UserWindow();
                windows.put(actorKey, created);
                return created;
            }
        }

        private void pruneExpiredWindows(long nowNanos) {
            Iterator<Map.Entry<String, UserWindow>> iterator = windows.entrySet().iterator();
            while (iterator.hasNext()) {
                Map.Entry<String, UserWindow> entry = iterator.next();
                if (entry.getValue().retireIfEmpty(nowNanos)) {
                    windows.remove(entry.getKey(), entry.getValue());
                }
            }
        }
    }

    private static final class DispatchSlice {
        private final long nanoTime;
        private final long windowNanos;
        private final int count;
        private boolean released;

        private DispatchSlice(long nanoTime, long windowNanos, int count) {
            this.nanoTime = nanoTime;
            this.windowNanos = windowNanos;
            this.count = count;
        }
    }

    private static final class UserWindow {
        private record ReserveOutcome(boolean retired, DispatchSlice slice) {}

        private final ArrayDeque<DispatchSlice> slices = new ArrayDeque<>();
        private int activeCount;
        private boolean retired;

        synchronized boolean canConsume(int count, long nowNanos, int limitPerWindow) {
            if (retired) {
                return true;
            }
            evictExpired(nowNanos);
            return (long) activeCount + count <= limitPerWindow;
        }

        synchronized ReserveOutcome tryReserve(int count, LongSupplier clock, int limitPerWindow, long windowNanos) {
            if (retired) {
                return new ReserveOutcome(true, null);
            }
            long nowNanos = clock.getAsLong();
            evictExpired(nowNanos);
            if ((long) activeCount + count > limitPerWindow) {
                return new ReserveOutcome(false, null);
            }
            DispatchSlice slice = new DispatchSlice(nowNanos, windowNanos, count);
            slices.addLast(slice);
            activeCount += count;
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
            while (!slices.isEmpty()) {
                DispatchSlice head = slices.peekFirst();
                if (nowNanos - head.nanoTime < head.windowNanos) {
                    break;
                }
                slices.removeFirst();
                if (!head.released) {
                    head.released = true;
                    activeCount -= head.count;
                }
            }
        }
    }
}
