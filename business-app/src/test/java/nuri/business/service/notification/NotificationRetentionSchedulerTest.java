package nuri.business.service.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.function.Consumer;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import nuri.business.domain.notification.NotificationRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.slf4j.LoggerFactory;

/**
 * NotificationRetentionScheduler 안전 가드 단위 테스트 (DEC-OPS-038).
 * 핵심: read-months 가 1 미만이면 삭제를 건너뛰어 '읽은 알림 전량파기 사고'를 막고,
 * 설정되면 분산 잠금 안에서 읽은 알림만 보존월 이전 cutoff 로 지운다.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("NotificationRetentionScheduler read-months 하한 가드")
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
        verify(notificationRepository, never()).deleteReadBefore(any());
        verify(transactionManager, never()).getTransaction(any());
    }

    @Test
    @DisplayName("음수 — 삭제 skip")
    void negative_skips() {
        setMonths(-3);
        scheduler.purgeReadNotifications();
        verify(notificationRepository, never()).deleteReadBefore(any());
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
            when(notificationRepository.deleteReadBefore(any())).thenReturn(42, 3);

            scheduler.purgeReadNotifications();

            ArgumentCaptor<LocalDateTime> cutoff = ArgumentCaptor.forClass(LocalDateTime.class);
            verify(notificationRepository).deleteReadBefore(cutoff.capture());
            LocalDateTime expected = LocalDateTime.now(ZoneId.of("Asia/Seoul")).minusMonths(6);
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
        verify(notificationRepository, never()).deleteReadBefore(any());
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

            verify(notificationRepository, never()).deleteReadBefore(any());
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("읽은 알림 정리를 중단"))
                    .noneMatch(msg -> msg.contains("읽은 알림") && msg.contains("정리 (read-months="));
        } finally {
            logger.detachAppender(appender);
        }
    }
}
