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

    /**
     * 최신순 목록. 상태를 주면 그 상태만 본다 — 성공 행이 쌓여도 관리자 홈의 '실패한 후속 작업'에서 실패만 연다.
     *
     * @param status 처리 상태({@link #STATUSES}). 비우면 전체
     */
    public Page<Status> getJobs(int page, int size, String status) {
        SecurityUtil.assertPermission("DWORK_READ");
        if (page < 0 || size < 1 || size > 100) throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        PageRequest request = PageRequest.of(page, size, Sort.by(Sort.Direction.DESC, "jobSn"));
        if (status == null || status.isBlank()) return repository.findAll(request).map(Status::from);
        String normalized = status.trim().toUpperCase(Locale.ROOT);
        if (!STATUSES.contains(normalized)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "알 수 없는 처리 상태입니다: " + status);
        }
        return repository.findByPrcsSttsNm(normalized, request).map(Status::from);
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
