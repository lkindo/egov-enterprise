package nuri.business.service.file;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import nuri.foundation.core.util.ServiceTime;
import java.time.Clock;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Always present, aggregate-only gauges. Scrapes perform no storage I/O. */
@Component
public class AttachmentIntegrityMetrics {
    public static final String ENABLED = "nuri.attachment.integrity.enabled";
    public static final String HEALTHY_AGE = "nuri.attachment.integrity.healthy.age.seconds";
    public static final String LAST_RUN_UNHEALTHY = "nuri.attachment.integrity.last.run.unhealthy";
    public static final String OBSERVATION_HEALTHY = "nuri.attachment.integrity.observation.healthy";
    private static final Set<String> OUTCOMES = Set.of("PASS", "DRIFT", "INCOMPLETE", "FAILED", "REPORT_FAILED");
    private final AttachmentIntegrityReportStore store;
    private final boolean enabled;
    private final Clock clock;
    // 가상 스레드 피닝을 막고 공유 health.json 읽기는 바깥에서 수행하기 위해 단일 명시적 락을 사용한다.
    private final ReentrantLock stateLock = new ReentrantLock();
    private volatile AttachmentIntegrityReportStore.HealthState state;
    private volatile boolean observationHealthy;
    private boolean pendingLocalFailure;
    private long stateVersion;

    @Autowired
    public AttachmentIntegrityMetrics(AttachmentIntegrityReportStore store, MeterRegistry registry,
            @Value("${nuri.attachment.integrity.enabled:false}") boolean enabled) {
        this(store, registry, enabled, ServiceTime.clock());
    }

    AttachmentIntegrityMetrics(AttachmentIntegrityReportStore store, MeterRegistry registry, boolean enabled, Clock clock) {
        this.store = store;
        this.enabled = enabled;
        this.clock = clock;
        state = new AttachmentIntegrityReportStore.HealthState(1, now(), 0, false);
        if (enabled) {
            try {
                var existing = store.loadHealth();
                if (existing.isPresent()) {
                    var restored = existing.get();
                    validateNotInFuture(restored, now());
                    state = restored;
                    store.probeWritable();
                } else {
                    var concurrent = store.initializeHealthIfAbsent(state);
                    if (concurrent != null && concurrent.isPresent()) {
                        var reloaded = concurrent.get();
                        validateNotInFuture(reloaded, now());
                        state = reloaded;
                    }
                }
                observationHealthy = true;
            } catch (Exception unavailable) {
                observationHealthy = false;
            }
        }
        Gauge.builder(ENABLED, this, value -> value.enabled ? 1 : 0).register(registry);
        Gauge.builder(HEALTHY_AGE, this, AttachmentIntegrityMetrics::healthyAgeSeconds).register(registry);
        Gauge.builder(LAST_RUN_UNHEALTHY, this, value -> value.enabled && value.state.lastRunUnhealthy() ? 1 : 0).register(registry);
        Gauge.builder(OBSERVATION_HEALTHY, this, value -> value.enabled && value.observationHealthy ? 1 : 0).register(registry);
    }

    public void recordOutcome(String outcome) {
        stateLock.lock();
        try {
            if (!enabled) return;
            if (!OUTCOMES.contains(outcome)) throw new IllegalArgumentException("Unknown integrity scan outcome");

            boolean readSucceeded = true;
            AttachmentIntegrityReportStore.HealthState diskBase = null;
            try {
                var existing = store.loadHealth();
                if (existing != null && existing.isPresent()) {
                    var loaded = existing.get();
                    long readNow = now();
                    if (loaded.observedSinceEpochSeconds() <= readNow
                            && loaded.lastHealthyEpochSeconds() <= readNow) {
                        diskBase = loaded;
                    } else {
                        readSucceeded = false;
                    }
                }
            } catch (Exception unavailable) {
                readSucceeded = false;
            }

            long now = now();
            long observedSince = diskBase != null
                    ? Math.min(state.observedSinceEpochSeconds(), diskBase.observedSinceEpochSeconds())
                    : state.observedSinceEpochSeconds();
            long baseLastHealthy = diskBase != null
                    ? Math.max(state.lastHealthyEpochSeconds(), diskBase.lastHealthyEpochSeconds())
                    : state.lastHealthyEpochSeconds();
            long nextHealthy = "PASS".equals(outcome) ? Math.max(now, baseLastHealthy) : baseLastHealthy;
            var nextState = new AttachmentIntegrityReportStore.HealthState(
                    1, observedSince, nextHealthy, !"PASS".equals(outcome));

            boolean saved;
            if (readSucceeded) {
                try {
                    store.saveHealth(nextState);
                    saved = true;
                } catch (Exception unavailable) {
                    saved = false;
                }
            } else {
                // 읽기 실패 직후에는 선행 리더의 정상 이력을 덮어쓰지 않고 관측 이상으로 남긴다.
                saved = false;
            }

            state = nextState;
            boolean healthyObs = saved && !"REPORT_FAILED".equals(outcome);
            observationHealthy = healthyObs;
            pendingLocalFailure = !healthyObs;
            stateVersion++;
        } finally {
            stateLock.unlock();
        }
    }

    /**
     * 공유 {@code health.json} 을 읽어 팔로워 인스턴스 게이지를 수렴시킨다.
     * 저장소 I/O 는 {@code stateLock} 바깥에서 수행하고 커밋 시 세대 번호를 비교해 최신 로컬 발행을 덮어쓰지 않는다.
     */
    public void refreshFromStore() {
        if (!enabled) return;
        long observedVersion;
        stateLock.lock();
        try {
            observedVersion = stateVersion;
        } finally {
            stateLock.unlock();
        }

        try {
            var existing = store.loadHealth();
            if (existing == null || existing.isEmpty()) {
                markObservationUnhealthyIfCurrent(observedVersion);
                return;
            }
            var loaded = existing.get();
            validateNotInFuture(loaded, now());

            stateLock.lock();
            try {
                if (stateVersion != observedVersion) return;
                if (pendingLocalFailure) {
                    if (!loaded.lastRunUnhealthy() && loaded.lastHealthyEpochSeconds() > state.lastHealthyEpochSeconds()) {
                        state = loaded;
                        pendingLocalFailure = false;
                        observationHealthy = true;
                        stateVersion++;
                    } else {
                        observationHealthy = false;
                    }
                    return;
                }
                state = loaded;
                observationHealthy = true;
                stateVersion++;
            } finally {
                stateLock.unlock();
            }
        } catch (Exception unavailable) {
            markObservationUnhealthyIfCurrent(observedVersion);
        }
    }

    private void markObservationUnhealthyIfCurrent(long expectedVersion) {
        stateLock.lock();
        try {
            if (stateVersion == expectedVersion) {
                observationHealthy = false;
            }
        } finally {
            stateLock.unlock();
        }
    }

    private static void validateNotInFuture(AttachmentIntegrityReportStore.HealthState health, long now) {
        if (health.observedSinceEpochSeconds() > now || health.lastHealthyEpochSeconds() > now) {
            throw new IllegalStateException("Integrity health anchors are in the future");
        }
    }

    private double healthyAgeSeconds() {
        if (!enabled) return 0;
        var current = state;
        long anchor = current.lastHealthyEpochSeconds() == 0 ? current.observedSinceEpochSeconds() : current.lastHealthyEpochSeconds();
        return Math.max(0, now() - anchor);
    }

    private long now() { return clock.instant().getEpochSecond(); }
}
