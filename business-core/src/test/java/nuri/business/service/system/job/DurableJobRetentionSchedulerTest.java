package nuri.business.service.system.job;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.IntStream;
import nuri.business.domain.system.job.DurableJob;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.foundation.core.job.DurableJobRetentionCleanupHook;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@ExtendWith(MockitoExtension.class)
@DisplayName("DurableJobRetentionScheduler 단위 테스트")
class DurableJobRetentionSchedulerTest {

    @Mock
    private DurableJobRepository durableJobRepository;

    @Mock
    private PlatformTransactionManager transactionManager;

    private DurableJobRetentionScheduler schedulerWithDays(int days) {
        return new DurableJobRetentionScheduler(durableJobRepository, transactionManager, days);
    }

    private void stubTransactions() {
        when(transactionManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
    }

    private static DurableJob succeededJob(long jobSn, String type, LocalDateTime completedAt) {
        DurableJob job = DurableJob.pending(new DurableWork(UUID.randomUUID(), type, "{}"), completedAt.minusMinutes(1));
        job.succeeded(completedAt);
        ReflectionTestUtils.setField(job, "jobSn", BigInteger.valueOf(jobSn));
        return job;
    }

    @Test
    @DisplayName("보존 일수 1 미만(0 또는 음수)은 전량 파기를 막기 위해 삭제를 건너뛴다")
    void belowMinimumDaysSkipsDeletion() {
        assertThat(schedulerWithDays(0).purgeSucceededJobs()).isZero();
        assertThat(schedulerWithDays(-5).purgeSucceededJobs()).isZero();
        verify(durableJobRepository, never()).countSucceededCompletedBefore(any());
        verify(durableJobRepository, never()).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());
        verify(durableJobRepository, never()).deleteSucceededByIdIn(any());
    }

