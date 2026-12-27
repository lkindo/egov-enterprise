package nuri.business.service.system.job;

import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.system.job.DurableJob;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.job.DurableWorkHandler;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Operators see delivery state, never the payload. Retrying is explicit and audited. */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DurableJobAdministrationService {
    private final DurableJobRepository repository;
    private final SensitiveAuditPort audit;
    private final List<DurableWorkHandler> handlers;

    /** 처리 상태 어휘 — 이 밖의 값으로 거르면 조용히 0건이 되므로 400 으로 알린다. */
    static final Set<String> STATUSES = Set.of("PENDING", "RETRY", "RUNNING", "SUCCEEDED", "FAILED");

    /** 작업 유형 어휘 — 등록된 핸들러 또는 알려진 기본 유형 외에는 조용히 0건으로 두지 않고 400 으로 거부한다. */
    static final Set<String> KNOWN_TYPES = Set.of(
            "FILE_DELETE",
            "NOTIFICATION_DELIVERY",
            "MAIL_DELIVERY",
            "SMS_DELIVERY",
            "SMS_EXHAUSTION_NOTICE",
            "SANCTION_EXTERNAL_NOTIFICATION");

    /**
     * 최신순 목록. 상태를 주면 그 상태만 본다 — 성공 행이 쌓여도 관리자 홈의 '실패한 후속 작업'에서 실패만 연다.
     *
     * @param status 처리 상태({@link #STATUSES}). 비우면 전체
     */
    public Page<Status> getJobs(int page, int size, String status) {
        return getJobs(page, size, status, null);
    }

    /**
     * 최신순 목록. 상태와 작업 유형을 조합해 거를 수 있다.
     *
     * @param status 처리 상태({@link #STATUSES}). 비우면 전체
     * @param type 작업 유형({@link #KNOWN_TYPES} 또는 등록된 핸들러 유형). 비우면 전체
     */
    public Page<Status> getJobs(int page, int size, String status, String type) {
        SecurityUtil.assertPermission("DWORK_READ");
        if (page < 0 || size < 1 || size > 100) throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        PageRequest request = PageRequest.of(page, size, Sort.by(Sort.Direction.DESC, "jobSn"));
        String normalizedStatus = normalizeStatus(status);
        String normalizedType = normalizeType(type);
        if (normalizedStatus == null && normalizedType == null) {
            return repository.findAll(request).map(Status::from);
        }
        if (normalizedStatus != null && normalizedType != null) {
            return repository.findByPrcsSttsNmAndJobSeNm(normalizedStatus, normalizedType, request).map(Status::from);
        }
        if (normalizedStatus != null) {
            return repository.findByPrcsSttsNm(normalizedStatus, request).map(Status::from);
        }
        return repository.findByJobSeNm(normalizedType, request).map(Status::from);
    }

    private static String normalizeStatus(String status) {
        if (status == null || status.isBlank()) {
            return null;
        }
        String normalized = status.trim().toUpperCase(Locale.ROOT);
        if (!STATUSES.contains(normalized)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "알 수 없는 처리 상태입니다: " + status);
        }
        return normalized;
    }

    private String normalizeType(String type) {
        if (type == null || type.isBlank()) {
            return null;
        }
        String normalized = type.trim().toUpperCase(Locale.ROOT);
        boolean registeredHandler = handlers != null
                && handlers.stream().anyMatch(handler -> normalized.equals(handler.type()));
        if (!KNOWN_TYPES.contains(normalized) && !registeredHandler) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "알 수 없는 작업 유형입니다: " + type);
        }
        return normalized;
    }

    @Transactional
    public void retry(BigInteger jobSn) {
        SecurityUtil.assertPermission("DWORK_RETRY");
        DurableJob job = repository.findLocked(jobSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        if (!job.retryable()) throw new BusinessException(CommonErrorCode.INVALID_STATE);
        handlers.stream().filter(handler -> handler.type().equals(job.getJobSeNm())).findFirst()
                .ifPresent(handler -> handler.onRetry(job.work()));
        job.retry(ServiceTime.now());
        audit.recordMutation("DURABLE_WORK_RETRY", jobSn.toString());
    }

    /** {@code retryable} is the same server judgement as {@link #retry}; the screen never infers it from status. */
    public record Status(String id, String type, String status, int attempts, LocalDateTime availableAt,
                         LocalDateTime completedAt, boolean retryable) {
        static Status from(DurableJob job) {
            return new Status(job.getJobSn().toString(), job.getJobSeNm(), job.getPrcsSttsNm(),
                    job.getRtryNmtm().intValueExact(), job.getJobPrnmntDt(), job.getJobCmptnDt(), job.retryable());
        }
    }
}
