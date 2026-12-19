package nuri.business.service.file;

import tools.jackson.databind.json.JsonMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import nuri.business.service.file.dto.AttachmentIntegrityReport;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class AttachmentIntegritySchedulerTest {
    @TempDir Path directory;

    /**
     * 경보 규칙은 Prometheus 노출 이름에 결속한다. 점 표기 → 밑줄 + {@code _total} 변환을 추론하지 않고 실제
     * 레지스트리의 scrape 출력으로 고정한다 — observability-alert-rules 계약이 이 문자열을 참조한다
     * (RateLimitFilterTest 의 같은 형태).
     */
    @Test
    @DisplayName("[2026-09-23] Prometheus 로는 nuri_attachment_integrity_runs_total{outcome=...} 로 노출된다")
    void exportsPrometheusCounterName() throws Exception {
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var store = new AttachmentIntegrityReportStore(JsonMapper.builder().configureForJackson2().build(), directory.toString());
        var prometheus = new io.micrometer.prometheusmetrics.PrometheusMeterRegistry(
                io.micrometer.prometheusmetrics.PrometheusConfig.DEFAULT);
        var clock = new MutableClock();
        var health = new AttachmentIntegrityMetrics(store, prometheus, true, clock);
        var scheduler = new AttachmentIntegrityScheduler(files, references, store, prometheus, 20, health);
        // 누락 0 · 미결정 0 · dangling 0 · 완주 → outcome 은 PASS 다(스케줄러의 판정식).
        when(files.scanBounded(eq(20), any(Duration.class))).thenReturn(new AttachmentIntegrityReport(
                3, 0, List.of(), "private-root", 3, 0, 0, List.of()));
        when(references.scan(20)).thenReturn(new AttachmentReferenceIntegrityService.Result(5, 0, 2, true));

        scheduler.scan();

        org.junit.jupiter.api.Assertions.assertTrue(
                prometheus.scrape().contains("nuri_attachment_integrity_runs_total{outcome=\"PASS\"} 1.0"),
                prometheus.scrape());
        assertThat(prometheus.scrape()).contains("nuri_attachment_integrity_enabled 1.0",
                "nuri_attachment_integrity_healthy_age_seconds 0.0",
                "nuri_attachment_integrity_last_run_unhealthy 0.0",
                "nuri_attachment_integrity_observation_healthy 1.0");
    }

    @Test
    void savesAggregateResultsAndKeepsLastCompleteResultAcrossFailureAndRestart() throws Exception {
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var mapper = JsonMapper.builder().configureForJackson2().build();
        var store = new AttachmentIntegrityReportStore(mapper, directory.toString());
        var metrics = new SimpleMeterRegistry();
        var scheduler = new AttachmentIntegrityScheduler(files, references, store, metrics, 20);
        when(files.scanBounded(eq(20), any(Duration.class))).thenReturn(new AttachmentIntegrityReport(
                3, 1, List.of("private-file-path"), "private-root", 3, 1, 0, List.of("private-orphan")));
        when(references.scan(20)).thenReturn(new AttachmentReferenceIntegrityService.Result(5, 2, 2, true));
        scheduler.scan();
        String completed = Files.readString(directory.resolve("last-complete.json"));
        assertThat(completed).contains("DRIFT", "danglingReferences").doesNotContain("private-");
        when(files.scanBounded(eq(20), any(Duration.class))).thenThrow(new IllegalStateException("private-db-connection"));
        scheduler.scan();
        assertThat(Files.readString(directory.resolve("latest.json"))).contains("FAILED").doesNotContain("private-");
        assertThat(Files.readString(directory.resolve("last-complete.json"))).isEqualTo(completed);
        assertThat(metrics.counter("nuri.attachment.integrity.runs", "outcome", "FAILED").count()).isEqualTo(1);
        new AttachmentIntegrityReportStore(mapper, directory.toString()).save(Map.of("outcome", "INCOMPLETE"), false);
        assertThat(Files.readString(directory.resolve("last-complete.json"))).isEqualTo(completed);
        try (var entries = Files.list(directory)) { assertThat(entries.toList()).hasSize(3); }
        assertThat(Files.readString(directory.resolve("health.json"))).doesNotContain("private-");
    }

    @Test
    void incompleteReferenceCensusDoesNotBecomeACompletedSnapshot() throws Exception {
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var store = new AttachmentIntegrityReportStore(JsonMapper.builder().configureForJackson2().build(), directory.toString());
        when(files.scanBounded(eq(5), any(Duration.class))).thenReturn(new AttachmentIntegrityReport(0, 0, List.of(), "root", 0, 0, 0, List.of()));
        when(references.scan(5)).thenReturn(new AttachmentReferenceIntegrityService.Result(5, 0, 1, false));
        new AttachmentIntegrityScheduler(files, references, store, new SimpleMeterRegistry(), 5).scan();
        assertThat(Files.readString(directory.resolve("latest.json"))).contains("INCOMPLETE");
        assertThat(directory.resolve("last-complete.json")).doesNotExist();
    }

    @Test
    void reportWriteFailureIsVisibleAndDoesNotLeaveTheSchedulerLocked() throws Exception {
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var store = mock(AttachmentIntegrityReportStore.class);
        var metrics = new SimpleMeterRegistry();
        when(files.scanBounded(eq(5), any(Duration.class))).thenThrow(new IllegalStateException());
        doThrow(new IOException()).when(store).save(anyMap(), anyBoolean());
        var scheduler = new AttachmentIntegrityScheduler(files, references, store, metrics, 5);
        scheduler.scan();
        scheduler.scan();
        assertThat(metrics.counter("nuri.attachment.integrity.runs", "outcome", "REPORT_FAILED").count()).isEqualTo(2);
        assertThat(metrics.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1);
        assertThat(metrics.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isZero();
    }

    @Test
    void disabledScanStillExportsItsDisabledStateWithoutReadingOrWritingStorage() {
        var store = mock(AttachmentIntegrityReportStore.class);
        var prometheus = new io.micrometer.prometheusmetrics.PrometheusMeterRegistry(
                io.micrometer.prometheusmetrics.PrometheusConfig.DEFAULT);
        var health = new AttachmentIntegrityMetrics(store, prometheus, false, new MutableClock());
        assertThat(prometheus.scrape()).contains("nuri_attachment_integrity_enabled 0.0",
                "nuri_attachment_integrity_healthy_age_seconds 0.0",
                "nuri_attachment_integrity_last_run_unhealthy 0.0",
                "nuri_attachment_integrity_observation_healthy 0.0");
        // Gauge는 약한 참조다. Spring bean과 달리 이 fixture는 직접 수명을 유지해야 NaN이 되지 않는다.
        java.lang.ref.Reference.reachabilityFence(health);
        verifyNoInteractions(store);
        try (var context = new org.springframework.context.annotation.AnnotationConfigApplicationContext()) {
            context.getEnvironment().getPropertySources().addFirst(new org.springframework.core.env.MapPropertySource("disabled", Map.of(
                    "nuri.attachment.integrity.enabled", "false")));
            context.registerBean(AttachmentIntegrityReportStore.class, () -> new AttachmentIntegrityReportStore(
                    JsonMapper.builder().configureForJackson2().build(), directory.resolve("unused").toString()));
            context.registerBean(io.micrometer.core.instrument.MeterRegistry.class, SimpleMeterRegistry::new);
            context.register(AttachmentIntegrityMetrics.class, AttachmentIntegrityScheduler.class);
            context.refresh();
            assertThat(context.getBeansOfType(AttachmentIntegrityScheduler.class)).isEmpty();
            assertThat(context.getBeansOfType(AttachmentIntegrityMetrics.class)).hasSize(1);
            assertThat(directory.resolve("unused")).doesNotExist();
        }
    }

    @Test
    void neverRunGraceInitialFailureAndPassAnchorSurviveRestartAndDrift() throws Exception {
        var clock = new MutableClock();
        var store = new AttachmentIntegrityReportStore(JsonMapper.builder().configureForJackson2().build(), directory.toString());
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var metrics = new SimpleMeterRegistry();
        new AttachmentIntegrityMetrics(store, metrics, true, clock);
        long firstEnabled = store.loadHealth().orElseThrow().observedSinceEpochSeconds();
        clock.advance(Duration.ofHours(27));
        var restartedMetrics = new SimpleMeterRegistry();
        var health = new AttachmentIntegrityMetrics(store, restartedMetrics, true, clock);
        assertThat(restartedMetrics.get(AttachmentIntegrityMetrics.HEALTHY_AGE).gauge().value()).isEqualTo(97200);
        assertThat(store.loadHealth().orElseThrow().observedSinceEpochSeconds()).isEqualTo(firstEnabled);
        when(files.scanBounded(eq(5), any(Duration.class))).thenThrow(new IllegalStateException("private-data"));
        var scheduler = new AttachmentIntegrityScheduler(files, references, store, restartedMetrics, 5, health);
        scheduler.scan();
        assertThat(restartedMetrics.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1);
        assertThat(store.loadHealth().orElseThrow().lastHealthyEpochSeconds()).isZero();
        clock.advance(Duration.ofMinutes(1));
        when(files.scanBounded(eq(5), any(Duration.class))).thenReturn(new AttachmentIntegrityReport(
                3, 0, List.of(), "private-root", 3, 0, 0, List.of()));
        when(references.scan(5)).thenReturn(new AttachmentReferenceIntegrityService.Result(5, 0, 1, true));
        scheduler.scan();
        long pass = store.loadHealth().orElseThrow().lastHealthyEpochSeconds();
        assertThat(pass).isEqualTo(clock.instant().getEpochSecond());
        assertThat(restartedMetrics.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isZero();
        clock.advance(Duration.ofHours(4));
        when(files.scanBounded(eq(5), any(Duration.class))).thenReturn(new AttachmentIntegrityReport(
                3, 1, List.of("private-filename"), "private-root", 3, 0, 0, List.of()));
        scheduler.scan();
        assertThat(Files.readString(directory.resolve("last-complete.json"))).contains("DRIFT");
        assertThat(store.loadHealth().orElseThrow().lastHealthyEpochSeconds()).isEqualTo(pass);
        var afterDriftRestart = new SimpleMeterRegistry();
        var afterDriftHealth = new AttachmentIntegrityMetrics(store, afterDriftRestart, true, clock);
        assertThat(afterDriftRestart.get(AttachmentIntegrityMetrics.HEALTHY_AGE).gauge().value()).isEqualTo(14400);
        assertThat(afterDriftRestart.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1);
        java.lang.ref.Reference.reachabilityFence(afterDriftHealth);
        when(references.scan(5)).thenReturn(new AttachmentReferenceIntegrityService.Result(5, 0, 1, false));
        scheduler.scan();
        assertThat(store.loadHealth().orElseThrow().lastHealthyEpochSeconds()).isEqualTo(pass);
        assertThat(Files.readString(directory.resolve("health.json"))).doesNotContain("private-");
    }

    @Test
    void corruptedOversizedFutureAndUnwritableHealthRemainVisibleWithoutReplacingTheEvidence() throws Exception {
        var clock = new MutableClock();
        for (String bad : List.of("invalid-json", "x".repeat(4097),
                "{\"schemaVersion\":1,\"observedSinceEpochSeconds\":9999999999,\"lastHealthyEpochSeconds\":0,\"lastRunUnhealthy\":false}")) {
            Files.writeString(directory.resolve("health.json"), bad);
            var registry = new SimpleMeterRegistry();
            var invalidHealth = new AttachmentIntegrityMetrics(new AttachmentIntegrityReportStore(
                    JsonMapper.builder().configureForJackson2().build(), directory.toString()), registry, true, clock);
            assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isZero();
            java.lang.ref.Reference.reachabilityFence(invalidHealth);
            assertThat(Files.readString(directory.resolve("health.json"))).isEqualTo(bad);
        }
        var store = mock(AttachmentIntegrityReportStore.class);
        var registry = new SimpleMeterRegistry();
        var health = new AttachmentIntegrityMetrics(store, registry, true, clock);
        doThrow(new IOException("private-path")).when(store).saveHealth(any());
        clock.advance(Duration.ofMinutes(2));
        health.recordOutcome("FAILED");
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isZero();
        assertThat(registry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1);

        var restoredDirectory = directory.resolve("restored");
        var persistedStore = new AttachmentIntegrityReportStore(
                JsonMapper.builder().configureForJackson2().build(), restoredDirectory.toString());
        var persistedHealth = new AttachmentIntegrityMetrics(persistedStore, new SimpleMeterRegistry(), true, clock);
        persistedHealth.recordOutcome("PASS");
        var anchors = persistedStore.loadHealth().orElseThrow();
        String persisted = Files.readString(restoredDirectory.resolve("health.json"));
        clock.advance(Duration.ofMinutes(2));
        var unavailableStore = spy(persistedStore);
        doThrow(new IOException("private-path")).when(unavailableStore).probeWritable();
        var restoredRegistry = new SimpleMeterRegistry();
        var restoredHealth = new AttachmentIntegrityMetrics(unavailableStore, restoredRegistry, true, clock);
        assertThat(restoredRegistry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isZero();
        assertThat(restoredRegistry.get(AttachmentIntegrityMetrics.HEALTHY_AGE).gauge().value()).isEqualTo(120);
        assertThat(restoredRegistry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isZero();
        java.lang.ref.Reference.reachabilityFence(restoredHealth);
        verify(unavailableStore).probeWritable();
        verify(unavailableStore, never()).saveHealth(any());
        assertThat(persistedStore.loadHealth().orElseThrow()).isEqualTo(anchors);
        assertThat(Files.readString(restoredDirectory.resolve("health.json"))).isEqualTo(persisted);
    }

    @Test
    void distributedLockSkipsConcurrentNodeAndRefreshesFollowerMetrics() throws Exception {
        var clock = new MutableClock();
        var store = new AttachmentIntegrityReportStore(JsonMapper.builder().configureForJackson2().build(), directory.toString());
        var leaderFiles = mock(AttachmentIntegrityService.class);
        var leaderRefs = mock(AttachmentReferenceIntegrityService.class);
        when(leaderFiles.scanBounded(eq(10), any(Duration.class))).thenReturn(
                new AttachmentIntegrityReport(2, 0, List.of(), "root", 2, 0, 0, List.of()));
        when(leaderRefs.scan(10)).thenReturn(new AttachmentReferenceIntegrityService.Result(2, 0, 1, true));

        var leaderRegistry = new SimpleMeterRegistry();
        var followerRegistry = new SimpleMeterRegistry();
        var leaderHealth = new AttachmentIntegrityMetrics(store, leaderRegistry, true, clock);
        var followerHealth = new AttachmentIntegrityMetrics(store, followerRegistry, true, clock);

        clock.advance(Duration.ofSeconds(30));
        var leaderScheduler = new AttachmentIntegrityScheduler(
                leaderFiles, leaderRefs, store, leaderRegistry, 10, leaderHealth, DistributedSchedulerLock.inJvmOnly(), null, clock);
        leaderScheduler.scan();

        // 다른 노드가 락을 쥐고 있어 스캔을 건너뛰면 스캔·저장을 실행하지 않고 공유 health.json 으로 팔로워 게이지만 수렴시킨다.
        var followerFiles = mock(AttachmentIntegrityService.class);
        var followerRefs = mock(AttachmentReferenceIntegrityService.class);
        DistributedSchedulerLock heldElsewhere = mock(DistributedSchedulerLock.class);
        when(heldElsewhere.runExclusive(
                eq(AttachmentIntegrityScheduler.LOCK_NAME),
                org.mockito.ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any()))
                .thenReturn(false);
        var followerScheduler = new AttachmentIntegrityScheduler(
                followerFiles, followerRefs, store, followerRegistry, 10, followerHealth, heldElsewhere, null, clock);

        followerScheduler.scan();

        verifyNoInteractions(followerFiles, followerRefs);
        assertThat(followerRegistry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isEqualTo(1.0);
        assertThat(followerRegistry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isZero();
        assertThat(followerRegistry.get(AttachmentIntegrityMetrics.HEALTHY_AGE).gauge().value()).isZero();
    }

    @Test
    void transactionBarrierRejectionSkipsReportWriteAndRollsBack() {
        var clock = new MutableClock();
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var store = mock(AttachmentIntegrityReportStore.class);
        var metrics = new SimpleMeterRegistry();
        var health = mock(AttachmentIntegrityMetrics.class);

        when(files.scanBounded(eq(10), any(Duration.class))).thenReturn(
                new AttachmentIntegrityReport(1, 0, List.of(), "root", 1, 0, 0, List.of()));
        when(references.scan(10)).thenReturn(new AttachmentReferenceIntegrityService.Result(1, 0, 1, true));

        DistributedSchedulerLock barrierRejectedLock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease rejectedLease = new DistributedSchedulerLock.LockLease() {
            @Override public boolean isHeld() { return true; }
            @Override public boolean acquireTransactionBarrier(org.springframework.transaction.TransactionStatus txStatus) { return false; }
        };
        when(barrierRejectedLock.runExclusive(
                eq(AttachmentIntegrityScheduler.LOCK_NAME),
                org.mockito.ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any()))
                .thenAnswer(inv -> {
                    Consumer<DistributedSchedulerLock.LockLease> work = inv.getArgument(1);
                    work.accept(rejectedLease);
                    return true;
                });
        var txManager = mock(PlatformTransactionManager.class);
        var status = new SimpleTransactionStatus();
        when(txManager.getTransaction(any())).thenReturn(status);
        var beans = new StaticListableBeanFactory();
        beans.addBean("txManager", txManager);

        var scheduler = new AttachmentIntegrityScheduler(
                files, references, store, metrics, 10, health,
                barrierRejectedLock, beans.getBeanProvider(PlatformTransactionManager.class), clock);
        scheduler.scan();

        verifyNoInteractions(store);
        verify(health).refreshFromStore();
        verify(health, never()).recordOutcome(any());
        assertThat(status.isRollbackOnly()).isTrue();
        verify(txManager).commit(status);
    }

    @Test
    void publishTransactionFailureDoesNotPropagateAndTriggersRefresh() {
        var clock = new MutableClock();
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var store = mock(AttachmentIntegrityReportStore.class);
        var metrics = new SimpleMeterRegistry();
        var health = mock(AttachmentIntegrityMetrics.class);

        when(files.scanBounded(eq(10), any(Duration.class))).thenReturn(
                new AttachmentIntegrityReport(1, 0, List.of(), "root", 1, 0, 0, List.of()));
        when(references.scan(10)).thenReturn(new AttachmentReferenceIntegrityService.Result(1, 0, 1, true));

        DistributedSchedulerLock.LockLease heldLease = mock(DistributedSchedulerLock.LockLease.class);
        when(heldLease.isHeld()).thenReturn(true);
        DistributedSchedulerLock heldLock = mock(DistributedSchedulerLock.class);
        when(heldLock.runExclusive(
                eq(AttachmentIntegrityScheduler.LOCK_NAME),
                org.mockito.ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any()))
                .thenAnswer(inv -> {
                    Consumer<DistributedSchedulerLock.LockLease> work = inv.getArgument(1);
                    work.accept(heldLease);
                    return true;
                });

        var txManager = mock(PlatformTransactionManager.class);
        when(txManager.getTransaction(any())).thenThrow(
                new org.springframework.transaction.CannotCreateTransactionException("jdbc:postgresql://secret-db:5432"));
        var beans = new StaticListableBeanFactory();
        beans.addBean("txManager", txManager);

        var scheduler = new AttachmentIntegrityScheduler(
                files, references, store, metrics, 10, health,
                heldLock, beans.getBeanProvider(PlatformTransactionManager.class), clock);
        org.assertj.core.api.Assertions.assertThatCode(scheduler::scan).doesNotThrowAnyException();

        verifyNoInteractions(store);
        verify(health).refreshFromStore();
        verify(health, never()).recordOutcome(any());
    }

    @Test
    void initializeHealthIfAbsentDoesNotClobberExistingHealthOnConcurrentBoot() throws Exception {
        var clock = new MutableClock();
        var mapper = JsonMapper.builder().configureForJackson2().build();
        var store = new AttachmentIntegrityReportStore(mapper, directory.toString());
        var existingHealth = new AttachmentIntegrityReportStore.HealthState(1, 100L, 200L, true);
        store.saveHealth(existingHealth);

        var spyStore = spy(store);
        // 첫 loadHealth 는 빈 상태로 보여 초기화 경합을 유도하지만, 하드링크는 이미 있는 health.json 을 보존해야 한다.
        when(spyStore.loadHealth())
                .thenReturn(java.util.Optional.empty())
                .thenAnswer(inv -> store.loadHealth());
        clock.advance(Duration.ofSeconds(300));

        var registry = new SimpleMeterRegistry();
        var concurrentHealth = new AttachmentIntegrityMetrics(spyStore, registry, true, clock);

        assertThat(store.loadHealth().orElseThrow()).isEqualTo(existingHealth);
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isEqualTo(1.0);
        assertThat(registry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1.0);
        assertThat(registry.get(AttachmentIntegrityMetrics.HEALTHY_AGE).gauge().value())
                .isEqualTo(clock.instant().getEpochSecond() - 200L);
        java.lang.ref.Reference.reachabilityFence(concurrentHealth);
    }

    @Test
    void concurrentSlowRefreshDoesNotOverwriteFresherRecordOutcome() throws Exception {
        var clock = new MutableClock();
        var mapper = JsonMapper.builder().configureForJackson2().build();
        var spyStore = spy(new AttachmentIntegrityReportStore(mapper, directory.toString()));
        var registry = new SimpleMeterRegistry();
        var metrics = new AttachmentIntegrityMetrics(spyStore, registry, true, clock);

        clock.advance(Duration.ofMinutes(2));
        metrics.recordOutcome("FAILED");
        assertThat(registry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1.0);

        var refreshReadEntered = new CountDownLatch(1);
        var releaseRefresh = new CountDownLatch(1);
        doAnswer(invocation -> {
            if ("slow-refresh".equals(Thread.currentThread().getName())) {
                Object olderDiskState = invocation.callRealMethod();
                refreshReadEntered.countDown();
                assertThat(releaseRefresh.await(5, TimeUnit.SECONDS)).isTrue();
                return olderDiskState;
            }
            return invocation.callRealMethod();
        }).when(spyStore).loadHealth();

        var refreshThread = new Thread(metrics::refreshFromStore, "slow-refresh");
        refreshThread.start();
        assertThat(refreshReadEntered.await(5, TimeUnit.SECONDS)).isTrue();

        clock.advance(Duration.ofMinutes(3));
        metrics.recordOutcome("PASS");
        releaseRefresh.countDown();
        refreshThread.join(5_000);

        assertThat(registry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isZero();
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isEqualTo(1.0);
    }

    @Test
    void refreshFromStoreReflectsMissingFileRecoveryAndPendingLocalFailureFloor() throws Exception {
        var clock = new MutableClock();
        var mapper = JsonMapper.builder().configureForJackson2().build();
        var baseStore = new AttachmentIntegrityReportStore(mapper, directory.toString());
        var spyStore = spy(baseStore);
        var registry = new SimpleMeterRegistry();
        var metrics = new AttachmentIntegrityMetrics(spyStore, registry, true, clock);

        // health.json 이 사라지면 정상 관측으로 남지 않고, 다시 복구되면 수렴한다.
        Files.delete(directory.resolve("health.json"));
        metrics.refreshFromStore();
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isZero();
        baseStore.saveHealth(new AttachmentIntegrityReportStore.HealthState(1, clock.instant().getEpochSecond(), 0L, false));
        metrics.refreshFromStore();
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isEqualTo(1.0);

        // 로컬 실패 기록 이후, 이전 PASS(lastHealthy <= localLastHealthy) 로는 실패 상태가 덮이지 않고 더 최신 PASS 에서만 복구된다.
        clock.advance(Duration.ofMinutes(1));
        long olderLeaderPass = clock.instant().getEpochSecond();
        baseStore.saveHealth(new AttachmentIntegrityReportStore.HealthState(
                1, olderLeaderPass, olderLeaderPass, false));
        clock.advance(Duration.ofMinutes(1));
        doThrow(new IOException("disk read-only")).when(spyStore).saveHealth(any());
        metrics.recordOutcome("REPORT_FAILED");
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isZero();
        assertThat(registry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1.0);

        reset(spyStore);
        baseStore.saveHealth(new AttachmentIntegrityReportStore.HealthState(
                1, olderLeaderPass, olderLeaderPass, false));
        metrics.refreshFromStore();
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isZero();
        assertThat(registry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isEqualTo(1.0);

        clock.advance(Duration.ofMinutes(2));
        long newerLeaderPass = clock.instant().getEpochSecond();
        baseStore.saveHealth(new AttachmentIntegrityReportStore.HealthState(
                1, olderLeaderPass, newerLeaderPass, false));
        metrics.refreshFromStore();
        assertThat(registry.get(AttachmentIntegrityMetrics.OBSERVATION_HEALTHY).gauge().value()).isEqualTo(1.0);
        assertThat(registry.get(AttachmentIntegrityMetrics.LAST_RUN_UNHEALTHY).gauge().value()).isZero();
    }

    @Test
    void refreshHealthRunsOnDedicatedHealthExecutor() throws Exception {
        var store = new AttachmentIntegrityReportStore(JsonMapper.builder().configureForJackson2().build(), directory.toString());
        var threadName = new AtomicReference<String>();
        var metrics = spy(new AttachmentIntegrityMetrics(store, new SimpleMeterRegistry(), true, new MutableClock()));
        doAnswer(invocation -> {
            threadName.set(Thread.currentThread().getName());
            return invocation.callRealMethod();
        }).when(metrics).refreshFromStore();

        var latch = new CountDownLatch(1);
        try (var context = new org.springframework.context.annotation.AnnotationConfigApplicationContext()) {
            context.getEnvironment().getPropertySources().addFirst(new org.springframework.core.env.MapPropertySource("refresh-test", Map.of(
                    "nuri.attachment.integrity.enabled", "true",
                    "nuri.attachment.integrity.cron", "0 0 0 1 1 *",
                    "nuri.attachment.integrity.health-refresh-ms", "50")));
            context.registerBean(AttachmentIntegrityService.class, () -> mock(AttachmentIntegrityService.class));
            context.registerBean(AttachmentReferenceIntegrityService.class, () -> mock(AttachmentReferenceIntegrityService.class));
            context.registerBean(AttachmentIntegrityReportStore.class, () -> store);
            context.registerBean(io.micrometer.core.instrument.MeterRegistry.class, SimpleMeterRegistry::new);
            context.registerBean(AttachmentIntegrityMetrics.class, () -> metrics);
            context.registerBean(DistributedSchedulerLock.class, DistributedSchedulerLock::inJvmOnly);
            context.register(SchedulingEnabled.class, AttachmentIntegrityConfig.class, AttachmentIntegrityScheduler.class);
            context.refresh();
            assertThat(context.getBean(AttachmentIntegrityConfig.class)).isNotNull();
            org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> {
                assertThat(threadName.get()).startsWith("attachment-integrity-health-");
                latch.countDown();
            });
            assertThat(latch.await(1, TimeUnit.SECONDS)).isTrue();
            verify(metrics, org.mockito.Mockito.atLeastOnce()).refreshFromStore();
        }
    }

    @org.springframework.boot.test.context.TestConfiguration(proxyBeanMethods = false)
    @org.springframework.scheduling.annotation.EnableScheduling
    @org.springframework.scheduling.annotation.EnableAsync
    static class SchedulingEnabled { }

    @Test
    void configuredCronActuallyRunsOnTheDedicatedExecutorAndWritesAReport() {
        var files = mock(AttachmentIntegrityService.class);
        var references = mock(AttachmentReferenceIntegrityService.class);
        var thread = new AtomicReference<String>();
        when(files.scanBounded(eq(5), any(Duration.class))).thenAnswer(invocation -> {
            thread.set(Thread.currentThread().getName());
            return new AttachmentIntegrityReport(0, 0, List.of(), "root", 0, 0, 0, List.of());
        });
        when(references.scan(5)).thenReturn(new AttachmentReferenceIntegrityService.Result(0, 0, 1, true));
        try (var context = new org.springframework.context.annotation.AnnotationConfigApplicationContext()) {
            context.getEnvironment().getPropertySources().addFirst(new org.springframework.core.env.MapPropertySource("scan-test", Map.of(
                    "nuri.attachment.integrity.enabled", "true", "nuri.attachment.integrity.cron", "*/1 * * * * *", "nuri.attachment.integrity.max-items", "5")));
            context.registerBean(AttachmentIntegrityService.class, () -> files);
            context.registerBean(AttachmentReferenceIntegrityService.class, () -> references);
            context.registerBean(AttachmentIntegrityReportStore.class, () -> new AttachmentIntegrityReportStore(JsonMapper.builder().configureForJackson2().build(), directory.toString()));
            context.registerBean(io.micrometer.core.instrument.MeterRegistry.class, SimpleMeterRegistry::new);
            context.registerBean(DistributedSchedulerLock.class, DistributedSchedulerLock::inJvmOnly);
            context.register(SchedulingEnabled.class, AttachmentIntegrityConfig.class, AttachmentIntegrityMetrics.class, AttachmentIntegrityScheduler.class);
            context.refresh();
            org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(10)).untilAsserted(() -> {
                assertThat(directory.resolve("last-complete.json")).exists();
                assertThat(Files.readString(directory.resolve("last-complete.json"))).contains("PASS");
                assertThat(thread.get()).startsWith("attachment-integrity-");
            });
        }
    }

    private static final class MutableClock extends Clock {
        private Instant instant = Instant.parse("2026-10-01T00:00:00Z");
        void advance(Duration duration) { instant = instant.plus(duration); }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return instant; }
    }
}
