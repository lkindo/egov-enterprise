package nuri.business.service.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.stream.LongStream;
import nuri.business.domain.auth.AccessReview;
import nuri.business.domain.auth.AccessReviewRepository;
import nuri.business.domain.auth.AccessReviewStatus;
import nuri.business.domain.auth.AccessReviewTargetRepository;
import nuri.business.domain.auth.AccessReviewType;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.persistence.DistributedSchedulerLock.LockLease;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.domain.Limit;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

@DisplayName("끝난 정기 점검 정리")
class AccessReviewRetentionSchedulerTest {

    private final AccessReviewRepository reviews = mock(AccessReviewRepository.class);
    private final AccessReviewTargetRepository targets = mock(AccessReviewTargetRepository.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
    private final LockLease lease = mock(LockLease.class);

    @BeforeEach
    void holdTheLock() {
        when(transactions.getTransaction(any())).thenAnswer(ignored -> new SimpleTransactionStatus());
        when(lease.acquireTransactionBarrier(any())).thenReturn(true);
        doAnswer(call -> {
            call.<Consumer<LockLease>>getArgument(1).accept(lease);
            return true;
        }).when(lock).runExclusive(eq(AccessReviewRetentionScheduler.LOCK_NAME), org.mockito.ArgumentMatchers.<Consumer<LockLease>>any());
    }

    private void clean(int months) {
        new AccessReviewRetentionScheduler(reviews, targets, transactions, lock, months).clean();
    }

    private static List<Long> ids(int count) {
        return LongStream.rangeClosed(1, count).boxed().toList();
    }

    @Test
    @DisplayName("보존기간이 지난 점검을 줄부터 묶음으로 지우고, 덜 찬 묶음에서 멈춘다")
    void deletesFinishedReviewsInBatches() {
        when(reviews.findFinishedBefore(any(), eq(Limit.of(AccessReviewRetentionScheduler.BATCH_SIZE))))
                .thenReturn(ids(AccessReviewRetentionScheduler.BATCH_SIZE)).thenReturn(List.of(99L)).thenReturn(List.of(100L));
        LocalDateTime before = ServiceTime.now();
        clean(AccessReviewRetentionScheduler.MIN_MONTHS);

        ArgumentCaptor<LocalDateTime> cutoff = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(reviews, times(2)).findFinishedBefore(cutoff.capture(), any());
        assertThat(cutoff.getValue()).isBetween(before.minusMonths(36), ServiceTime.now().minusMonths(36));
        var order = inOrder(targets, reviews);
        order.verify(targets).deleteByReviews(ids(AccessReviewRetentionScheduler.BATCH_SIZE));
        order.verify(reviews).deleteAllByIdInBatch(ids(AccessReviewRetentionScheduler.BATCH_SIZE));
        order.verify(targets).deleteByReviews(List.of(99L));
        order.verify(reviews).deleteAllByIdInBatch(List.of(99L));
    }

    @Test
    @DisplayName("실수로 짧게 둔 보존기간으로는 지우지 않지만 버려진 점검은 취소한다")
    void cancelsAbandonedReviewsEvenWhenRetentionIsTooShort() {
        AccessReview open = AccessReview.start(AccessReviewType.AUTHRT, "점검", "범위", null, null, "시작(starter)", LocalDateTime.of(2026, 1, 1, 0, 0));
        AccessReview finished = AccessReview.start(AccessReviewType.AUTHRT, "점검", "범위", null, null, "시작(starter)", LocalDateTime.of(2026, 1, 1, 0, 0));
        finished.complete("이상 없음", "완료(finisher)", LocalDateTime.of(2026, 2, 1, 0, 0));
        when(reviews.findOpenStartedBefore(any(), eq(Limit.of(AccessReviewRetentionScheduler.BATCH_SIZE)))).thenReturn(List.of(1L, 2L, 3L)).thenReturn(List.of(1L));
        when(reviews.findByIdForUpdate(1L)).thenReturn(Optional.of(open));
        when(reviews.findByIdForUpdate(2L)).thenReturn(Optional.of(finished));
        LocalDateTime before = ServiceTime.now();
        clean(AccessReviewRetentionScheduler.MIN_MONTHS - 1);

        ArgumentCaptor<LocalDateTime> cutoff = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(reviews).findOpenStartedBefore(cutoff.capture(), any());
        assertThat(cutoff.getValue()).isBetween(before.minusDays(180), ServiceTime.now().minusDays(180));
        assertThat(open.getChckSttsCd()).isEqualTo(AccessReviewStatus.RTRCN);
        assertThat(open.getRtrcnRsn()).contains("180일");
        assertThat(open.getRtrcnDt()).isNotNull();
        assertThat(finished.getChckSttsCd()).isEqualTo(AccessReviewStatus.DONE);
        verify(reviews, never()).findFinishedBefore(any(), any());
    }

    @Test
    @DisplayName("지울 것이 없으면 삭제를 부르지 않고, 잠금을 잃으면 아무것도 읽지 않는다")
    void stopsWithoutWorkOrLease() {
        clean(AccessReviewRetentionScheduler.MIN_MONTHS);
        verify(reviews).findFinishedBefore(any(), any());
        when(lease.acquireTransactionBarrier(any())).thenReturn(false);
        clean(AccessReviewRetentionScheduler.MIN_MONTHS);
        verify(reviews, times(1)).findFinishedBefore(any(), any());
        verify(reviews, times(1)).findOpenStartedBefore(any(), any());
        verify(targets, never()).deleteByReviews(anyCollection());
        verify(reviews, never()).deleteAllByIdInBatch(any());
    }
}
