package nuri.business.service.system.job;

import java.math.BigInteger;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import nuri.business.domain.system.job.DurableJob;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkHandler;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class DurableWorkDispatcherTest {
    private final DurableJobRepository repository = mock(DurableJobRepository.class);
    private final DurableWorkHandler handler = mock(DurableWorkHandler.class);
    private final PlatformTransactionManager manager = mock(PlatformTransactionManager.class);
    private final TaskScheduler scheduler = mock(TaskScheduler.class);
    private final ScheduledFuture<?> heartbeat = mock(ScheduledFuture.class);
    private final AtomicReference<Runnable> renewal = new AtomicReference<>();
    private final DurableWork work = new DurableWork(UUID.randomUUID(), "TEST", "reference");

    @BeforeEach
    void prepare() {
        when(handler.type()).thenReturn(work.type());
        when(handler.maximumConcurrentExecutions()).thenReturn(1);
        when(manager.getTransaction(any())).thenAnswer(call -> new SimpleTransactionStatus());
        when(scheduler.scheduleWithFixedDelay(any(Runnable.class), any(Instant.class), eq(Duration.ofSeconds(30))))
                .thenAnswer(call -> {
                    renewal.set(call.getArgument(0));
                    return heartbeat;
                });
    }

    @Test
    void rejectedSubmissionNeverClaimsAndAcceptedWorkClaimsOnlyInsideTheWorker() {
        var saturated = dispatcher(command -> { throw new RejectedExecutionException("full"); });
        saturated.dispatch();
        verifyNoInteractions(repository);

        List<Runnable> admitted = new ArrayList<>();
        dispatcher(admitted::add).dispatch();
        assertThat(admitted).hasSize(4);
        verifyNoInteractions(repository);

        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.empty());
        admitted.getFirst().run();
        verify(repository).claimNext(any(), anyCollection());
        verify(handler, never()).execute(any());
    }

    @Test
    void pausedTypeIsNotClaimedAndAFailingPauseCheckSkipsOnlyThatType() {
        DurableWorkHandler other = mock(DurableWorkHandler.class);
        when(other.type()).thenReturn("OTHER");
        when(other.maximumConcurrentExecutions()).thenReturn(1);
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.empty());
        var sync = new DurableWorkDispatcher(repository, List.of(handler, other), manager, true, null, Runnable::run, null);

        when(handler.paused()).thenReturn(true);
        assertThat(sync.dispatchOne()).isFalse();
        verify(repository).claimNext(any(), eq(List.of("OTHER")));

        when(handler.paused()).thenThrow(new IllegalStateException("unreadable marker"));
        assertThat(sync.dispatchOne()).isFalse();
        verify(repository, times(2)).claimNext(any(), eq(List.of("OTHER")));

        when(other.paused()).thenReturn(true);
        assertThat(sync.dispatchOne()).isFalse();
        verify(repository, times(2)).claimNext(any(), anyCollection());
        verify(handler, never()).execute(any());
    }

    @Test
    void interruptedWorkerDoesNotClaimAnotherJobDuringShutdown() {
        List<Runnable> admitted = new ArrayList<>();
        dispatcher(admitted::add).dispatch();
        try {
            Thread.currentThread().interrupt();
            admitted.getFirst().run();
            verifyNoInteractions(repository);
        } finally {
            Thread.interrupted();
        }
    }

    @Test
    void renewalRunsWithTheCurrentTokenAndStopsBeforeTheSuccessAcknowledgement() {
        DurableJob job = readyJob();
        doAnswer(call -> {
            assertThat(job.getPrcsSttsNm()).isEqualTo("RUNNING");
            renewal.get().run();
            verify(repository).renewLease(eq(BigInteger.ONE), eq(job.getJobNo()), any(LocalDateTime.class));
            verify(repository, never()).findLocked(any());
            verify(heartbeat, never()).cancel(anyBoolean());
            return null;
        }).when(handler).execute(work);

        assertThat(dispatcher(Runnable::run).dispatchOne()).isTrue();

        var order = inOrder(heartbeat, repository);
        order.verify(heartbeat).cancel(false);
        order.verify(repository).findLocked(BigInteger.ONE);
        assertThat(job.getPrcsSttsNm()).isEqualTo("SUCCEEDED");
        assertThat(job.getRtryNmtm()).isEqualTo(BigInteger.ONE);
    }

    @Test
    void transientHeartbeatFailureAllowsLaterRenewalAndPreservesHandlerFailure() {
        DurableJob job = readyJob();
        when(repository.renewLease(eq(BigInteger.ONE), anyString(), any()))
                .thenThrow(new org.springframework.dao.QueryTimeoutException("unavailable"))
                .thenReturn(1);
        doAnswer(call -> {
            renewal.get().run();
            renewal.get().run();
            throw new IllegalStateException("handler failed");
        }).when(handler).execute(work);

        assertThat(dispatcher(Runnable::run).dispatchOne()).isTrue();

        verify(repository, times(2)).renewLease(eq(BigInteger.ONE), anyString(), any());
        verify(heartbeat).cancel(false);
        assertThat(job.getPrcsSttsNm()).isEqualTo("RETRY");
        assertThat(job.getRtryNmtm()).isEqualTo(BigInteger.ONE);
    }

    @Test
    void schedulerShutdownDoesNotStartAHandlerWithoutLeaseRenewal() {
        DurableJob job = readyJob();
        when(scheduler.scheduleWithFixedDelay(any(Runnable.class), any(Instant.class), any(Duration.class)))
                .thenThrow(new RejectedExecutionException("closed"));

        assertThat(dispatcher(Runnable::run).dispatchOne()).isTrue();

        verify(handler, never()).execute(any());
        assertThat(job.getPrcsSttsNm()).isEqualTo("RETRY");
    }

    @Test
    void claimCommitReservesCapacityAtomicallyAndOtherTypesProgressDuringSlowDelivery() throws Exception {
        DurableJob first = job(work, 1);
        DurableWork followingWork = new DurableWork(UUID.randomUUID(), work.type(), "following");
        DurableJob following = job(followingWork, 2);
        DurableWork otherWork = new DurableWork(UUID.randomUUID(), "OTHER", "reference");
        DurableJob other = job(otherWork, 3);
        var otherHandler = new DurableWorkHandler() {
            @Override public String type() { return otherWork.type(); }
            @Override public void execute(DurableWork delivered) { assertThat(delivered).isEqualTo(otherWork); }
        };
        var pending = new ConcurrentLinkedQueue<>(List.of(first, following, other));
        Map<BigInteger, DurableJob> jobs = Map.of(first.getJobSn(), first, following.getJobSn(), following,
                other.getJobSn(), other);
        List<List<String>> eligibleClaims = Collections.synchronizedList(new ArrayList<>());
        when(repository.claimNext(any(), anyCollection())).thenAnswer(call -> {
            Collection<String> eligible = call.getArgument(1);
            eligibleClaims.add(List.copyOf(eligible));
            return pending.stream().filter(candidate -> eligible.contains(candidate.getJobSeNm()))
                    .filter(pending::remove).findFirst();
        });
        when(repository.findLocked(any())).thenAnswer(call -> Optional.ofNullable(jobs.get(call.getArgument(0))));
        var claimCommitEntered = new CountDownLatch(1);
        var releaseClaimCommit = new CountDownLatch(1);
        var deliveryEntered = new CountDownLatch(1);
        var releaseDelivery = new CountDownLatch(1);
        var firstCommit = new AtomicBoolean(true);
        doAnswer(call -> {
            if (firstCommit.compareAndSet(true, false)) {
                claimCommitEntered.countDown();
                assertThat(releaseClaimCommit.await(5, TimeUnit.SECONDS)).isTrue();
            }
            return null;
        }).when(manager).commit(any());
        doAnswer(call -> {
            deliveryEntered.countDown();
            assertThat(releaseDelivery.await(5, TimeUnit.SECONDS)).isTrue();
            throw new IllegalStateException("slow delivery failed");
        }).when(handler).execute(work);
        var dispatcher = new DurableWorkDispatcher(repository, List.of(handler, otherHandler), manager,
                true, null, Runnable::run, null);

        try (var workers = Executors.newFixedThreadPool(2)) {
            var firstExecution = workers.submit(dispatcher::dispatchOne);
            try {
                assertThat(claimCommitEntered.await(5, TimeUnit.SECONDS)).isTrue();
                var secondStarted = new CountDownLatch(1);
                var secondExecution = workers.submit(() -> {
                    secondStarted.countDown();
                    return dispatcher.dispatchOne();
                });
                assertThat(secondStarted.await(5, TimeUnit.SECONDS)).isTrue();
                // A second worker cannot inspect capacity before the first claim's commit and reservation.
                assertThatThrownBy(() -> secondExecution.get(100, TimeUnit.MILLISECONDS))
                        .isInstanceOf(TimeoutException.class);
                verify(repository, times(1)).claimNext(any(), anyCollection());
                releaseClaimCommit.countDown();
                assertThat(deliveryEntered.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(secondExecution.get(5, TimeUnit.SECONDS)).isTrue();
                assertThat(eligibleClaims.get(1)).containsExactly("OTHER");
                assertThat(other.getPrcsSttsNm()).isEqualTo("SUCCEEDED");
                assertThat(following.getPrcsSttsNm()).isEqualTo("PENDING");
                verify(handler, never()).execute(followingWork);
            } finally {
                releaseClaimCommit.countDown();
                releaseDelivery.countDown();
            }
            assertThat(firstExecution.get(5, TimeUnit.SECONDS)).isTrue();
        }
        assertThat(first.getPrcsSttsNm()).isEqualTo("RETRY");
        assertThat(dispatcher.dispatchOne()).isTrue();
        verify(handler).execute(followingWork);
        assertThat(following.getPrcsSttsNm()).isEqualTo("SUCCEEDED");
    }

    @Test
    void acknowledgementFailureReturnsCapacityForTheNextClaim() {
        DurableJob first = job(work, 1);
        DurableWork followingWork = new DurableWork(UUID.randomUUID(), work.type(), "following");
        DurableJob following = job(followingWork, 2);
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.of(first)).thenReturn(Optional.of(following));
        when(repository.findLocked(BigInteger.ONE)).thenThrow(new IllegalStateException("acknowledgement unavailable"));
        when(repository.findLocked(BigInteger.TWO)).thenReturn(Optional.of(following));
        var dispatcher = dispatcher(Runnable::run);

        assertThatThrownBy(dispatcher::dispatchOne).isInstanceOf(IllegalStateException.class);
        assertThat(dispatcher.dispatchOne()).isTrue();

        verify(handler).execute(followingWork);
        assertThat(following.getPrcsSttsNm()).isEqualTo("SUCCEEDED");
    }

    @Test
    void emptyAndExhaustedClaimsDoNotConsumeExecutionCapacity() {
        DurableJob exhausted = job(work, 1);
        ReflectionTestUtils.setField(exhausted, "rtryNmtm", BigInteger.valueOf(8));
        DurableWork followingWork = new DurableWork(UUID.randomUUID(), work.type(), "following");
        DurableJob following = job(followingWork, 2);
        when(repository.claimNext(any(), anyCollection()))
                .thenReturn(Optional.empty()).thenReturn(Optional.of(exhausted)).thenReturn(Optional.of(following));
        when(repository.findLocked(BigInteger.TWO)).thenReturn(Optional.of(following));
        var dispatcher = dispatcher(Runnable::run);

        assertThat(dispatcher.dispatchOne()).isFalse();
        assertThat(dispatcher.dispatchOne()).isTrue();
        assertThat(dispatcher.dispatchOne()).isTrue();

        verify(handler, never()).execute(work);
        verify(handler).onTerminal(work, false);
        verify(handler).execute(followingWork);
        assertThat(exhausted.getPrcsSttsNm()).isEqualTo("FAILED");
        assertThat(following.getPrcsSttsNm()).isEqualTo("SUCCEEDED");
    }

    @Test
    void claimAndReleaseUseExplicitLockInsteadOfSynchronizedMonitors() throws NoSuchMethodException {
        assertThat(java.lang.reflect.Modifier.isSynchronized(
                DurableWorkDispatcher.class.getDeclaredMethod("claimAvailable").getModifiers())).isFalse();
        assertThat(java.lang.reflect.Modifier.isSynchronized(
                DurableWorkDispatcher.class.getDeclaredMethod("releaseExecution", String.class).getModifiers())).isFalse();
    }

    @Test
    void constructorValidatesConcurrencyAndDuplicateHandlerAndConfiguresTransactions() {
        DurableWorkHandler invalidLimit = mock(DurableWorkHandler.class);
        when(invalidLimit.maximumConcurrentExecutions()).thenReturn(0);
        assertThatThrownBy(() -> new DurableWorkDispatcher(repository, List.of(invalidLimit), manager, true))
                .isInstanceOf(IllegalArgumentException.class);

        DurableWorkHandler duplicate = mock(DurableWorkHandler.class);
        when(duplicate.type()).thenReturn(work.type());
        when(duplicate.maximumConcurrentExecutions()).thenReturn(1);
        assertThatThrownBy(() -> new DurableWorkDispatcher(repository, List.of(handler, duplicate), manager, true))
                .isInstanceOf(IllegalStateException.class);

        var simple = new DurableWorkDispatcher(repository, List.of(handler), manager, true);
        var tx = (org.springframework.transaction.support.TransactionTemplate)
                ReflectionTestUtils.getField(simple, "transaction");
        var hbTx = (org.springframework.transaction.support.TransactionTemplate)
                ReflectionTestUtils.getField(simple, "heartbeatTransaction");
        assertThat(tx.getPropagationBehavior())
                .isEqualTo(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        assertThat(hbTx.getPropagationBehavior())
                .isEqualTo(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        assertThat(hbTx.getTimeout()).isEqualTo(3);
    }

    @Test
    void disabledDispatcherAndSaturatedTypesAndWorkerExceptionsAreHandledSafely() {
        var disabled = new DurableWorkDispatcher(repository, List.of(handler), manager, false);
        disabled.dispatch();
        verifyNoInteractions(repository);

        List<Runnable> admitted = new ArrayList<>();
        var active = dispatcher(admitted::add);
        when(repository.claimNext(any(), anyCollection())).thenThrow(new IllegalStateException("claim failed"));
        active.dispatch();
        assertThat(admitted).hasSize(4);
        admitted.getFirst().run();
        verify(repository, times(1)).claimNext(any(), anyCollection());

        // 20-item per-drain cap stops even when jobs remain available
        reset(repository);
        when(repository.claimNext(any(), anyCollection())).thenAnswer(call -> {
            DurableJob item = job(work, 99);
            when(repository.findLocked(BigInteger.valueOf(99))).thenReturn(Optional.of(item));
            return Optional.of(item);
        });
        List<Runnable> drainWorkers = new ArrayList<>();
        dispatcher(drainWorkers::add).dispatch();
        drainWorkers.getFirst().run();
        verify(repository, times(20)).claimNext(any(), anyCollection());
        verify(handler, times(20)).execute(work);
    }

    @Test
    void concurrencyRemainingBranchAndStaleOwnershipAndFindLockedEmptyPreserveState() {
        when(handler.maximumConcurrentExecutions()).thenReturn(2);
        when(handler.discardPayloadOnCompletion()).thenReturn(true);
        DurableJob first = job(work, 1);
        DurableWork secondWork = new DurableWork(UUID.randomUUID(), work.type(), "second");
        DurableJob second = job(secondWork, 2);
        Map<BigInteger, DurableJob> jobs = Map.of(BigInteger.ONE, first, BigInteger.TWO, second);
        when(repository.claimNext(any(), anyCollection()))
                .thenReturn(Optional.of(first))
                .thenReturn(Optional.of(second));
        when(repository.findLocked(any())).thenAnswer(call -> Optional.ofNullable(jobs.get(call.getArgument(0))));

        var sync = new DurableWorkDispatcher(repository, List.of(handler), manager, true, null, Runnable::run, null);
        // Simulate first slot already active before releasing second
        @SuppressWarnings("unchecked")
        Map<String, Integer> running = (Map<String, Integer>) ReflectionTestUtils.getField(sync, "runningCounts");
        running.put(work.type(), 1);
        assertThat(sync.dispatchOne()).isTrue();
        // Second claim sees concurrency limit=2 (1+1==2), third claim finds no eligible types
        running.put(work.type(), 2);
        assertThat(sync.dispatchOne()).isFalse();
        running.clear();

        verify(handler).onTerminal(work, true);
        assertThat(first.getJobCn()).isEqualTo("{}");

        // Stale lease ownership or missing row on acknowledge leaves state untouched
        DurableJob lostOwnership = job(work, 3);
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.of(lostOwnership));
        doAnswer(call -> {
            ReflectionTestUtils.setField(lostOwnership, "jobNo", "stolen-token");
            return null;
        }).when(handler).execute(work);
        when(repository.findLocked(BigInteger.valueOf(3))).thenReturn(Optional.of(lostOwnership));
        assertThat(sync.dispatchOne()).isTrue();
        assertThat(lostOwnership.getPrcsSttsNm()).isEqualTo("RUNNING");

        DurableJob missingLocked = job(work, 4);
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.of(missingLocked));
        doNothing().when(handler).execute(work);
        when(repository.findLocked(BigInteger.valueOf(4))).thenReturn(Optional.empty());
        assertThat(sync.dispatchOne()).isTrue();
        assertThat(missingLocked.getPrcsSttsNm()).isEqualTo("RUNNING");
    }

    @Test
    void eighthAttemptFailureTransitionsToFailedAndExposesPrometheusCounterAndDiscardsPayload() {
        var prometheus = new io.micrometer.prometheusmetrics.PrometheusMeterRegistry(
                io.micrometer.prometheusmetrics.PrometheusConfig.DEFAULT);
        var beans = new org.springframework.beans.factory.support.StaticListableBeanFactory();
        beans.addBean("meterRegistry", prometheus);

        when(handler.discardPayloadOnCompletion()).thenReturn(true);
        DurableJob finalAttempt = job(work, 1);
        ReflectionTestUtils.setField(finalAttempt, "rtryNmtm", BigInteger.valueOf(7));
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.of(finalAttempt));
        when(repository.findLocked(BigInteger.ONE)).thenReturn(Optional.of(finalAttempt));
        doThrow(new IllegalStateException("permanent failure")).when(handler).execute(work);

        var metered = new DurableWorkDispatcher(repository, List.of(handler), manager, true,
                beans.getBeanProvider(io.micrometer.core.instrument.MeterRegistry.class), Runnable::run, scheduler);
        assertThat(metered.dispatchOne()).isTrue();

        assertThat(finalAttempt.getPrcsSttsNm()).isEqualTo("FAILED");
        assertThat(finalAttempt.getJobCn()).isEqualTo("{}");
        verify(handler).onTerminal(work, false);
        assertThat(prometheus.scrape())
                .contains("nuri_durable_work_failed_total{type=\"TEST\"} 1.0");

        // Renewed lease extends by +120s around current ServiceTime
        verify(scheduler).scheduleWithFixedDelay(any(Runnable.class), any(Instant.class), eq(Duration.ofSeconds(30)));
        renewal.get().run();
        ArgumentCaptor<LocalDateTime> expiryCaptor = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(repository).renewLease(eq(BigInteger.ONE), anyString(), expiryCaptor.capture());
        assertThat(expiryCaptor.getValue()).isAfter(LocalDateTime.now().plusSeconds(100));
    }

    @Test
    void expiredLeaseReclaimExhaustionIncrementsFailedMetricAndDiscardsPayloadAndRespectsRollback() {
        var prometheus = new io.micrometer.prometheusmetrics.PrometheusMeterRegistry(
                io.micrometer.prometheusmetrics.PrometheusConfig.DEFAULT);
        var beans = new org.springframework.beans.factory.support.StaticListableBeanFactory();
        beans.addBean("meterRegistry", prometheus);

        when(handler.discardPayloadOnCompletion()).thenReturn(true);
        DurableJob exhaustedOnReclaim = job(work, 1);
        ReflectionTestUtils.setField(exhaustedOnReclaim, "rtryNmtm", BigInteger.valueOf(8));
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.of(exhaustedOnReclaim));

        var metered = new DurableWorkDispatcher(repository, List.of(handler), manager, true,
                beans.getBeanProvider(io.micrometer.core.instrument.MeterRegistry.class), Runnable::run, scheduler);
        assertThat(metered.dispatchOne()).isTrue();

        verify(handler, never()).execute(any());
        assertThat(exhaustedOnReclaim.getPrcsSttsNm()).isEqualTo("FAILED");
        assertThat(exhaustedOnReclaim.getJobNo()).isNull();
        assertThat(exhaustedOnReclaim.getJobCn()).isEqualTo("{}");
        verify(handler).onTerminal(work, false);
        assertThat(prometheus.scrape())
                .contains("nuri_durable_work_failed_total{type=\"TEST\"} 1.0");

        // claim 트랜잭션 커밋이 롤백되면 카운터를 증가시키지 않는다.
        DurableJob rollbackJob = job(work, 2);
        ReflectionTestUtils.setField(rollbackJob, "rtryNmtm", BigInteger.valueOf(8));
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.of(rollbackJob));
        doThrow(new IllegalStateException("commit failed")).when(manager).commit(any());
        assertThatThrownBy(metered::dispatchOne).isInstanceOf(IllegalStateException.class);
        assertThat(prometheus.scrape())
                .contains("nuri_durable_work_failed_total{type=\"TEST\"} 1.0");
    }

    private DurableJob readyJob() {
        DurableJob job = job(work, 1);
        when(repository.claimNext(any(), anyCollection())).thenReturn(Optional.of(job));
        when(repository.findLocked(BigInteger.ONE)).thenReturn(Optional.of(job));
        return job;
    }

    private DurableJob job(DurableWork intent, long id) {
        DurableJob job = DurableJob.pending(intent, LocalDateTime.now());
        ReflectionTestUtils.setField(job, "jobSn", BigInteger.valueOf(id));
        return job;
    }

    private DurableWorkDispatcher dispatcher(Executor workers) {
        return new DurableWorkDispatcher(repository, List.of(handler), manager, true, null, workers, scheduler);
    }
}
