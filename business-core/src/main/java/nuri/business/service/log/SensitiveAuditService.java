package nuri.business.service.log;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.log.SensitiveAuditLog;
import nuri.business.domain.log.SensitiveAuditLogRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.event.PrivacyAccessEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import tools.jackson.databind.ObjectMapper;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class SensitiveAuditService implements SensitiveAuditPort {
    private final SensitiveAuditLogRepository repository;
    private final ApplicationEventPublisher events;
    private final ObjectMapper objectMapper;

    private record Snapshot(int version, String actorEsntlId, String clientIp, String targetId,
                            String description, Integer httpStatus) {}

    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void attempted(Context context) { persist(context, Outcome.ATTEMPTED, null); }

    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void prepared(Context context) {
        persist(context, Outcome.PREPARED, null);
        // The legacy privacy screen is a projection of an authorized response preparation, not proof of client receipt.
        // 한 사람을 대상으로 한 응답은 감사 경계가 대상 좌표(targetId)에 정보주체의 esntlId 를 싣는다(PrivacySubject).
        events.publishEvent(new PrivacyAccessEvent("[PREPARED] " + context.description(), context.operation(),
                context.actorLoginId(), context.clientIp(), LocalDateTime.now(), context.targetId(), context.download()));
    }

    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void completed(Context context, Outcome outcome, int httpStatus) {
        if (outcome == Outcome.ATTEMPTED || outcome == Outcome.PREPARED || outcome == Outcome.COMMITTED) {
            throw new IllegalArgumentException("Not an HTTP completion outcome");
        }
        persist(context, outcome, httpStatus);
    }

    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void recordDenied(Context context, int httpStatus) {
        if (httpStatus != 401 && httpStatus != 403) {
            throw new IllegalArgumentException("Not a security denial HTTP status");
        }
        try {
            LocalDateTime now = LocalDateTime.now();
            repository.saveAllAndFlush(List.of(
                    buildLog(context, Outcome.ATTEMPTED, null, now),
                    buildLog(context, Outcome.DENIED, httpStatus, now)));
        } catch (RuntimeException error) {
            throw auditUnavailable(context, error);
        }
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordMutation(String operation, String targetId) {
        recordCommitted(operation, targetId, "민감 작업");
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordMfaRecovery(String targetId, String verificationReference) {
        if (verificationReference == null || !verificationReference.matches(CASE_REFERENCE)) {
            throw new IllegalArgumentException("Invalid verification reference");
        }
        recordCommitted("MFA_RECOVERY_APPROVAL", targetId, "verificationReference=" + verificationReference);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordReferencedMutation(String operation, String targetId, String reference) {
        if (reference == null || !reference.matches(CASE_REFERENCE)) {
            throw new IllegalArgumentException("Invalid case reference");
        }
        recordCommitted(operation, targetId, "reference=" + reference);
    }

    /** 처리 근거 번호(민원·사고 접수 번호 등). 자유 서술을 감사에 싣지 않도록 모양을 좁힌다. */
    private static final String CASE_REFERENCE = "[A-Za-z0-9][A-Za-z0-9._-]{0,199}";

    private void recordCommitted(String operation, String targetId, String description) {
        Context request = null;
        if (RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attributes
                && attributes.getRequest().getAttribute(REQUEST_ATTRIBUTE) instanceof Context captured) request = captured;
        Context mutation = new Context(request == null ? UUID.randomUUID().toString() : request.requestId(), operation,
                SecurityUtil.getCurrentLoginId().orElse("ANONYMOUS"), SecurityUtil.getCurrentEsntlId().orElse(null),
                request == null ? null : request.clientIp(), description, targetId);
        persist(mutation, Outcome.COMMITTED, null);
    }

    private void persist(Context context, Outcome outcome, Integer status) {
        try {
            repository.saveAndFlush(buildLog(context, outcome, status, LocalDateTime.now()));
        } catch (RuntimeException error) {
            throw auditUnavailable(context, error);
        }
    }

    /**
     * 감사 기록을 남기지 못하면 민감 작업을 멈춘다(503). 원인을 남기지 않으면 운영자가 DB 장애인지 기록 한도 초과인지 가르지 못한다.
     * 예외 문구에는 저장하려던 행(행위자·IP·대상)이 실릴 수 있어 예외 종류와 SQLSTATE 만 남긴다.
     */
    private static BusinessException auditUnavailable(Context context, RuntimeException error) {
        log.error("Sensitive audit record could not be saved: operation={}, error={}, rootCause={}, sqlState={}",
                context.operation(), error.getClass().getName(),
                NestedExceptionUtils.getMostSpecificCause(error).getClass().getName(), sqlState(error));
        return new BusinessException(CommonErrorCode.SERVER_OVERLOAD, "감사 기록을 저장할 수 없어 민감 작업을 중단했습니다.");
    }

    /** 원인 사슬에서 처음 만나는 SQLSTATE. 연결 장애는 JDBC 예외 아래에 입출력 예외가 붙어, 가장 안쪽 원인만 보면 놓친다. */
    private static String sqlState(Throwable error) {
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Throwable cause = error; cause != null && seen.add(cause); cause = cause.getCause()) {
            if (cause instanceof SQLException sql && sql.getSQLState() != null) {
                return sql.getSQLState();
            }
        }
        return "-";
    }

    private SensitiveAuditLog buildLog(Context context, Outcome outcome, Integer status, LocalDateTime occurredAt) {
        String snapshot = objectMapper.writeValueAsString(new Snapshot(1, context.actorEsntlId(), context.clientIp(),
                context.targetId(), context.description(), status));
        if (snapshot.length() > 4000 || context.operation().length() > 100 || context.requestId().length() > 50) {
            throw new IllegalArgumentException("Audit metadata exceeds reviewed bounds");
        }
        return SensitiveAuditLog.create(context.requestId(), outcome.name(), context.operation(),
                snapshot, context.actorLoginId(), occurredAt);
    }
}
