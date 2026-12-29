package nuri.business.service.log;

import nuri.business.domain.log.SensitiveAuditLog;
import nuri.business.domain.log.SensitiveAuditLogRepository;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.event.PrivacyAccessEvent;
import nuri.foundation.core.exception.BusinessException;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class SensitiveAuditServiceTest {
    private final SensitiveAuditLogRepository repository = mock(SensitiveAuditLogRepository.class);
    private final ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private final SensitiveAuditService service = new SensitiveAuditService(repository, events, JsonMapper.builder().build());
    private final SensitiveAuditPort.Context context = new SensitiveAuditPort.Context(
            "request-test", "UserApiController#read", "login", "stable", "127.0.0.1", "사용자 조회", null);

    @Test
    void preparationWritesJournalBeforeSynchronousPrivacyProjection() {
        service.prepared(context);
        var order = inOrder(repository, events);
        order.verify(repository).saveAndFlush(any(SensitiveAuditLog.class));
        var event = ArgumentCaptor.forClass(PrivacyAccessEvent.class);
        order.verify(events).publishEvent(event.capture());
        assertThat(event.getValue().inqInfo()).startsWith("[PREPARED]");
        assertThat(event.getValue().download()).isFalse();
    }

    @Test
    void preparationTellsThePrivacyEventThatTheResponseIsAFile() {
        service.prepared(new SensitiveAuditPort.Context(
                "request-file", "FileApiController#downloadFile", "login", "stable", "127.0.0.1", "첨부파일 다운로드", null, true));
        var event = ArgumentCaptor.forClass(PrivacyAccessEvent.class);
        verify(events).publishEvent(event.capture());
        assertThat(event.getValue().download()).isTrue();
    }

    @Test
    void preparationProjectsTheDataSubjectAndActorIntoThePrivacyEvent() {
        // 개인정보 조회 기록의 정보주체 칸(trprId)은 이 이벤트의 subjectId 에서만 온다. 감사 원장의 대상과 같은 값이어야 한다.
        var subjectContext = new SensitiveAuditPort.Context(
                "request-subject", "UserApiController#getUser", "auditor", "stable", "10.0.0.9", "사용자 상세", "USRCNFRM_00000000002");
        service.prepared(subjectContext);
        var event = ArgumentCaptor.forClass(PrivacyAccessEvent.class);
        verify(events).publishEvent(event.capture());
        assertThat(event.getValue().subjectId()).isEqualTo("USRCNFRM_00000000002");
        assertThat(event.getValue().userId()).isEqualTo("auditor");
        assertThat(event.getValue().clientIp()).isEqualTo("10.0.0.9");
        assertThat(event.getValue().serviceName()).isEqualTo("UserApiController#getUser");
    }

    @Test
    void attemptFailureStopsWithoutPublishingPrivacyProjection() {
        when(repository.saveAndFlush(any())).thenThrow(new IllegalStateException("db unavailable"));
        assertThatThrownBy(() -> service.attempted(context)).isInstanceOf(BusinessException.class);
        verifyNoInteractions(events);
    }

    @Test
    void persistenceFailureLogsItsKindWithoutTheRowContents() {
        // 원인을 남기지 않으면 운영자는 503 만 본다. 예외 문구에는 저장하려던 행이 실릴 수 있어 종류와 SQLSTATE 만 남긴다.
        var logger = (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(SensitiveAuditService.class);
        var appender = new ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>();
        appender.start();
        logger.addAppender(appender);
        try {
            when(repository.saveAndFlush(any()))
                    .thenThrow(new org.springframework.dao.DataIntegrityViolationException("could not execute statement",
                            new java.sql.SQLException("Failing row contains (login, 127.0.0.1)", "23514")))
                    // 연결 장애 — SQLSTATE 는 JDBC 예외에 있고 가장 안쪽 원인은 입출력 예외다.
                    .thenThrow(new org.springframework.dao.DataAccessResourceFailureException("connection lost",
                            new java.sql.SQLException("An I/O error occurred", "08006", new java.io.IOException("reset by 127.0.0.1"))));
            assertThatThrownBy(() -> service.attempted(context)).isInstanceOf(BusinessException.class);
            assertThatThrownBy(() -> service.attempted(context)).isInstanceOf(BusinessException.class);
            when(repository.saveAllAndFlush(any())).thenThrow(new IllegalStateException("pool exhausted for login"));
            assertThatThrownBy(() -> service.recordDenied(context, 403)).isInstanceOf(BusinessException.class);
        } finally {
            logger.detachAppender(appender);
        }
        assertThat(appender.list).extracting(ch.qos.logback.classic.spi.ILoggingEvent::getFormattedMessage)
                .hasSize(3)
                .allSatisfy(line -> assertThat(line).contains("UserApiController#read").doesNotContain("login", "127.0.0.1"))
                .satisfiesExactly(
                        line -> assertThat(line).contains("DataIntegrityViolationException", "java.sql.SQLException", "sqlState=23514"),
                        line -> assertThat(line).contains("rootCause=java.io.IOException", "sqlState=08006"),
                        line -> assertThat(line).contains("rootCause=java.lang.IllegalStateException", "sqlState=-"));
        // 예외 객체를 로거에 넘기면 스택에 예외 문구(행 내용)가 실린다.
        assertThat(appender.list).allSatisfy(event -> {
            assertThat(event.getLevel()).isEqualTo(ch.qos.logback.classic.Level.ERROR);
            assertThat(event.getThrowableProxy()).isNull();
        });
    }

    @Test
    void projectionFailurePropagatesToCallerBeforeResponse() {
        doThrow(new IllegalStateException("projection unavailable")).when(events).publishEvent(any(PrivacyAccessEvent.class));
        assertThatThrownBy(() -> service.prepared(context)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void httpCompletionCannotImpersonateCommittedMutation() {
        assertThatThrownBy(() -> service.completed(context, SensitiveAuditPort.Outcome.COMMITTED, 200)).isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(repository);
    }

    @Test
    void recoveryReferenceRejectsPersonalFreeTextBeforePersistence() {
        assertThatThrownBy(() -> service.recordMfaRecovery("target", "person@example.com")).isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(repository);
    }

    @Test
    void caseReferenceRejectsFreeTextReasonsBeforePersistence() {
        // 파기 같은 업무 커밋은 처리 근거 번호만 남긴다 — 사유 본문(개인정보가 담길 수 있다)은 감사에 싣지 않는다(ADR-0042).
        assertThatThrownBy(() -> service.recordReferencedMutation("CMS_PAGE_PURGE", "1", "주민번호 노출 사고"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.recordReferencedMutation("CMS_PAGE_PURGE", "1", null))
                .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(repository);
    }

    @Test
    void caseReferenceIsKeptInTheCommittedSnapshot() {
        service.recordReferencedMutation("CMS_PAGE_PURGE", "1", "INC-2026.001");
        var saved = ArgumentCaptor.forClass(SensitiveAuditLog.class);
        org.mockito.Mockito.verify(repository).saveAndFlush(saved.capture());
        assertThat(saved.getValue().getJobNm()).isEqualTo("CMS_PAGE_PURGE");
        assertThat(saved.getValue().getPrcsSttsNm()).isEqualTo("COMMITTED");
        assertThat(saved.getValue().getAdtCn()).contains("reference=INC-2026.001").contains("\"targetId\":\"1\"");
    }

    @Test
    @SuppressWarnings("unchecked")
    void recordDeniedWritesAttemptedAndDeniedInSingleBatchWithoutProjection() {
        service.recordDenied(context, 403);
        ArgumentCaptor<java.util.List<SensitiveAuditLog>> batchCaptor = ArgumentCaptor.forClass(java.util.List.class);
        verify(repository, times(1)).saveAllAndFlush(batchCaptor.capture());
        verify(repository, never()).saveAndFlush(any());
        verifyNoInteractions(events);

        java.util.List<SensitiveAuditLog> rows = batchCaptor.getValue();
        assertThat(rows).hasSize(2);
        assertThat(rows).extracting(SensitiveAuditLog::getPrcsSttsNm).containsExactly("ATTEMPTED", "DENIED");
        assertThat(rows).extracting(SensitiveAuditLog::getDmndIdntfr).containsOnly("request-test");
        assertThat(rows.get(0).getAdtCn()).doesNotContain("\"httpStatus\":403");
        assertThat(rows.get(1).getAdtCn()).contains("\"httpStatus\":403");
    }

    @Test
    void recordDeniedAllows401RejectsNonDenialAndWrapsPersistenceFailure() {
        service.recordDenied(context, 401);
        verify(repository, times(1)).saveAllAndFlush(any());

        reset(repository);
        assertThatThrownBy(() -> service.recordDenied(context, 200)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.recordDenied(context, 500)).isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(repository);

        when(repository.saveAllAndFlush(any())).thenThrow(new IllegalStateException("db down"));
        assertThatThrownBy(() -> service.recordDenied(context, 403)).isInstanceOf(BusinessException.class);
    }

    @Test
    void recordDeniedUsesRequiresNewPropagationForOuterRollbackIndependence() throws NoSuchMethodException {
        var method = SensitiveAuditService.class.getMethod("recordDenied", SensitiveAuditPort.Context.class, int.class);
        var tx = method.getAnnotation(org.springframework.transaction.annotation.Transactional.class);
        assertThat(tx).isNotNull();
        assertThat(tx.propagation()).isEqualTo(org.springframework.transaction.annotation.Propagation.REQUIRES_NEW);
    }
}
