package nuri.business.service.log;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import nuri.business.domain.log.LoginLogRepository;
import nuri.business.domain.log.PrivacyLogRepository;
import nuri.business.domain.log.SensitiveAuditLogRepository;
import nuri.business.domain.log.SysLogRepository;
import nuri.business.domain.log.UserLogRepository;
import nuri.business.domain.log.WebLogRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.time.LocalDateTime;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * LogRetentionScheduler 안전 가드 및 청크 삭제 단위 테스트.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("LogRetentionScheduler months 하한 가드 및 청크 삭제")
class LogRetentionSchedulerTest {

    private static final LocalDateTime FIXED_NOW = LocalDateTime.of(2026, 6, 15, 4, 0, 0);

    @Mock private WebLogRepository webLogRepository;
    @Mock private SysLogRepository sysLogRepository;
    @Mock private LoginLogRepository loginLogRepository;
    @Mock private UserLogRepository userLogRepository;
    @Mock private PrivacyLogRepository privacyLogRepository;
    @Mock private SensitiveAuditLogRepository sensitiveAuditLogRepository;
    @Mock private PlatformTransactionManager transactionManager;
    private LogRetentionScheduler scheduler;

    @BeforeEach
    void setUp() {
        scheduler = new LogRetentionScheduler(
                webLogRepository,
                sysLogRepository,
                loginLogRepository,
                userLogRepository,
                privacyLogRepository,
                sensitiveAuditLogRepository,
                transactionManager,
                DistributedSchedulerLock.inJvmOnly(),
                LogRetentionScheduler.BATCH_SIZE,
                LogRetentionScheduler.MAX_BATCHES_PER_RUN,
                () -> FIXED_NOW);
    }

    private void stubTransactions() {
        when(transactionManager.getTransaction(any())).thenAnswer(invocation -> new SimpleTransactionStatus());
    }

    private void setMonths(int web, int sys, int login, int user, int privacy) {
        ReflectionTestUtils.setField(scheduler, "webMonths", web);
        ReflectionTestUtils.setField(scheduler, "sysMonths", sys);
        ReflectionTestUtils.setField(scheduler, "loginMonths", login);
        ReflectionTestUtils.setField(scheduler, "userMonths", user);
        ReflectionTestUtils.setField(scheduler, "privacyMonths", privacy);
    }

