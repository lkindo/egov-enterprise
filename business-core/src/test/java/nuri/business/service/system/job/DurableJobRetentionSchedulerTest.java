package nuri.business.service.system.job;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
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
import java.util.function.Function;
import java.util.function.Supplier;
import nuri.business.domain.system.job.DurableJobRepository;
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
import org.springframework.data.domain.PageRequest;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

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

    @Test
    @DisplayName("보존 일수 1 미만(0 또는 음수)은 전량 파기를 막기 위해 삭제를 건너뛴다")
    void belowMinimumDaysSkipsDeletion() {
        assertThat(schedulerWithDays(0).purgeSucceededJobs()).isZero();
        assertThat(schedulerWithDays(-5).purgeSucceededJobs()).isZero();
        verify(durableJobRepository, never()).findSucceededIdsCompletedBefore(any(), any());
        verify(durableJobRepository, never()).deleteSucceededByIdIn(any());
    }

    @Test
    @DisplayName("보존 일수 이전 SUCCEEDED 작업 ID 를 배치 단위로 조회·삭제한다")
    void purgesSucceededJobsOlderThanConfiguredDays() {
        stubTransactions();
        List<BigInteger> batch = List.of(BigInteger.ONE, BigInteger.TWO);
        when(durableJobRepository.findSucceededIdsCompletedBefore(
                any(LocalDateTime.class), eq(PageRequest.of(0, DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(batch);
        when(durableJobRepository.deleteSucceededByIdIn(batch)).thenReturn(2);

        LocalDateTime before = ServiceTime.now().minusDays(30).minusSeconds(5);
        int deleted = schedulerWithDays(30).purgeSucceededJobs();
        LocalDateTime after = ServiceTime.now().minusDays(30).plusSeconds(5);

        assertThat(deleted).isEqualTo(2);
        ArgumentCaptor<LocalDateTime> cutoff = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(durableJobRepository, times(1)).findSucceededIdsCompletedBefore(
                cutoff.capture(), eq(PageRequest.of(0, DurableJobRetentionScheduler.BATCH_SIZE)));
        assertThat(cutoff.getValue()).isBetween(before, after);
        verify(durableJobRepository).deleteSucceededByIdIn(batch);

        // 보존 일수 최솟값 경계(1일)에서도 정리가 정상 실행된다.
        assertThat(schedulerWithDays(1).purgeSucceededJobs()).isEqualTo(2);
        verify(durableJobRepository, times(2)).deleteSucceededByIdIn(batch);
    }

    @Test
    @DisplayName("한 번 실행에서 MAX_BATCHES_PER_RUN 을 넘겨 장시간 잠금으로 번지지 않게 상한에서 멈춘다")
    void stopsAtMaxBatchesPerRun() {
        stubTransactions();
        List<BigInteger> fullBatch = java.util.stream.IntStream.rangeClosed(1, DurableJobRetentionScheduler.BATCH_SIZE)
                .mapToObj(BigInteger::valueOf)
                .toList();
        when(durableJobRepository.findSucceededIdsCompletedBefore(
                any(LocalDateTime.class), eq(PageRequest.of(0, DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(fullBatch);
        when(durableJobRepository.deleteSucceededByIdIn(fullBatch))
                .thenReturn(DurableJobRetentionScheduler.BATCH_SIZE);

        int deleted = schedulerWithDays(30).purgeSucceededJobs();

        assertThat(deleted)
                .isEqualTo(DurableJobRetentionScheduler.BATCH_SIZE * DurableJobRetentionScheduler.MAX_BATCHES_PER_RUN);
        verify(durableJobRepository, times(DurableJobRetentionScheduler.MAX_BATCHES_PER_RUN))
                .findSucceededIdsCompletedBefore(any(), any());
    }

    @Test
    @DisplayName("다른 노드가 분산 잠금을 보유 중이면 정리를 건너뛰고 0 을 반환한다")
    void skipsWhenDistributedLockBusy() {
        DistributedSchedulerLock lock = org.mockito.Mockito.mock(DistributedSchedulerLock.class);
        when(lock.callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                ArgumentMatchers.<Supplier<Integer>>any())).thenReturn(0);

        var scheduler = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30, lock);
        assertThat(scheduler.purgeSucceededJobs()).isZero();

        verify(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                ArgumentMatchers.<Supplier<Integer>>any());
        verify(durableJobRepository, never()).findSucceededIdsCompletedBefore(any(), any());
        verify(durableJobRepository, never()).deleteSucceededByIdIn(any());
    }

    @Test
    @DisplayName("보존 일수 미만에서는 분산 잠금도 시도하지 않고 즉시 0 을 반환한다")
    void belowMinimumDaysSkipsLockAcquisition() {
        DistributedSchedulerLock lock = org.mockito.Mockito.mock(DistributedSchedulerLock.class);

        var scheduler = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 0, lock);
        assertThat(scheduler.purgeSucceededJobs()).isZero();

        verify(lock, never()).callExclusive(any(),
                ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                ArgumentMatchers.<Supplier<Integer>>any());
    }

    @Test
    @DisplayName("배치 루프 중 분산 잠금 세션을 잃으면 다음 배치를 중단한다")
    void stopsSubsequentBatchesWhenLockLeaseLost() {
        stubTransactions();
        List<BigInteger> fullBatch = java.util.stream.IntStream.rangeClosed(1, DurableJobRetentionScheduler.BATCH_SIZE)
                .mapToObj(BigInteger::valueOf)
                .toList();
        when(durableJobRepository.findSucceededIdsCompletedBefore(
                any(LocalDateTime.class), eq(PageRequest.of(0, DurableJobRetentionScheduler.BATCH_SIZE))))
                .thenReturn(fullBatch);
        when(durableJobRepository.deleteSucceededByIdIn(fullBatch))
                .thenReturn(DurableJobRetentionScheduler.BATCH_SIZE);

        Logger logger = (Logger) LoggerFactory.getLogger(DurableJobRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            DistributedSchedulerLock lock = org.mockito.Mockito.mock(DistributedSchedulerLock.class);
            DistributedSchedulerLock.LockLease lease = org.mockito.Mockito.mock(DistributedSchedulerLock.LockLease.class);
            when(lease.acquireTransactionBarrier(any())).thenReturn(true, false);
            doAnswer(invocation -> invocation.<Function<DistributedSchedulerLock.LockLease, Integer>>getArgument(1).apply(lease))
                    .when(lock).callExclusive(eq(DurableJobRetentionScheduler.LOCK_NAME),
                            ArgumentMatchers.<Function<DistributedSchedulerLock.LockLease, Integer>>any(),
                            ArgumentMatchers.<Supplier<Integer>>any());

            int deleted = new DurableJobRetentionScheduler(durableJobRepository, transactionManager, 30, lock)
                    .purgeSucceededJobs();

            assertThat(deleted).isEqualTo(DurableJobRetentionScheduler.BATCH_SIZE);
            verify(durableJobRepository, times(1)).findSucceededIdsCompletedBefore(any(), any());
            verify(lease, times(2)).acquireTransactionBarrier(any());
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("남은 완료 작업 정리를 중단"));
        } finally {
            logger.detachAppender(appender);
        }
    }
}