    @Test
    @DisplayName("대상 행이 없으면 쓰기 트랜잭션을 열지 않고 즉시 0을 반환한다")
    void returnsZeroWithoutWriteTransactionWhenNoEligibleRowsExist() {
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(0L);

        assertThat(schedulerWithDays(30).purgeSucceededJobs()).isZero();

        verify(transactionManager, never()).getTransaction(any());
        verify(durableJobRepository, never()).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());
        verify(durableJobRepository, never()).deleteSucceededByIdIn(any());
    }

    @Test
    @DisplayName("보존 일수 이전 SUCCEEDED 작업 배치를 잠금 조회해 훅과 함께 삭제한다")
    void purgesSucceededJobsOlderThanConfiguredDays() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        DurableJob j1 = succeededJob(1L, "NOTIFICATION_DELIVERY", completedAt);
        DurableJob j2 = succeededJob(2L, "MAIL_DELIVERY", completedAt);
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(2L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(List.of(j1, j2));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.ONE, BigInteger.TWO))).thenReturn(2);

        LocalDateTime before = ServiceTime.now().minusDays(30).minusSeconds(5);
        int deleted = schedulerWithDays(30).purgeSucceededJobs();
        LocalDateTime after = ServiceTime.now().minusDays(30).plusSeconds(5);

        assertThat(deleted).isEqualTo(2);
        ArgumentCaptor<LocalDateTime> cutoff = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(durableJobRepository, times(1)).findFirstSucceededBatchCompletedBeforeForUpdate(
                cutoff.capture(), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE)));
        assertThat(cutoff.getValue()).isBetween(before, after);
        verify(durableJobRepository).deleteSucceededByIdIn(List.of(BigInteger.ONE, BigInteger.TWO));

        // 보존 일수 최솟값 경계(1일)에서도 정리가 정상 실행된다.
        assertThat(schedulerWithDays(1).purgeSucceededJobs()).isEqualTo(2);
        verify(durableJobRepository, times(2)).deleteSucceededByIdIn(List.of(BigInteger.ONE, BigInteger.TWO));
    }

    @Test
    @DisplayName("훅이 false 를 돌려준 행은 보존하고 키셋 커서로 다음 배치를 계속 진행해 고착을 막는다")
    void retainsHookRejectedRowsAndAdvancesKeysetCursorWithoutStarvation() {
        stubTransactions();
        LocalDateTime base = ServiceTime.now().minusDays(40);
        List<DurableJob> fullRetainedBatch = IntStream.rangeClosed(1, DurableJobRetentionScheduler.BATCH_SIZE)
                .mapToObj(i -> succeededJob(i, "FILE_DELETE", base.plusSeconds(i)))
                .toList();
        DurableJob cleanableInSecondBatch = succeededJob(999L, "FILE_DELETE", base.plusSeconds(500));

        DurableJobRetentionCleanupHook hook = mock(DurableJobRetentionCleanupHook.class);
        when(hook.supports("FILE_DELETE")).thenReturn(true);
        when(hook.cleanupBeforeRetentionDelete(any()))
                .thenAnswer(inv -> ((DurableWork) inv.getArgument(0)).key().equals(cleanableInSecondBatch.work().key()));

        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(101L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(fullRetainedBatch);
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class),
                eq(BigInteger.valueOf(DurableJobRetentionScheduler.BATCH_SIZE)),
                eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(List.of(cleanableInSecondBatch));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.valueOf(999L)))).thenReturn(1);

        var scheduler = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30, DistributedSchedulerLock.inJvmOnly(), List.of(hook));
        int deleted = scheduler.purgeSucceededJobs();

        assertThat(deleted).isEqualTo(1);
        verify(durableJobRepository, times(1)).deleteSucceededByIdIn(List.of(BigInteger.valueOf(999L)));
    }

    @Test
    @DisplayName("보존 행이 10,000건을 넘겨도 다음 실행에서 재개 커서로 이어 10,001번째 행을 정리하고 순환한다")
    void resumesAcrossRunsPastMoreThanTenThousandRetainedRowsAndWrapsAround() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        DurableJob cleanableTail = succeededJob(10_001L, "NOTIFICATION_DELIVERY", completedAt);

        AtomicBoolean cleanableDeleted = new AtomicBoolean(false);
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(10_000L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenAnswer(inv -> rangeJobs(1, 100, completedAt));
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeUpToForUpdate(
                any(LocalDateTime.class), any(BigInteger.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenAnswer(inv -> rangeJobs(1, 100, completedAt));
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), any(BigInteger.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenAnswer(inv -> {
                    long afterSn = inv.<BigInteger>getArgument(1).longValueExact();
                    if (afterSn < 10_000L) {
                        return rangeJobs((int) afterSn + 1, DurableJobRetentionScheduler.BATCH_SIZE, completedAt);
                    }
                    if (afterSn == 10_000L && !cleanableDeleted.get()) {
                        return List.of(cleanableTail);
                    }
                    return List.of();
                });
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeUpToForUpdate(
                any(LocalDateTime.class), any(BigInteger.class), any(BigInteger.class),
                eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenAnswer(inv -> syntheticRangeUpTo(
                        inv.<BigInteger>getArgument(1).longValueExact(),
                        inv.<BigInteger>getArgument(2).longValueExact(),
                        10_000, -1L, true, completedAt));

        DurableJobRetentionCleanupHook retainFirstTenThousand = mock(DurableJobRetentionCleanupHook.class);
        when(retainFirstTenThousand.supports("FILE_DELETE")).thenReturn(true);
        when(retainFirstTenThousand.cleanupBeforeRetentionDelete(any())).thenReturn(false);

        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.valueOf(10_001L)))).thenAnswer(inv -> {
            cleanableDeleted.set(true);
            return 1;
        });

        var scheduler = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(retainFirstTenThousand));

        // 1회차: 1..10,000 모두 보존되고 상한에 도달하여 커서를 10,000으로 저장한다.
        assertThat(scheduler.purgeSucceededJobs()).isZero();
        verify(durableJobRepository, never()).deleteSucceededByIdIn(any());

        // 2회차: 10,000 이후부터 재개해 10,001번째 행을 정리하고 남은 예산으로 SQL 상한(1..9,900)까지 순환한다.
        assertThat(scheduler.purgeSucceededJobs()).isEqualTo(1);
        verify(durableJobRepository, times(1)).deleteSucceededByIdIn(List.of(BigInteger.valueOf(10_001L)));

        // 3회차: 9,900 이후(9,901..10,000)를 이어 가고 선두 SQL 상한(<= 9,900)까지 전체 링을 마친다.
        assertThat(scheduler.purgeSucceededJobs()).isZero();
        verify(durableJobRepository, times(1)).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());
        verify(durableJobRepository, times(2)).findFirstSucceededBatchCompletedBeforeUpToForUpdate(any(), any(), any());
    }

    @Test
    @DisplayName("신규 인스턴스(콜드 스타트)에서도 일자별 창 회전으로 10,000건 뒤 행을 첫 실행에 도달한다")
    void rotatesColdStartWindowAcrossDaysWhenBacklogExceedsSingleRunCap() {
        stubTransactions();
        LocalDateTime evenDay = java.time.LocalDate.ofEpochDay(20_000L).atTime(5, 0); // epochDay % 2 == 0
        LocalDateTime oddDay = evenDay.plusDays(1); // epochDay % 2 == 1
        LocalDateTime completedAt = evenDay.minusDays(40);

        DurableJob rowInWindowZero = succeededJob(1L, "NOTIFICATION_DELIVERY", completedAt);
        DurableJob rowInWindowOne = succeededJob(10_001L, "NOTIFICATION_DELIVERY", completedAt);

        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(15_000L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(List.of(rowInWindowZero));
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeUpToForUpdate(
                any(LocalDateTime.class), eq(BigInteger.valueOf(10_000L)),
                eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(List.of(rowInWindowZero));
        when(durableJobRepository.findSucceededJobSnsCompletedBefore(
                any(LocalDateTime.class), eq(PageRequest.of(9_999, 1))))
                .thenReturn(List.of(BigInteger.valueOf(10_000L)));
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(BigInteger.valueOf(10_000L)),
                eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(List.of(rowInWindowOne));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.ONE))).thenReturn(1);
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.valueOf(10_001L)))).thenReturn(1);

        var evenDayColdScheduler = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(), () -> evenDay);
        assertThat(evenDayColdScheduler.purgeSucceededJobs()).isEqualTo(1);
        verify(durableJobRepository, times(1)).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());

        var oddDayColdScheduler = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(), () -> oddDay);
        assertThat(oddDayColdScheduler.purgeSucceededJobs()).isEqualTo(2);
        var coldOrder = org.mockito.Mockito.inOrder(durableJobRepository);
        coldOrder.verify(durableJobRepository).findNextSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(BigInteger.valueOf(10_000L)),
                eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE)));
        coldOrder.verify(durableJobRepository).findFirstSucceededBatchCompletedBeforeUpToForUpdate(
                any(), eq(BigInteger.valueOf(10_000L)), any());

        // 앵커 조회가 비어도 안전하게 선두 배치를 조회해 정리를 이어 간다.
        when(durableJobRepository.findSucceededJobSnsCompletedBefore(
                any(LocalDateTime.class), eq(PageRequest.of(9_999, 1))))
                .thenReturn(List.of());
        var fallbackColdScheduler = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(), () -> oddDay);
        assertThat(fallbackColdScheduler.purgeSucceededJobs()).isEqualTo(1);
        verify(durableJobRepository, times(2)).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());
    }

    @Test
    @DisplayName("재개 커서 뒤 행이 비어 있으면 같은 실행 안에서 선두로 되감아 정리를 마친다")
    void wrapsStaleResumeCursorImmediatelyWhenTailIsEmpty() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        DurableJob earlyCleanable = succeededJob(5L, "NOTIFICATION_DELIVERY", completedAt);

        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(100L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenAnswer(inv -> rangeJobs(1, 100, completedAt));
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeUpToForUpdate(
                any(LocalDateTime.class), eq(BigInteger.valueOf(10_000L)),
                eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(List.of(earlyCleanable));
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), any(BigInteger.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenAnswer(inv -> {
                    long afterSn = inv.<BigInteger>getArgument(1).longValueExact();
                    return afterSn < 10_000L
                            ? rangeJobs((int) afterSn + 1, DurableJobRetentionScheduler.BATCH_SIZE, completedAt)
                            : List.of();
                });
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.valueOf(5L)))).thenReturn(1);

        DurableJobRetentionCleanupHook keepAllFileDelete = mock(DurableJobRetentionCleanupHook.class);
        when(keepAllFileDelete.supports("FILE_DELETE")).thenReturn(true);
        when(keepAllFileDelete.cleanupBeforeRetentionDelete(any())).thenReturn(false);

        var scheduler = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(keepAllFileDelete));

        assertThat(scheduler.purgeSucceededJobs()).isZero();
        // Run 2 hits empty tail past 10_000, wraps to start in the same run, and deletes jobSn 5.
        assertThat(scheduler.purgeSucceededJobs()).isEqualTo(1);
        verify(durableJobRepository, times(1)).deleteSucceededByIdIn(List.of(BigInteger.valueOf(5L)));
    }

    @Test
    @DisplayName("FILE_DELETE 영수증 정리 훅이 없으면 fail-closed 로 해당 행을 보존한다")
    void failsClosedForFileDeleteWhenNoCleanupHookRegistered() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        DurableJob fileDeleteJob = succeededJob(1L, "FILE_DELETE", completedAt);
        DurableJob notificationJob = succeededJob(2L, "NOTIFICATION_DELIVERY", completedAt);

        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(2L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(List.of(fileDeleteJob, notificationJob));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.TWO))).thenReturn(1);

        Logger logger = (Logger) LoggerFactory.getLogger(DurableJobRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            int deleted = schedulerWithDays(30).purgeSucceededJobs();

            assertThat(deleted).isEqualTo(1);
            verify(durableJobRepository).deleteSucceededByIdIn(List.of(BigInteger.TWO));
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("FILE_DELETE") && msg.contains("보존"));

            // FILE_DELETE 만 있으면 delete 쿼리를 전혀 호출하지 않는다.
            when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                    any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                    .thenReturn(List.of(fileDeleteJob));
            assertThat(schedulerWithDays(30).purgeSucceededJobs()).isZero();
            verify(durableJobRepository, times(1)).deleteSucceededByIdIn(any());
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("한 번 실행에서 MAX_BATCHES_PER_RUN 을 넘겨 장시간 잠금으로 번지지 않게 상한에서 멈춘다")
    void stopsAtMaxBatchesPerRun() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        List<DurableJob> fullBatch = rangeJobs(1, DurableJobRetentionScheduler.BATCH_SIZE, completedAt);
        List<BigInteger> fullIds = fullBatch.stream().map(DurableJob::getJobSn).toList();
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(20_000L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(fullBatch);
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(BigInteger.valueOf(DurableJobRetentionScheduler.BATCH_SIZE)),
                eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(fullBatch);
        when(durableJobRepository.deleteSucceededByIdIn(fullIds))
                .thenReturn(DurableJobRetentionScheduler.BATCH_SIZE);
        DurableJobRetentionCleanupHook allowFileDelete = mock(DurableJobRetentionCleanupHook.class);
        when(allowFileDelete.supports("FILE_DELETE")).thenReturn(true);
        when(allowFileDelete.cleanupBeforeRetentionDelete(any())).thenReturn(true);

        int deleted = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(allowFileDelete),
                () -> java.time.LocalDate.ofEpochDay(20_000L).atTime(5, 0)).purgeSucceededJobs();

        assertThat(deleted)
                .isEqualTo(DurableJobRetentionScheduler.BATCH_SIZE * DurableJobRetentionScheduler.MAX_BATCHES_PER_RUN);
        verify(durableJobRepository, times(1)).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());
        verify(durableJobRepository, times(DurableJobRetentionScheduler.MAX_BATCHES_PER_RUN - 1))
                .findNextSucceededBatchCompletedBeforeForUpdate(any(), any(), any());
    }

    @Test
    @DisplayName("다른 노드가 분산 잠금을 보유 중이면 정리를 건너뛰고 0 을 반환한다")
    void skipsWhenDistributedLockBusy() {
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        when(lock.callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                ArgumentMatchers.<Supplier<Integer>>any())).thenReturn(0);

        var scheduler = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30, lock);
        assertThat(scheduler.purgeSucceededJobs()).isZero();

        verify(durableJobRepository, never()).countSucceededCompletedBefore(any());
        verify(durableJobRepository, never()).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());
        verify(durableJobRepository, never()).deleteSucceededByIdIn(any());
    }

    @Test
    @DisplayName("보존 일수 미만에서는 분산 잠금도 시도하지 않고 즉시 0 을 반환한다")
    void belowMinimumDaysSkipsLockAcquisition() {
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);

        var scheduler = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 0, lock);
        assertThat(scheduler.purgeSucceededJobs()).isZero();

        verify(lock, never()).callExclusive(any(),
                ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                ArgumentMatchers.<Supplier<Integer>>any());
    }

    @Test
    @DisplayName("배치 루프나 마지막 훅 수행 중 잠금·배리어 상실 시 삭제 없이 롤백하고 정리를 중단한다")
    void stopsAndRollsBackWhenLockLeaseLostInBarrierOrFinalHook() {
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        List<DurableJob> fullBatch = rangeJobs(1, DurableJobRetentionScheduler.BATCH_SIZE, completedAt);
        List<BigInteger> fullIds = fullBatch.stream().map(DurableJob::getJobSn).toList();

        Logger logger = (Logger) LoggerFactory.getLogger(DurableJobRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            // 1) Lease already lost when entering doPurgeSucceededJobs
            DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
            DistributedSchedulerLock.LockLease unheldAtStart = mock(DistributedSchedulerLock.LockLease.class);
            when(unheldAtStart.isHeld()).thenReturn(false);
            doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(unheldAtStart))
                    .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                            ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                            ArgumentMatchers.<Supplier<Integer>>any());

            assertThat(new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30, lock).purgeSucceededJobs())
                    .isZero();
            verify(durableJobRepository, never()).countSucceededCompletedBefore(any());

            // 2) Barrier loss after first batch
            stubTransactions();
            DurableJobRetentionCleanupHook allowFileDelete = mock(DurableJobRetentionCleanupHook.class);
            when(allowFileDelete.supports("FILE_DELETE")).thenReturn(true);
            when(allowFileDelete.cleanupBeforeRetentionDelete(any())).thenReturn(true);
            when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(200L);
            when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                    any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                    .thenReturn(fullBatch);
            when(durableJobRepository.deleteSucceededByIdIn(fullIds))
                    .thenReturn(DurableJobRetentionScheduler.BATCH_SIZE);

            DistributedSchedulerLock.LockLease barrierLossLease = mock(DistributedSchedulerLock.LockLease.class);
            when(barrierLossLease.isHeld()).thenReturn(true);
            when(barrierLossLease.acquireTransactionBarrier(any())).thenReturn(true, false);
            doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(barrierLossLease))
                    .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                            ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                            ArgumentMatchers.<Supplier<Integer>>any());

            int deleted = new DurableJobRetentionScheduler(
                    durableJobRepository, transactionManager, 30, lock, List.of(allowFileDelete))
                    .purgeSucceededJobs();

            assertThat(deleted).isEqualTo(DurableJobRetentionScheduler.BATCH_SIZE);
            verify(durableJobRepository, times(1)).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());
            verify(barrierLossLease, times(2)).acquireTransactionBarrier(any());
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("남은 완료 작업 정리를 중단"));

            // 3) Lease lost inside the final (and only) hook -> must roll back and never call deleteSucceededByIdIn
            appender.list.clear();
            DurableJob singleFileJob = succeededJob(777L, "FILE_DELETE", completedAt);
            SimpleTransactionStatus status = new SimpleTransactionStatus();
            when(transactionManager.getTransaction(any())).thenReturn(status);
            when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(1L);
            when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                    any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                    .thenReturn(List.of(singleFileJob));

            AtomicBoolean leaseHeld = new AtomicBoolean(true);
            DistributedSchedulerLock.LockLease lostInsideFinalHook = mock(DistributedSchedulerLock.LockLease.class);
            when(lostInsideFinalHook.acquireTransactionBarrier(any())).thenReturn(true);
            when(lostInsideFinalHook.isHeld()).thenAnswer(inv -> leaseHeld.get());
            doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(lostInsideFinalHook))
                    .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                            ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                            ArgumentMatchers.<Supplier<Integer>>any());
            DurableJobRetentionCleanupHook hookLosingLease = mock(DurableJobRetentionCleanupHook.class);
            when(hookLosingLease.supports("FILE_DELETE")).thenReturn(true);
            when(hookLosingLease.cleanupBeforeRetentionDelete(any())).thenAnswer(inv -> {
                leaseHeld.set(false);
                return true;
            });

            int afterFinalHookLoss = new DurableJobRetentionScheduler(
                    durableJobRepository, transactionManager, 30, lock, List.of(hookLosingLease))
                    .purgeSucceededJobs();

            assertThat(afterFinalHookLoss).isZero();
            assertThat(status.isRollbackOnly()).isTrue();
            verify(hookLosingLease, times(1)).cleanupBeforeRetentionDelete(any());
            verify(durableJobRepository, times(1)).deleteSucceededByIdIn(any());

            // 4) Lease lost before running hook inside transaction -> hook must not even run
            SimpleTransactionStatus preHookStatus = new SimpleTransactionStatus();
            when(transactionManager.getTransaction(any())).thenReturn(preHookStatus);
            DistributedSchedulerLock.LockLease lostBeforeHook = mock(DistributedSchedulerLock.LockLease.class);
            when(lostBeforeHook.acquireTransactionBarrier(any())).thenReturn(true);
            when(lostBeforeHook.isHeld()).thenReturn(true, false);
            doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(lostBeforeHook))
                    .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                            ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                            ArgumentMatchers.<Supplier<Integer>>any());

            assertThat(new DurableJobRetentionScheduler(
                    durableJobRepository, transactionManager, 30, lock, List.of(hookLosingLease)).purgeSucceededJobs())
                    .isZero();
            assertThat(preHookStatus.isRollbackOnly()).isTrue();
            verify(hookLosingLease, times(1)).cleanupBeforeRetentionDelete(any());
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("두 노드가 날짜 회전과 부분 끝을 번갈아 타도 10,000건 뒤 정리 가능 행이 영구 누락되지 않는다")
    void twoAlternatingNodesNeverStarveRowBeyondTenThousandAcrossRuns() {
        stubTransactions();
        int totalRows = 40_001;
        long targetSn = 10_001L;
        LocalDateTime startDay = java.time.LocalDate.ofEpochDay(20_002L).atTime(5, 0); // epochDay % 5 == 2
        LocalDateTime completedAt = startDay.minusDays(40);
        AtomicReference<LocalDateTime> currentDay = new AtomicReference<>(startDay);
        AtomicBoolean targetDeleted = new AtomicBoolean(false);

        when(durableJobRepository.countSucceededCompletedBefore(any()))
                .thenAnswer(inv -> targetDeleted.get() ? (long) totalRows - 1L : (long) totalRows);
        when(durableJobRepository.findSucceededJobSnsCompletedBefore(any(), any()))
                .thenAnswer(inv -> {
                    PageRequest page = inv.getArgument(1);
                    long nth = page.getOffset() + 1L;
                    if (nth < 1L || nth > totalRows) {
                        return List.of();
                    }
                    return List.of(BigInteger.valueOf(nth));
                });
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeUpToForUpdate(any(), any(), any()))
                .thenAnswer(inv -> syntheticRangeUpTo(0L, inv.<BigInteger>getArgument(1).longValueExact(),
                        totalRows, targetSn, targetDeleted.get(), completedAt));
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(any(), any(), any()))
                .thenAnswer(inv -> syntheticRange(
                        inv.<BigInteger>getArgument(1).longValueExact(),
                        totalRows,
                        targetSn,
                        targetDeleted.get(),
                        completedAt));
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeUpToForUpdate(any(), any(), any(), any()))
                .thenAnswer(inv -> syntheticRangeUpTo(
                        inv.<BigInteger>getArgument(1).longValueExact(),
                        inv.<BigInteger>getArgument(2).longValueExact(),
                        totalRows,
                        targetSn,
                        targetDeleted.get(),
                        completedAt));
        when(durableJobRepository.deleteSucceededByIdIn(any())).thenAnswer(inv -> {
            List<BigInteger> ids = inv.getArgument(0);
            if (ids.contains(BigInteger.valueOf(targetSn))) {
                targetDeleted.set(true);
            }
            return ids.size();
        });

        DurableJobRetentionCleanupHook hook = mock(DurableJobRetentionCleanupHook.class);
        when(hook.supports("FILE_DELETE")).thenReturn(true);
        when(hook.cleanupBeforeRetentionDelete(any())).thenReturn(false);

        var nodeA = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(hook), currentDay::get);
        var nodeB = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(hook), currentDay::get);

        int cumulativeDeleted = 0;
        for (int run = 0; run < 10 && !targetDeleted.get(); run++) {
            var activeNode = (run % 2 == 0) ? nodeA : nodeB;
            cumulativeDeleted += activeNode.purgeSucceededJobs();
            currentDay.set(currentDay.get().plusDays(1));
        }

        assertThat(targetDeleted.get()).isTrue();
        assertThat(cumulativeDeleted).isEqualTo(1);
    }

    @Test
    @DisplayName("마지막 배치에서 꼬리 끝에 닿으면 0 센티널을 남겨 다음 실행이 첫 배치부터 시작하고 시작 커서에서 멈춘다")
    void finalBatchTailWrapUsesZeroSentinelAndBoundedWrapAround() {
        stubTransactions();
        java.util.concurrent.atomic.AtomicInteger maxVisibleSn = new java.util.concurrent.atomic.AtomicInteger(19_950);
        LocalDateTime oddDay = java.time.LocalDate.ofEpochDay(20_001L).atTime(5, 0); // epochDay % 2 == 1
        LocalDateTime completedAt = oddDay.minusDays(40);
        AtomicReference<Long> minVisibleSn = new AtomicReference<>(1L);

        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(19_950L);
        when(durableJobRepository.findSucceededJobSnsCompletedBefore(any(), eq(PageRequest.of(9_999, 1))))
                .thenReturn(List.of(BigInteger.valueOf(10_000L)));
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(any(), any()))
                .thenAnswer(inv -> syntheticRange(minVisibleSn.get() - 1L, maxVisibleSn.get(), -1L, true, completedAt));
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeUpToForUpdate(any(), any(), any()))
                .thenAnswer(inv -> syntheticRangeUpTo(minVisibleSn.get() - 1L,
                        inv.<BigInteger>getArgument(1).longValueExact(),
                        maxVisibleSn.get(), -1L, true, completedAt));
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(any(), any(), any()))
                .thenAnswer(inv -> syntheticRange(
                        Math.max(minVisibleSn.get() - 1L, inv.<BigInteger>getArgument(1).longValueExact()),
                        maxVisibleSn.get(), -1L, true, completedAt));
        when(durableJobRepository.findNextSucceededBatchCompletedBeforeUpToForUpdate(any(), any(), any(), any()))
                .thenAnswer(inv -> syntheticRangeUpTo(
                        Math.max(minVisibleSn.get() - 1L, inv.<BigInteger>getArgument(1).longValueExact()),
                        inv.<BigInteger>getArgument(2).longValueExact(),
                        maxVisibleSn.get(), -1L, true, completedAt));

        DurableJobRetentionCleanupHook retainAll = mock(DurableJobRetentionCleanupHook.class);
        when(retainAll.supports("FILE_DELETE")).thenReturn(true);
        when(retainAll.cleanupBeforeRetentionDelete(any())).thenReturn(false);

        var scheduler = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(retainAll), () -> oddDay);

        // Run 1 starts at 10,000 and hits tail on batch 99 (19,901..19,950) -> stores BigInteger.ZERO sentinel.
        assertThat(scheduler.purgeSucceededJobs()).isZero();
        verify(durableJobRepository, times(1)).findSucceededJobSnsCompletedBefore(any(), any());

        // Run 2 starts directly from ring head (BigInteger.ZERO) WITHOUT cold-start anchor query -> scans 1..10,000.
        assertThat(scheduler.purgeSucceededJobs()).isZero();
        verify(durableJobRepository, times(1)).findSucceededJobSnsCompletedBefore(any(), any());
        verify(durableJobRepository, times(1)).findFirstSucceededBatchCompletedBeforeForUpdate(any(), any());

        // Run 3 resumes at 10,000 -> hits tail 10,500 (5 batches) -> wraps using SQL UpTo bound (51 batches) and stops at 10,000!
        minVisibleSn.set(5_000L);
        maxVisibleSn.set(10_500);
        assertThat(scheduler.purgeSucceededJobs()).isZero();
        verify(durableJobRepository).findFirstSucceededBatchCompletedBeforeUpToForUpdate(
                any(), eq(BigInteger.valueOf(10_000L)), any());
        verify(durableJobRepository, org.mockito.Mockito.atLeastOnce())
                .findNextSucceededBatchCompletedBeforeUpToForUpdate(any(), any(), eq(BigInteger.valueOf(10_000L)), any());
        // Run 4 sees completedCycle -> resumeAfterJobSn is null -> re-enters cold start cleanly.
        assertThat(scheduler.purgeSucceededJobs()).isZero();
        verify(durableJobRepository, times(2)).findSucceededJobSnsCompletedBefore(any(), eq(PageRequest.of(9_999, 1)));
    }

    @Test
    @DisplayName("외부 훅이 없는 배치는 행마다 잠금을 재조회하지 않고 삭제 직전 한 번만 잠금 유지를 검증한다")
    void nonHookBatchChecksLockLeaseOnceBeforeDeleteInsteadOfPerRow() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        List<DurableJob> notificationBatch = IntStream.rangeClosed(1, DurableJobRetentionScheduler.BATCH_SIZE)
                .mapToObj(sn -> succeededJob(sn, "NOTIFICATION_DELIVERY", completedAt))
                .toList();
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn((long) notificationBatch.size());
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                any(LocalDateTime.class), eq(Limit.of(DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(notificationBatch);
        when(durableJobRepository.deleteSucceededByIdIn(any())).thenReturn(notificationBatch.size());

        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
        when(lease.isHeld()).thenReturn(true);
        when(lease.acquireTransactionBarrier(any())).thenReturn(true);
        doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(lease))
                .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                        ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                        ArgumentMatchers.<Supplier<Integer>>any());

        assertThat(new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30, lock)
                .purgeSucceededJobs()).isEqualTo(DurableJobRetentionScheduler.BATCH_SIZE);
        // Once on doPurgeSucceededJobs entry + once immediately before deleteSucceededByIdIn (NOT 200 times).
        verify(lease, times(2)).isHeld();

        // Lease lost right before non-hook bulk delete -> rollback with 0 deletes.
        SimpleTransactionStatus status = new SimpleTransactionStatus();
        when(transactionManager.getTransaction(any())).thenReturn(status);
        DistributedSchedulerLock.LockLease lostBeforeDelete = mock(DistributedSchedulerLock.LockLease.class);
        when(lostBeforeDelete.acquireTransactionBarrier(any())).thenReturn(true);
        when(lostBeforeDelete.isHeld()).thenReturn(true, false);
        doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(lostBeforeDelete))
                .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                        ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                        ArgumentMatchers.<Supplier<Integer>>any());

        assertThat(new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30, lock)
                .purgeSucceededJobs()).isZero();
        assertThat(status.isRollbackOnly()).isTrue();
        verify(durableJobRepository, times(1)).deleteSucceededByIdIn(any());
    }

    @Test
    @DisplayName("잘못된 키·유형·payload 길이 행은 훅 유무와 무관하게 개별 보존하고 같은 배치의 나머지 정상 행은 계속 정리한다")
    void malformedJobKeyIsRetainedWithoutBlockingOtherRowsInBatch() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        DurableJob badKeyFileJob = succeededJob(1L, "FILE_DELETE", completedAt);
        ReflectionTestUtils.setField(badKeyFileJob, "jobMngNo", "not-a-valid-uuid");
        DurableJob shortKeyFileJob = succeededJob(2L, "FILE_DELETE", completedAt);
        ReflectionTestUtils.setField(shortKeyFileJob, "jobMngNo", "1-1-1-1-1");
        DurableJob shortKeyNotificationJob = succeededJob(3L, "NOTIFICATION_DELIVERY", completedAt);
        ReflectionTestUtils.setField(shortKeyNotificationJob, "jobMngNo", "1-1-1-1-1");
        DurableJob badTypeJob = succeededJob(4L, "NOTIFICATION_DELIVERY", completedAt);
        ReflectionTestUtils.setField(badTypeJob, "jobSeNm", "lowercase_type");
        DurableJob badPayloadLengthJob = succeededJob(7L, "FILE_DELETE", completedAt);
        ReflectionTestUtils.setField(badPayloadLengthJob, "jobCn", "x".repeat(4001));
        DurableJob validFileJob = succeededJob(5L, "FILE_DELETE", completedAt);
        DurableJob validNotificationJob = succeededJob(6L, "NOTIFICATION_DELIVERY", completedAt);

        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(7L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(any(), any()))
                .thenReturn(List.of(badKeyFileJob, shortKeyFileJob, shortKeyNotificationJob,
                        badTypeJob, badPayloadLengthJob, validFileJob, validNotificationJob));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.valueOf(5L), BigInteger.valueOf(6L))))
                .thenReturn(2);

        DurableJobRetentionCleanupHook hook = mock(DurableJobRetentionCleanupHook.class);
        when(hook.supports("FILE_DELETE")).thenReturn(true);
        when(hook.cleanupBeforeRetentionDelete(any())).thenReturn(true);

        int deleted = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30, DistributedSchedulerLock.inJvmOnly(), List.of(hook))
                .purgeSucceededJobs();

        assertThat(deleted).isEqualTo(2);
        verify(hook, times(1)).cleanupBeforeRetentionDelete(validFileJob.work());
        verify(durableJobRepository).deleteSucceededByIdIn(List.of(BigInteger.valueOf(5L), BigInteger.valueOf(6L)));
    }

    @Test
    @DisplayName("배치 트랜잭션은 REQUIRES_NEW 를 사용하고 활성 외부 트랜잭션 안에서의 호출은 즉시 거부한다")
    void enforcesRequiresNewPropagationAndRejectsActiveOuterTransaction() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(1L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(any(), any()))
                .thenReturn(List.of(succeededJob(1L, "NOTIFICATION_DELIVERY", completedAt)));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.ONE))).thenReturn(1);

        var scheduler = schedulerWithDays(30);
        assertThat(scheduler.purgeSucceededJobs()).isEqualTo(1);
        ArgumentCaptor<TransactionDefinition> defCaptor = ArgumentCaptor.forClass(TransactionDefinition.class);
        verify(transactionManager, times(1)).getTransaction(defCaptor.capture());
        assertThat(defCaptor.getValue().getPropagationBehavior()).isEqualTo(TransactionDefinition.PROPAGATION_REQUIRES_NEW);

        boolean previous = TransactionSynchronizationManager.isActualTransactionActive();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            assertThatThrownBy(scheduler::purgeSucceededJobs)
                    .isInstanceOf(IllegalStateException.class);
        } finally {
            TransactionSynchronizationManager.setActualTransactionActive(previous);
        }
    }

    @Test
    @DisplayName("동일 유형에 복수 훅이 있을 때 첫 훅 안에서 임대를 잃으면 두 번째 훅을 실행하지 않고 즉시 롤백한다")
    void multipleHooksStopBeforeSecondHookWhenFirstHookLosesLease() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        DurableJob job = succeededJob(1L, "FILE_DELETE", completedAt);

        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(1L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(any(), any()))
                .thenReturn(List.of(job));

        AtomicBoolean held = new AtomicBoolean(true);
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
        when(lease.isHeld()).thenAnswer(inv -> held.get());
        when(lease.acquireTransactionBarrier(any())).thenReturn(true);
        doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(lease))
                .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                        ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                        ArgumentMatchers.<Supplier<Integer>>any());

        DurableJobRetentionCleanupHook firstHook = mock(DurableJobRetentionCleanupHook.class);
        DurableJobRetentionCleanupHook secondHook = mock(DurableJobRetentionCleanupHook.class);
        when(firstHook.supports("FILE_DELETE")).thenReturn(true);
        when(secondHook.supports("FILE_DELETE")).thenReturn(true);
        when(firstHook.cleanupBeforeRetentionDelete(any())).thenAnswer(inv -> {
            held.set(false);
            return true;
        });

        assertThat(new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30, lock, List.of(firstHook, secondHook))
                .purgeSucceededJobs()).isZero();
        verify(firstHook, times(1)).cleanupBeforeRetentionDelete(any());
        verify(secondHook, never()).cleanupBeforeRetentionDelete(any());
        verify(durableJobRepository, never()).deleteSucceededByIdIn(any());
        verify(firstHook, never()).purgeExpiredOrphans(any());
        verify(secondHook, never()).purgeExpiredOrphans(any());
    }

    @Test
    @DisplayName("보존 정리 훅이 특정 행에서 런타임 예외를 던져도 해당 행만 개별 보존하고 같은 배치의 다른 행은 처리한다")
    void isolatesHookRuntimeExceptionsPerRow() {
        stubTransactions();
        LocalDateTime completedAt = ServiceTime.now().minusDays(40);
        DurableJob badRow = succeededJob(1L, "FILE_DELETE", completedAt);
        DurableJob goodRow = succeededJob(2L, "FILE_DELETE", completedAt);
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(2L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(any(), any()))
                .thenReturn(List.of(badRow, goodRow));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.TWO))).thenReturn(1);

        DurableJobRetentionCleanupHook faultyHook = new DurableJobRetentionCleanupHook() {
            private final UUID badKey = badRow.work().key();

            @Override
            public boolean supports(String jobType) {
                return DurableJobRetentionCleanupHook.FILE_DELETE_TYPE.equals(jobType);
            }

            @Override
            public boolean cleanupBeforeRetentionDelete(DurableWork work) {
                if (badKey.equals(work.key())) {
                    throw new nuri.foundation.core.exception.BusinessException(
                            nuri.foundation.core.exception.CommonErrorCode.INTERNAL_SERVER_ERROR);
                }
                return true;
            }
        };

        int deleted = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30, DistributedSchedulerLock.inJvmOnly(), List.of(faultyHook))
                .purgeSucceededJobs();

        assertThat(deleted).isEqualTo(1);
        verify(durableJobRepository).deleteSucceededByIdIn(List.of(BigInteger.TWO));

        // supports(jobType) throwing on Row 1 also isolates Row 1 while deleting Row 2
        DurableJob badTypeRow = succeededJob(3L, "BROKEN_TYPE", completedAt);
        DurableJob goodNotifRow = succeededJob(4L, "NOTIFICATION_DELIVERY", completedAt);
        when(durableJobRepository.countSucceededCompletedBefore(any())).thenReturn(2L);
        when(durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(any(), any()))
                .thenReturn(List.of(badTypeRow, goodNotifRow));
        when(durableJobRepository.deleteSucceededByIdIn(List.of(BigInteger.valueOf(4L)))).thenReturn(1);
        DurableJobRetentionCleanupHook badSupportsHook = new DurableJobRetentionCleanupHook() {
            @Override
            public boolean supports(String jobType) {
                if ("BROKEN_TYPE".equals(jobType)) {
                    throw new IllegalStateException("supports() failure");
                }
                return false;
            }

            @Override
            public boolean cleanupBeforeRetentionDelete(DurableWork work) {
                return false;
            }
        };
        assertThat(new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30, DistributedSchedulerLock.inJvmOnly(),
                List.of(badSupportsHook)).purgeSucceededJobs()).isEqualTo(1);
        verify(durableJobRepository).deleteSucceededByIdIn(List.of(BigInteger.valueOf(4L)));
    }

    @Test
    @DisplayName("완료 작업이 0건이어도 고아 정리를 실행하고, 훅 예외·임대 상실 시 나머지 훅과 안전하게 격리한다")
    void runsOrphanCleanupOnEmptyEligibleAndIsolatesFailures() {
        LocalDateTime now = LocalDateTime.of(2026, 11, 21, 5, 0);
        LocalDateTime expectedCutoff = now.minusDays(30);
        when(durableJobRepository.countSucceededCompletedBefore(expectedCutoff)).thenReturn(0L);

        DurableJobRetentionCleanupHook failingOrphanHook = mock(DurableJobRetentionCleanupHook.class);
        when(failingOrphanHook.purgeExpiredOrphans(eq(expectedCutoff), any()))
                .thenThrow(new IllegalStateException("io"));
        DurableJobRetentionCleanupHook succeedingOrphanHook = mock(DurableJobRetentionCleanupHook.class);
        when(succeedingOrphanHook.purgeExpiredOrphans(eq(expectedCutoff), any())).thenReturn(2);

        var scheduler = new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30,
                DistributedSchedulerLock.inJvmOnly(), List.of(failingOrphanHook, succeedingOrphanHook), () -> now);
        assertThat(scheduler.purgeSucceededJobs()).isZero();
        verify(failingOrphanHook).purgeExpiredOrphans(eq(expectedCutoff), any());
        verify(succeedingOrphanHook).purgeExpiredOrphans(eq(expectedCutoff), any());

        // Lease lost after first orphan hook stops before second hook.
        AtomicBoolean held = new AtomicBoolean(true);
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
        when(lease.isHeld()).thenAnswer(inv -> held.get());
        doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(lease))
                .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                        ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                        ArgumentMatchers.<Supplier<Integer>>any());
        DurableJobRetentionCleanupHook firstOrphan = mock(DurableJobRetentionCleanupHook.class);
        DurableJobRetentionCleanupHook secondOrphan = mock(DurableJobRetentionCleanupHook.class);
        when(firstOrphan.purgeExpiredOrphans(eq(expectedCutoff), any())).thenAnswer(inv -> {
            java.util.function.BooleanSupplier shouldContinue = inv.getArgument(1);
            assertThat(shouldContinue.getAsBoolean()).isTrue();
            held.set(false);
            assertThat(shouldContinue.getAsBoolean()).isFalse();
            return 1;
        });

        assertThat(new DurableJobRetentionScheduler(
                durableJobRepository, transactionManager, 30, lock, List.of(firstOrphan, secondOrphan), () -> now)
                .purgeSucceededJobs()).isZero();
        verify(firstOrphan).purgeExpiredOrphans(eq(expectedCutoff), any());
        verify(secondOrphan, never()).purgeExpiredOrphans(any(), any());
    }

    private static List<DurableJob> rangeJobs(int startSn, int count, LocalDateTime completedAt) {
        return IntStream.range(startSn, startSn + count)
                .mapToObj(sn -> succeededJob(sn, "FILE_DELETE", completedAt))
                .toList();
    }

    private static List<DurableJob> syntheticRange(
            long afterSn, int totalRows, long targetSn, boolean targetDeleted, LocalDateTime completedAt) {
        return syntheticRangeUpTo(afterSn, totalRows, totalRows, targetSn, targetDeleted, completedAt);
    }

    private static List<DurableJob> syntheticRangeUpTo(
            long afterSn, long maxSn, int totalRows, long targetSn, boolean targetDeleted, LocalDateTime completedAt) {
        long cap = Math.min(maxSn, totalRows);
        List<DurableJob> rows = new java.util.ArrayList<>(DurableJobRetentionScheduler.BATCH_SIZE);
        for (long sn = Math.max(1L, afterSn + 1L); sn <= cap && rows.size() < DurableJobRetentionScheduler.BATCH_SIZE; sn++) {
            if (sn == targetSn && targetDeleted) {
                continue;
            }
            String type = (sn == targetSn) ? "NOTIFICATION_DELIVERY" : "FILE_DELETE";
            rows.add(succeededJob(sn, type, completedAt));
        }
        return rows;
    }
}