    @Test
    @DisplayName("미설정(0) — 전 테이블 삭제 skip (전량파기 방지)")
    void unset_skipsAll() {
        setMonths(0, 0, 0, 0, 0);
        scheduler.purgeExpiredLogs();
        verify(webLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(sysLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(loginLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(userLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(privacyLogRepository, never()).deleteExpiredBatch(any(), anyInt());
    }

    @Test
    @DisplayName("법정 최저 미만(음수/11) — 삭제 skip")
    void belowLegalMin_skips() {
        setMonths(-1, 11, 0, 6, 11);
        scheduler.purgeExpiredLogs();
        verify(webLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(sysLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(loginLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(userLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(privacyLogRepository, never()).deleteExpiredBatch(any(), anyInt());
    }

    @Test
    @DisplayName("법정 최저 이상(12/24) — 테이블별 cutoff 와 청크 상한으로 삭제 후 완료 로그를 남긴다")
    void atOrAboveLegalMin_deletes() {
        Logger logger = (Logger) LoggerFactory.getLogger(LogRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            stubTransactions();
            setMonths(12, 24, 12, 13, 24);
            ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 24);
            scheduler.purgeExpiredLogs();
            verify(webLogRepository).deleteExpiredBatch("20250615", LogRetentionScheduler.BATCH_SIZE);
            verify(sysLogRepository).deleteExpiredBatch("20240615", LogRetentionScheduler.BATCH_SIZE);
            verify(loginLogRepository).deleteExpiredBatch(LocalDateTime.of(2025, 6, 15, 0, 0), LogRetentionScheduler.BATCH_SIZE);
            verify(userLogRepository).deleteExpiredBatch("20250515", LogRetentionScheduler.BATCH_SIZE);
            verify(privacyLogRepository).deleteExpiredBatch(FIXED_NOW.minusMonths(24), LogRetentionScheduler.BATCH_SIZE);
            verify(sensitiveAuditLogRepository).deleteExpiredBatch(FIXED_NOW.minusMonths(24), LogRetentionScheduler.BATCH_SIZE);
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("web_log 12개월 이전 로그 정리 완료"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("한 테이블이 청크 크기만큼 지워지면 작은 묶음이 나올 때까지 독립 트랜잭션으로 이어 지운다")
    void loopsChunksWithIndependentTransactionsUntilPartialBatch() {
        stubTransactions();
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
        when(lease.acquireTransactionBarrier(any())).thenReturn(true);
        doAnswer(invocation -> {
            invocation.<Consumer<DistributedSchedulerLock.LockLease>>getArgument(1).accept(lease);
            return true;
        }).when(lock).runExclusive(eq(LogRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());

        var chunked = new LogRetentionScheduler(
                webLogRepository, sysLogRepository, loginLogRepository, userLogRepository,
                privacyLogRepository, sensitiveAuditLogRepository, transactionManager, lock,
                10, 5, () -> FIXED_NOW);
        ReflectionTestUtils.setField(chunked, "webMonths", 12);
        ReflectionTestUtils.setField(chunked, "sensitiveMonths", 0);
        when(webLogRepository.deleteExpiredBatch("20250615", 10)).thenReturn(10, 10, 4);

        Logger logger = (Logger) LoggerFactory.getLogger(LogRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            chunked.purgeExpiredLogs();

            verify(webLogRepository, times(3)).deleteExpiredBatch("20250615", 10);
            verify(transactionManager, times(3)).commit(any());
            verify(lease, times(3)).acquireTransactionBarrier(any());
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("web_log 12개월 이전 로그 정리 완료 (24건)"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("회차 상한에 도달하면 해당 테이블 정리를 멈추고 상한 로그를 남긴 뒤 다음 테이블을 처리한다")
    void stopsAtMaxBatchesPerRunAndProceedsToNextTable() {
        stubTransactions();
        var capped = new LogRetentionScheduler(
                webLogRepository, sysLogRepository, loginLogRepository, userLogRepository,
                privacyLogRepository, sensitiveAuditLogRepository, transactionManager,
                DistributedSchedulerLock.inJvmOnly(), 10, 3, () -> FIXED_NOW);
        ReflectionTestUtils.setField(capped, "webMonths", 12);
        ReflectionTestUtils.setField(capped, "sysMonths", 24);
        ReflectionTestUtils.setField(capped, "sensitiveMonths", 0);
        when(webLogRepository.deleteExpiredBatch("20250615", 10)).thenReturn(10, 10, 10, 10);
        when(sysLogRepository.deleteExpiredBatch("20240615", 10)).thenReturn(2);

        Logger logger = (Logger) LoggerFactory.getLogger(LogRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            capped.purgeExpiredLogs();

            verify(webLogRepository, times(3)).deleteExpiredBatch("20250615", 10);
            verify(sysLogRepository, times(1)).deleteExpiredBatch("20240615", 10);
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("web_log 12개월 이전 로그 30건 정리 (회차 상한 3묶음 도달"))
                    .noneMatch(msg -> msg.contains("web_log 12개월 이전 로그 정리 완료"))
                    .anyMatch(msg -> msg.contains("sys_log 24개월 이전 로그 정리 완료 (2건)"));
            // 상한 도달은 밀림의 신호라 WARN 이어야 운영 경보가 잡는다.
            assertThat(appender.list)
                    .filteredOn(event -> event.getFormattedMessage().contains("회차 상한 3묶음 도달"))
                    .extracting(ILoggingEvent::getLevel)
                    .containsExactly(ch.qos.logback.classic.Level.WARN);
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("트랜잭션 커밋이 실패하면 완료 로그를 남기지 않고 실패를 전달한다")
    void commitFailureDoesNotLogCompletionAndRecordsFailure() {
        Logger logger = (Logger) LoggerFactory.getLogger(LogRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            stubTransactions();
            doThrow(new TransactionSystemException("commit failed")).when(transactionManager).commit(any());
            setMonths(24, 0, 0, 0, 0);

            Throwable failure = catchThrowable(scheduler::purgeExpiredLogs);

            assertThat(failure).isInstanceOf(IllegalStateException.class);
            assertThat(failure.getSuppressed()).hasSize(1);
            assertThat(failure.getSuppressed()[0]).isInstanceOf(TransactionSystemException.class);
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .noneMatch(msg -> msg.contains("정리 완료"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("두 번째 청크에서 실패하면 완료 로그 없이 실패를 기록하고 다음 테이블 정리를 이어간다")
    void secondChunkFailureContinuesToRemainingTablesWithoutCompletionLog() {
        stubTransactions();
        var chunked = new LogRetentionScheduler(
                webLogRepository, sysLogRepository, loginLogRepository, userLogRepository,
                privacyLogRepository, sensitiveAuditLogRepository, transactionManager,
                DistributedSchedulerLock.inJvmOnly(), 10, 5, () -> FIXED_NOW);
        ReflectionTestUtils.setField(chunked, "webMonths", 12);
        ReflectionTestUtils.setField(chunked, "sysMonths", 24);
        ReflectionTestUtils.setField(chunked, "sensitiveMonths", 0);
        var chunkFailure = new IllegalStateException("second chunk failed");
        when(webLogRepository.deleteExpiredBatch("20250615", 10))
                .thenReturn(10)
                .thenThrow(chunkFailure);
        when(sysLogRepository.deleteExpiredBatch("20240615", 10)).thenReturn(1);

        Logger logger = (Logger) LoggerFactory.getLogger(LogRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            Throwable failure = catchThrowable(chunked::purgeExpiredLogs);

            verify(webLogRepository, times(2)).deleteExpiredBatch("20250615", 10);
            verify(sysLogRepository, times(1)).deleteExpiredBatch("20240615", 10);
            assertThat(failure).isInstanceOf(IllegalStateException.class);
            assertThat(failure.getSuppressed()).containsExactly(chunkFailure);
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .noneMatch(msg -> msg.contains("web_log 12개월 이전 로그 정리 완료"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("첫 테이블 정리가 실패해도 나머지 정리를 시도한 뒤 실패를 전달한다")
    void firstFailureDoesNotSkipRemainingRetentionPolicies() {
        stubTransactions();
        setMonths(12, 24, 12, 13, 24);
        ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 24);
        var webFailure = new IllegalStateException("web retention unavailable");
        doThrow(webFailure).when(webLogRepository).deleteExpiredBatch("20250615", LogRetentionScheduler.BATCH_SIZE);

        Throwable failure = catchThrowable(scheduler::purgeExpiredLogs);

        verify(webLogRepository).deleteExpiredBatch("20250615", LogRetentionScheduler.BATCH_SIZE);
        verify(sysLogRepository).deleteExpiredBatch("20240615", LogRetentionScheduler.BATCH_SIZE);
        verify(loginLogRepository).deleteExpiredBatch(LocalDateTime.of(2025, 6, 15, 0, 0), LogRetentionScheduler.BATCH_SIZE);
        verify(userLogRepository).deleteExpiredBatch("20250515", LogRetentionScheduler.BATCH_SIZE);
        verify(privacyLogRepository).deleteExpiredBatch(FIXED_NOW.minusMonths(24), LogRetentionScheduler.BATCH_SIZE);
        verify(sensitiveAuditLogRepository).deleteExpiredBatch(FIXED_NOW.minusMonths(24), LogRetentionScheduler.BATCH_SIZE);
        assertThat(failure).isInstanceOf(RuntimeException.class);
        assertThat(failure.getSuppressed()).containsExactly(webFailure);
    }

    @Test
    @DisplayName("여러 테이블의 정리 실패를 마지막 민감 감사 정리까지 모아 전달한다")
    void multipleFailuresArePreservedAfterEveryTableIsAttempted() {
        stubTransactions();
        setMonths(24, 24, 24, 24, 24);
        ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 24);
        var webFailure = new IllegalStateException("web retention unavailable");
        var privacyFailure = new IllegalArgumentException("privacy retention unavailable");
        var sensitiveFailure = new IllegalStateException("sensitive retention unavailable");
        doThrow(webFailure).when(webLogRepository).deleteExpiredBatch(any(), anyInt());
        doThrow(privacyFailure).when(privacyLogRepository).deleteExpiredBatch(any(), anyInt());
        doThrow(sensitiveFailure).when(sensitiveAuditLogRepository).deleteExpiredBatch(any(), anyInt());

        Throwable failure = catchThrowable(scheduler::purgeExpiredLogs);

        verify(webLogRepository).deleteExpiredBatch(any(), anyInt());
        verify(sysLogRepository).deleteExpiredBatch(any(), anyInt());
        verify(loginLogRepository).deleteExpiredBatch(any(), anyInt());
        verify(userLogRepository).deleteExpiredBatch(any(), anyInt());
        verify(privacyLogRepository).deleteExpiredBatch(any(), anyInt());
        verify(sensitiveAuditLogRepository).deleteExpiredBatch(any(), anyInt());
        assertThat(failure).isInstanceOf(RuntimeException.class);
        assertThat(failure.getSuppressed()).containsExactly(webFailure, privacyFailure, sensitiveFailure);
    }

    @Test
    @DisplayName("다른 테이블이 실패해도 12개월·24개월 보존 하한은 그대로 지킨다")
    void failureDoesNotBypassRetentionMinimums() {
        stubTransactions();
        setMonths(12, 11, 0, -1, 11);
        ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 23);
        var webFailure = new IllegalStateException("web retention unavailable");
        doThrow(webFailure).when(webLogRepository).deleteExpiredBatch(any(), anyInt());

        Throwable failure = catchThrowable(scheduler::purgeExpiredLogs);

        verify(sysLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(loginLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(userLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(privacyLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        verify(sensitiveAuditLogRepository, never()).deleteExpiredBatch(any(), anyInt());
        assertThat(failure).isInstanceOf(RuntimeException.class);
        assertThat(failure.getSuppressed()).containsExactly(webFailure);
    }

    /**
     * 다른 네 테이블만 파기하고 개인정보 로그만 빠지는 회귀를 막는다.
     */
    @Test
    @DisplayName("개인정보 로그만 미설정이면 그 테이블만 건너뛰고 나머지는 정리한다")
    void privacyUnset_skipsOnlyPrivacy() {
        stubTransactions();
        setMonths(24, 24, 24, 24, 0);
        scheduler.purgeExpiredLogs();
        verify(webLogRepository).deleteExpiredBatch("20240615", LogRetentionScheduler.BATCH_SIZE);
        verify(privacyLogRepository, never()).deleteExpiredBatch(any(), anyInt());
    }

    @Test
    void sensitiveRetentionCannotBeReducedBelow24Months() {
        ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 23);
        scheduler.purgeExpiredLogs();
        verify(sensitiveAuditLogRepository, never()).deleteExpiredBatch(any(), anyInt());
    }

    @Test
    void sensitiveRetentionUses24CalendarMonths() {
        stubTransactions();
        var defaultScheduler = new LogRetentionScheduler(
                webLogRepository, sysLogRepository, loginLogRepository, userLogRepository,
                privacyLogRepository, sensitiveAuditLogRepository, transactionManager,
                DistributedSchedulerLock.inJvmOnly(), LogRetentionScheduler.MAX_BATCHES_PER_RUN);
        var before = ServiceTime.now().minusMonths(24).minusSeconds(5);
        ReflectionTestUtils.setField(defaultScheduler, "sensitiveMonths", 24);
        defaultScheduler.purgeExpiredLogs();
        var cutoff = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(sensitiveAuditLogRepository).deleteExpiredBatch(cutoff.capture(), eq(LogRetentionScheduler.BATCH_SIZE));
        assertThat(cutoff.getValue()).isBetween(before, ServiceTime.now().minusMonths(24).plusSeconds(5));
    }

    @Test
    @DisplayName("다른 노드가 분산 잠금을 보유 중이면 모든 로그 테이블 정리를 건너뛴다")
    void skipsAllRetentionDeletesWhenDistributedLockBusy() {
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        when(lock.runExclusive(eq(LogRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any())).thenReturn(false);
        var lockedScheduler = new LogRetentionScheduler(
                webLogRepository, sysLogRepository, loginLogRepository,
                userLogRepository, privacyLogRepository, sensitiveAuditLogRepository, transactionManager, lock,
                LogRetentionScheduler.MAX_BATCHES_PER_RUN);
        ReflectionTestUtils.setField(lockedScheduler, "webMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "sysMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "loginMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "userMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "privacyMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "sensitiveMonths", 24);

        lockedScheduler.purgeExpiredLogs();

        verify(lock).runExclusive(eq(LogRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());
        verifyNoInteractions(webLogRepository, sysLogRepository, loginLogRepository,
                userLogRepository, privacyLogRepository, sensitiveAuditLogRepository);
    }

    @Test
    @DisplayName("두 번째 청크에서 분산 잠금 배리어를 잃으면 첫 청크만 유지하고 남은 테이블 정리를 즉시 중단한다")
    void stopsRemainingChunksAndTablesWhenLockLeaseLostMidRun() {
        stubTransactions();
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
        when(lease.acquireTransactionBarrier(any())).thenReturn(true, false);
        doAnswer(invocation -> {
            invocation.<Consumer<DistributedSchedulerLock.LockLease>>getArgument(1).accept(lease);
            return true;
        }).when(lock).runExclusive(eq(LogRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());

        var lockedScheduler = new LogRetentionScheduler(
                webLogRepository, sysLogRepository, loginLogRepository,
                userLogRepository, privacyLogRepository, sensitiveAuditLogRepository, transactionManager, lock,
                10, 5, () -> FIXED_NOW);
        ReflectionTestUtils.setField(lockedScheduler, "webMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "sysMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "loginMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "userMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "privacyMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "sensitiveMonths", 24);
        when(webLogRepository.deleteExpiredBatch("20240615", 10)).thenReturn(10);

        Logger logger = (Logger) LoggerFactory.getLogger(LogRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            lockedScheduler.purgeExpiredLogs();

            InOrder order = inOrder(lease, webLogRepository);
            order.verify(lease).acquireTransactionBarrier(any());
            order.verify(webLogRepository).deleteExpiredBatch("20240615", 10);
            order.verify(lease).acquireTransactionBarrier(any());
            verify(webLogRepository, times(1)).deleteExpiredBatch("20240615", 10);
            verify(transactionManager, times(2)).getTransaction(any());
            verify(transactionManager, times(2)).commit(any());
            verifyNoInteractions(sysLogRepository, loginLogRepository,
                    userLogRepository, privacyLogRepository, sensitiveAuditLogRepository);
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .noneMatch(msg -> msg.contains("정리 완료"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("잘못된 batchSize 또는 maxBatchesPerRun 으로 생성할 수 없다")
    void rejectsInvalidChunkConfiguration() {
        for (int badBatchSize : new int[] {0, -1, LogRetentionScheduler.BATCH_SIZE + 1}) {
            assertThatThrownBy(() -> new LogRetentionScheduler(
                    webLogRepository, sysLogRepository, loginLogRepository,
                    userLogRepository, privacyLogRepository, sensitiveAuditLogRepository, transactionManager,
                    DistributedSchedulerLock.inJvmOnly(), badBatchSize, 10, () -> FIXED_NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }
        for (int badMaxBatches : new int[] {0, -1}) {
            assertThatThrownBy(() -> new LogRetentionScheduler(
                    webLogRepository, sysLogRepository, loginLogRepository,
                    userLogRepository, privacyLogRepository, sensitiveAuditLogRepository, transactionManager,
                    DistributedSchedulerLock.inJvmOnly(), 10, badMaxBatches, () -> FIXED_NOW))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }
}
