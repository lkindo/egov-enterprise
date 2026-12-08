package nuri.business.service.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.ArgumentMatchers.nullable;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.TreeSet;
import java.util.function.Consumer;
import java.util.stream.LongStream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import nuri.business.domain.notification.NotificationRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.slf4j.LoggerFactory;

/**
 * NotificationRetentionScheduler 안전 가드 단위 테스트.
 * 핵심: read-months 가 1 미만이면 삭제를 건너뛰어 '읽은 알림 전량파기 사고'를 막고,
 * 설정되면 분산 잠금 안에서 읽은 알림만 보존월 이전 cutoff 로 지운다.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("NotificationRetentionScheduler 보존 정리")
class NotificationRetentionSchedulerTest {

    @Mock private NotificationRepository notificationRepository;
    @Mock private PlatformTransactionManager transactionManager;
    private NotificationRetentionScheduler scheduler;

    @BeforeEach
    void setUp() {
        scheduler = new NotificationRetentionScheduler(
                notificationRepository, transactionManager, DistributedSchedulerLock.inJvmOnly());
    }

    private void setMonths(int months) {
        ReflectionTestUtils.setField(scheduler, "readMonths", months);
    }

    @Test
    @DisplayName("미설정(0) — 삭제 skip (전량파기 방지)")
    void unset_skips() {
        setMonths(0);
        scheduler.purgeReadNotifications();
        verifyNoInteractions(notificationRepository);
        verify(transactionManager, never()).getTransaction(any());
    }

    @Test
    @DisplayName("음수 — 삭제 skip")
    void negative_skips() {
        setMonths(-3);
        scheduler.purgeReadNotifications();
        verifyNoInteractions(notificationRepository);
        verify(transactionManager, never()).getTransaction(any());
    }

    @Test
    @DisplayName("설정(6개월·1개월 경계) — cutoff 이전 읽은 알림을 삭제하고 건수와 개월을 정확히 기록한다")
    void configured_deletesReadBeforeCutoff() {
        Logger logger = (Logger) LoggerFactory.getLogger(NotificationRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            setMonths(6);
            when(transactionManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
            List<Long> firstIds = LongStream.rangeClosed(1, 42).boxed().toList();
            List<Long> secondIds = List.of(43L, 44L, 45L);
            var page = PageRequest.of(0, 500);
            when(notificationRepository.findExpiredReadIds(any(), isNull(), eq(page)))
                    .thenReturn(firstIds)
                    .thenReturn(secondIds);
            when(notificationRepository.deleteExpiredReadByIds(any(), any()))
                    .thenAnswer(invocation -> invocation.<List<Long>>getArgument(0).size());

            scheduler.purgeReadNotifications();

            ArgumentCaptor<LocalDateTime> cutoff = ArgumentCaptor.forClass(LocalDateTime.class);
            verify(notificationRepository).findExpiredReadIds(cutoff.capture(), isNull(), eq(page));
            verify(notificationRepository).deleteExpiredReadByIds(firstIds, cutoff.getValue());
            LocalDateTime expected = ServiceTime.now().minusMonths(6);
            assertThat(ChronoUnit.MINUTES.between(cutoff.getValue(), expected)).isBetween(-5L, 5L);

            setMonths(1);
            scheduler.purgeReadNotifications();

            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("읽은 알림 42건 정리") && msg.contains("read-months=6"))
                    .anyMatch(msg -> msg.contains("읽은 알림 3건 정리") && msg.contains("read-months=1"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("묶음 상한은 설정으로 바꾸고, 마지막 묶음까지 가득 찬 채 상한에 닿으면 WARN 으로 알린다 — 덜 찬 묶음으로 끝난 회차는 알리지 않는다")
    @ExtendWith(org.springframework.boot.test.system.OutputCaptureExtension.class)
    void configuredCapWarnsOnlyWhenRowsRemain(org.springframework.boot.test.system.CapturedOutput output) {
        setMonths(6);
        ReflectionTestUtils.setField(scheduler, "maxBatchesPerRun", 2);
        var remaining = new TreeSet<>(LongStream.rangeClosed(1, 1_200).boxed().toList());
        when(transactionManager.getTransaction(any())).thenAnswer(invocation -> new SimpleTransactionStatus());
        when(notificationRepository.findExpiredReadIds(any(), nullable(Long.class), any(Pageable.class)))
                .thenAnswer(invocation -> {
                    Long afterId = invocation.getArgument(1);
                    Pageable page = invocation.getArgument(2);
                    var candidates = afterId == null ? remaining : remaining.tailSet(afterId, false);
                    return candidates.stream().limit(page.getPageSize()).toList();
                });
        when(notificationRepository.deleteExpiredReadByIds(any(), any())).thenAnswer(invocation -> {
            List<Long> ids = invocation.getArgument(0);
            int beforeDelete = remaining.size();
            remaining.removeAll(ids);
            return beforeDelete - remaining.size();
        });

        scheduler.purgeReadNotifications();
        assertThat(remaining).as("설정한 2묶음(1,000건)만 정리한다").hasSize(200);
        // 문구만 보면 같은 문구의 INFO 로 바뀌어도 통과한다 — 그 줄의 수준까지 본다.
        assertThat(output.getOut().lines().filter(line -> line.contains("[notification-retention] 한 회차 상한")).toList())
                .singleElement().asString().contains(" WARN ");

        int seen = output.getOut().length();
        scheduler.purgeReadNotifications();
        assertThat(remaining).isEmpty();
        assertThat(output.getOut().substring(seen)).doesNotContain("한 회차 상한");
    }

    @Test
    @DisplayName("한 회차에 읽은 만료 알림은 최대 10,000건만 정리하며 다음 회차에서 나머지를 처리한다")
    void capsRowsPerRunAndContinuesOnNextRun() {
        setMonths(6);
        var remaining = new TreeSet<>(LongStream.rangeClosed(1, 10_001).boxed().toList());
        when(transactionManager.getTransaction(any())).thenAnswer(invocation -> new SimpleTransactionStatus());
        when(notificationRepository.findExpiredReadIds(any(), nullable(Long.class), any(Pageable.class)))
                .thenAnswer(invocation -> {
                    Long afterId = invocation.getArgument(1);
                    Pageable page = invocation.getArgument(2);
                    assertThat(page.getOffset()).isZero();
                    assertThat(page.getPageSize()).isEqualTo(500);
                    var candidates = afterId == null ? remaining : remaining.tailSet(afterId, false);
                    return candidates.stream().limit(page.getPageSize()).toList();
                });
        when(notificationRepository.deleteExpiredReadByIds(any(), any())).thenAnswer(invocation -> {
            List<Long> ids = invocation.getArgument(0);
            assertThat(ids).hasSizeBetween(1, 500);
            // 첫 묶음의 한 행을 사용자 삭제가 먼저 지운 경합에서도 다음 묶음으로 진행한다.
            if (ids.getFirst() == 1L) {
                remaining.remove(1L);
            }
            int beforeDelete = remaining.size();
            remaining.removeAll(ids);
            return beforeDelete - remaining.size();
        });

        scheduler.purgeReadNotifications();
        assertThat(remaining).as("첫 회차에서 남겨야 할 만료 알림").containsExactly(10_001L);
        verify(transactionManager, times(20)).commit(any());
        verify(notificationRepository).findExpiredReadIds(any(), eq(500L), any(Pageable.class));
        verify(notificationRepository).findExpiredReadIds(any(), eq(9_500L), any(Pageable.class));

        scheduler.purgeReadNotifications();
        assertThat(remaining).isEmpty();
        verify(transactionManager, times(21)).commit(any());
        verify(notificationRepository, times(2)).findExpiredReadIds(any(), isNull(), any(Pageable.class));
    }

    @Test
    @DisplayName("다른 노드가 분산 잠금을 보유 중이면 트랜잭션을 열지도 삭제하지도 않고 건너뛴다")
    void skipsWhenDistributedLockBusy() {
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        when(lock.runExclusive(eq(NotificationRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any())).thenReturn(false);
        var lockedScheduler = new NotificationRetentionScheduler(notificationRepository, transactionManager, lock);
        ReflectionTestUtils.setField(lockedScheduler, "readMonths", 6);

        lockedScheduler.purgeReadNotifications();

        verify(lock).runExclusive(eq(NotificationRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());
        verify(transactionManager, never()).getTransaction(any());
        verifyNoInteractions(notificationRepository);
    }

    @Test
    @DisplayName("보존월 미만에서는 분산 잠금도 시도하지 않는다")
    void belowMinimumMonthsSkipsLockAcquisition() {
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        var lockedScheduler = new NotificationRetentionScheduler(notificationRepository, transactionManager, lock);
        ReflectionTestUtils.setField(lockedScheduler, "readMonths", 0);

        lockedScheduler.purgeReadNotifications();

        verify(lock, never()).runExclusive(any(), ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());
    }

    @Test
    @DisplayName("배치 트랜잭션 안에서 배리어 확보에 실패하면 삭제를 중단하고 완료 로그를 남기지 않는다")
    void abortsWhenLockLeaseLostBeforeDelete() {
        Logger logger = (Logger) LoggerFactory.getLogger(NotificationRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            when(transactionManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
            DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
            DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
            when(lease.acquireTransactionBarrier(any())).thenReturn(false);
            doAnswer(invocation -> {
                invocation.<Consumer<DistributedSchedulerLock.LockLease>>getArgument(1).accept(lease);
                return true;
            }).when(lock).runExclusive(eq(NotificationRetentionScheduler.LOCK_NAME),
                    ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());

            var lockedScheduler = new NotificationRetentionScheduler(notificationRepository, transactionManager, lock);
            ReflectionTestUtils.setField(lockedScheduler, "readMonths", 6);
            lockedScheduler.purgeReadNotifications();

            verifyNoInteractions(notificationRepository);
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("읽은 알림 정리를 중단"))
                    .noneMatch(msg -> msg.contains("읽은 알림") && msg.contains("정리 (read-months="));
        } finally {
            logger.detachAppender(appender);
        }
    }
}
