package nuri.business.service.log;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import nuri.business.domain.log.LoginLogRepository;
import nuri.business.domain.log.SysLogRepository;
import nuri.business.domain.log.UserLogRepository;
import nuri.business.domain.log.WebLogRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentMatchers;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.transaction.support.SimpleTransactionStatus;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * LogRetentionScheduler 안전 가드 단위 테스트.
 * 핵심: 보존월이 법정 최저(12) 미만이면 삭제를 건너뛰어 '접속기록 전량파기 사고'를 막는다.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("LogRetentionScheduler months 하한 가드")
class LogRetentionSchedulerTest {

    @Mock private WebLogRepository webLogRepository;
    @Mock private SysLogRepository sysLogRepository;
    @Mock private LoginLogRepository loginLogRepository;
    @Mock private UserLogRepository userLogRepository;
    /** [2026-09-02] 개인정보 접근 로그가 파기 대상에 편입됐다 — 종전에는 파기 경로 자체가 없었다. */
    @Mock private nuri.business.domain.log.PrivacyLogRepository privacyLogRepository;

    @Mock private nuri.business.domain.log.SensitiveAuditLogRepository sensitiveAuditLogRepository;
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
                DistributedSchedulerLock.inJvmOnly());
    }

    private void stubTransactions() {
        when(transactionManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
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
        verify(webLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(sysLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(loginLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(userLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(privacyLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
    }

    @Test
    @DisplayName("법정 최저 미만(음수/11) — 삭제 skip")
    void belowLegalMin_skips() {
        setMonths(-1, 11, 0, 6, 11);
        scheduler.purgeExpiredLogs();
        verify(webLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(sysLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(loginLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(userLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        // 개인정보 접근 증적은 법정 최저 보존기간이 있다 — 11개월 설정으로 전량파기되면 안 된다.
        verify(privacyLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
    }

    @Test
    @DisplayName("법정 최저 이상(12/24) — 해당 월수로 삭제 수행 후 커밋 뒤에 완료 로그를 남긴다")
    void atOrAboveLegalMin_deletes() {
        Logger logger = (Logger) LoggerFactory.getLogger(LogRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            stubTransactions();
            setMonths(12, 24, 12, 13, 24);
            scheduler.purgeExpiredLogs();
            verify(webLogRepository).deleteOldLogs(12);
            verify(sysLogRepository).deleteOldLogs(24);
            verify(loginLogRepository).deleteOldLogs(12);
            verify(userLogRepository).deleteOldLogs(13);
            verify(privacyLogRepository).deleteOldLogs(24);
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("web_log 12개월 이전 로그 정리 완료"));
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
    @DisplayName("첫 테이블 정리가 실패해도 나머지 정리를 시도한 뒤 실패를 전달한다")
    void firstFailureDoesNotSkipRemainingRetentionPolicies() {
        stubTransactions();
        setMonths(12, 24, 12, 13, 24);
        ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 24);
        var webFailure = new IllegalStateException("web retention unavailable");
        doThrow(webFailure).when(webLogRepository).deleteOldLogs(12);

        Throwable failure = catchThrowable(scheduler::purgeExpiredLogs);

        verify(webLogRepository).deleteOldLogs(12);
        verify(sysLogRepository).deleteOldLogs(24);
        verify(loginLogRepository).deleteOldLogs(12);
        verify(userLogRepository).deleteOldLogs(13);
        verify(privacyLogRepository).deleteOldLogs(24);
        verify(sensitiveAuditLogRepository).deleteBefore(any());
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
        doThrow(webFailure).when(webLogRepository).deleteOldLogs(24);
        doThrow(privacyFailure).when(privacyLogRepository).deleteOldLogs(24);
        doThrow(sensitiveFailure).when(sensitiveAuditLogRepository).deleteBefore(any());

        Throwable failure = catchThrowable(scheduler::purgeExpiredLogs);

        verify(webLogRepository).deleteOldLogs(24);
        verify(sysLogRepository).deleteOldLogs(24);
        verify(loginLogRepository).deleteOldLogs(24);
        verify(userLogRepository).deleteOldLogs(24);
        verify(privacyLogRepository).deleteOldLogs(24);
        verify(sensitiveAuditLogRepository).deleteBefore(any());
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
        doThrow(webFailure).when(webLogRepository).deleteOldLogs(12);

        Throwable failure = catchThrowable(scheduler::purgeExpiredLogs);

        verify(sysLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(loginLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(userLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(privacyLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
        verify(sensitiveAuditLogRepository, never()).deleteBefore(any());
        assertThat(failure).isInstanceOf(RuntimeException.class);
        assertThat(failure.getSuppressed()).containsExactly(webFailure);
    }

    /**
     * 다른 네 테이블만 파기하고 개인정보 로그만 빠지는 회귀를 막는다. 리스너가 기록을 시작한 뒤라
     * 이 한 줄이 빠지면 접근 증적이 무한히 쌓인다.
     */
    @Test
    @DisplayName("개인정보 로그만 미설정이면 그 테이블만 건너뛰고 나머지는 정리한다")
    void privacyUnset_skipsOnlyPrivacy() {
        stubTransactions();
        setMonths(24, 24, 24, 24, 0);
        scheduler.purgeExpiredLogs();
        verify(webLogRepository).deleteOldLogs(24);
        verify(privacyLogRepository, never()).deleteOldLogs(org.mockito.ArgumentMatchers.anyInt());
    }
    @Test
    void sensitiveRetentionCannotBeReducedBelow24Months() {
        ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 23);
        scheduler.purgeExpiredLogs();
        verify(sensitiveAuditLogRepository, never()).deleteBefore(org.mockito.ArgumentMatchers.any());
    }

    @Test
    void sensitiveRetentionUses24CalendarMonths() {
        stubTransactions();
        var before = java.time.LocalDateTime.now().minusMonths(24);
        ReflectionTestUtils.setField(scheduler, "sensitiveMonths", 24);
        scheduler.purgeExpiredLogs();
        var cutoff = org.mockito.ArgumentCaptor.forClass(java.time.LocalDateTime.class);
        verify(sensitiveAuditLogRepository).deleteBefore(cutoff.capture());
        org.assertj.core.api.Assertions.assertThat(cutoff.getValue()).isBetween(before, java.time.LocalDateTime.now().minusMonths(24));
    }

    @Test
    @DisplayName("다른 노드가 분산 잠금을 보유 중이면 모든 로그 테이블 정리를 건너뛴다")
    void skipsAllRetentionDeletesWhenDistributedLockBusy() {
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        when(lock.runExclusive(eq(LogRetentionScheduler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any())).thenReturn(false);
        var lockedScheduler = new LogRetentionScheduler(
                webLogRepository, sysLogRepository, loginLogRepository,
                userLogRepository, privacyLogRepository, sensitiveAuditLogRepository, transactionManager, lock);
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
    @DisplayName("작업 도중 분산 잠금 세션을 잃으면 남은 테이블 정리를 즉시 중단한다")
    void stopsRemainingTablesWhenLockLeaseLostMidRun() {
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
                userLogRepository, privacyLogRepository, sensitiveAuditLogRepository, transactionManager, lock);
        ReflectionTestUtils.setField(lockedScheduler, "webMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "sysMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "loginMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "userMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "privacyMonths", 24);
        ReflectionTestUtils.setField(lockedScheduler, "sensitiveMonths", 24);

        lockedScheduler.purgeExpiredLogs();

        verify(webLogRepository).deleteOldLogs(24);
        verify(lease, times(2)).acquireTransactionBarrier(any());
        verify(transactionManager, times(2)).getTransaction(any());
        verifyNoInteractions(sysLogRepository, loginLogRepository,
                userLogRepository, privacyLogRepository, sensitiveAuditLogRepository);
    }
}
