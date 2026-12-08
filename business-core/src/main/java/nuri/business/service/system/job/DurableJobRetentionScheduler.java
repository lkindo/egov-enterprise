package nuri.business.service.system.job;

import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.system.job.DurableJob;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.foundation.core.job.DurableJobRetentionCleanupHook;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 완료된 내구성 작업({@code tb_sys_job}, {@code prcs_stts_nm='SUCCEEDED'}) 보존·정리 스케줄러.
 *
 * <p>완료 이력은 재발행 중복 방지 근거이기도 하므로 기본 비활성({@code nuri.durable-work.retention.enabled=false})이며,
 * 활성화 시에도 보존일수({@code days}) 미만 또는 {@value #MIN_DAYS}일 미만 설정에서는 삭제하지 않는다.
 * {@code FAILED}·{@code PENDING}·{@code RETRY}·{@code RUNNING} 상태는 대상에서 제외하며,
 * 외부 저장소 영수증 정리 훅이 연결된 작업 유형은 잠긴 트랜잭션 안에서 영수증 회수가 확인된 행만 삭제한다.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.durable-work.retention.enabled", havingValue = "true")
public class DurableJobRetentionScheduler {
    static final String LOCK_NAME = "durable-job-retention";
    /** 이 미만의 보존일은 미설정·오설정으로 본다 — 삭제하지 않는다. */
    static final int MIN_DAYS = 1;
    static final int BATCH_SIZE = 100;
    static final int MAX_BATCHES_PER_RUN = 100;
    static final long MAX_EXAMINED_PER_RUN = (long) BATCH_SIZE * MAX_BATCHES_PER_RUN;
    private static final Pattern CANONICAL_UUID_PATTERN = Pattern.compile(
            "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    private final DurableJobRepository durableJobRepository;
    private final TransactionTemplate transactionTemplate;
    private final DistributedSchedulerLock schedulerLock;
    private final List<DurableJobRetentionCleanupHook> cleanupHooks;
    private final Supplier<LocalDateTime> nowSupplier;
    private final AtomicReference<BigInteger> resumeAfterJobSn = new AtomicReference<>();
    private final int retentionDays;

    @Autowired
    public DurableJobRetentionScheduler(
            DurableJobRepository durableJobRepository,
            PlatformTransactionManager transactionManager,
            @Value("${nuri.durable-work.retention.days:30}") int retentionDays,
            DistributedSchedulerLock schedulerLock,
            List<DurableJobRetentionCleanupHook> cleanupHooks) {
        this(durableJobRepository, transactionManager, retentionDays, schedulerLock, cleanupHooks, ServiceTime::now);
    }

    public DurableJobRetentionScheduler(
            DurableJobRepository durableJobRepository,
            PlatformTransactionManager transactionManager,
            int retentionDays,
            DistributedSchedulerLock schedulerLock) {
        this(durableJobRepository, transactionManager, retentionDays, schedulerLock, List.of(), ServiceTime::now);
    }

    public DurableJobRetentionScheduler(
            DurableJobRepository durableJobRepository,
            PlatformTransactionManager transactionManager,
            int retentionDays) {
        this(durableJobRepository, transactionManager, retentionDays,
                DistributedSchedulerLock.inJvmOnly(), List.of(), ServiceTime::now);
    }

    DurableJobRetentionScheduler(
            DurableJobRepository durableJobRepository,
            PlatformTransactionManager transactionManager,
            int retentionDays,
            DistributedSchedulerLock schedulerLock,
            List<DurableJobRetentionCleanupHook> cleanupHooks,
            Supplier<LocalDateTime> nowSupplier) {
        this.durableJobRepository = Objects.requireNonNull(durableJobRepository, "durableJobRepository");
        this.transactionTemplate = new TransactionTemplate(
                Objects.requireNonNull(transactionManager, "transactionManager"));
        // 배치마다 독립 트랜잭션 경계로 커밋해 장시간 잠금 누적과 부분 장애 전파를 막는다.
        this.transactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.retentionDays = retentionDays;
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
        this.cleanupHooks = List.copyOf(Objects.requireNonNull(cleanupHooks, "cleanupHooks"));
        this.nowSupplier = Objects.requireNonNull(nowSupplier, "nowSupplier");
    }

    /**
     * 매일 05:00(Asia/Seoul) — 알림(04:30)·SMS 이력 정리(04:45) 뒤에 돈다. cron 은 {@code nuri.durable-work.retention.cron} 으로 재정의 가능.
     */
    @Scheduled(cron = "${nuri.durable-work.retention.cron:0 0 5 * * *}", zone = "Asia/Seoul")
    public int purgeSucceededJobs() {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("DurableJobRetentionScheduler must not run inside an active transaction");
        }
        if (retentionDays < MIN_DAYS) {
            log.warn("[durable-work-retention] days={} 가 {} 미만 → 완료 작업 정리를 건너뜀(전량파기 방지)",
                    retentionDays, MIN_DAYS);
            return 0;
        }
        return schedulerLock.callExclusive(LOCK_NAME, this::doPurgeSucceededJobs, () -> 0);
    }

    private int doPurgeSucceededJobs(DistributedSchedulerLock.LockLease lease) {
        if (!lease.isHeld()) {
            log.warn("[durable-work-retention] 분산 잠금 세션 상실 — 완료 작업 정리를 건너뜀");
            return 0;
        }
        LocalDateTime now = nowSupplier.get();
        LocalDateTime cutoff = now.minusDays(retentionDays);
        BigInteger savedCursor = resumeAfterJobSn.get();
        BigInteger startCursor;
        if (savedCursor != null) {
            startCursor = savedCursor.signum() <= 0 ? null : savedCursor;
        } else {
            long eligibleCount = durableJobRepository.countSucceededCompletedBefore(cutoff);
            if (eligibleCount <= 0) {
                int orphans = purgeExpiredOrphans(lease, cutoff);
                log.info("[durable-work-retention] {} 이전에 완료된 SUCCEEDED 작업 0건 정리, 보존 0건, 고아 아티팩트 {}건 정리 (days={})",
                        cutoff, orphans, retentionDays);
                return 0;
            }
            startCursor = resolveColdStartCursor(cutoff, now, eligibleCount);
        }

        BigInteger cursorJobSn = startCursor;
        boolean wrappedToStart = (startCursor == null);
        boolean completedCycle = false;
        boolean aborted = false;
        int totalDeleted = 0;
        int totalRetained = 0;

        for (int batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
            BigInteger afterJobSn = cursorJobSn;
            BigInteger upperBoundJobSn = wrappedToStart ? startCursor : null;
            BatchOutcome outcome = transactionTemplate.execute(status -> {
                if (!lease.acquireTransactionBarrier(status)) {
                    return null;
                }
                List<DurableJob> jobs = fetchBatchForUpdate(cutoff, afterJobSn, upperBoundJobSn);
                if (jobs.isEmpty()) {
                    return BatchOutcome.EMPTY;
                }

                // 작업 키가 정규 UUID 인지 먼저 확인하고, 영수증을 회수해 삭제할 행만 추린다.
                List<BigInteger> idsToDelete = new ArrayList<>(jobs.size());
                int retained = 0;
                boolean checkedLeaseAfterLastWork = false;
                for (DurableJob job : jobs) {
                    DurableWork work = toDurableWorkOrNull(job);
                    if (work == null) {
                        retained++;
                        checkedLeaseAfterLastWork = false;
                        continue;
                    }
                    List<DurableJobRetentionCleanupHook> matchingHooks;
                    try {
                        matchingHooks = matchingHooksFor(job.getJobSeNm());
                    } catch (RuntimeException failure) {
                        if (!lease.isHeld()) {
                            status.setRollbackOnly();
                            return null;
                        }
                        log.warn("[durable-work-retention] 보존 정리 훅 조회 오류로 행을 보존합니다(jobSn={}, type={})",
                                job.getJobSn(), failure.getClass().getSimpleName());
                        retained++;
                        checkedLeaseAfterLastWork = false;
                        continue;
                    }
                    if (matchingHooks.isEmpty()) {
                        if (DurableJobRetentionCleanupHook.FILE_DELETE_TYPE.equals(job.getJobSeNm())) {
                            log.warn("[durable-work-retention] {} 작업 유형의 영수증 정리 훅이 없어 행을 보존합니다.",
                                    job.getJobSeNm());
                            retained++;
                        } else {
                            idsToDelete.add(job.getJobSn());
                        }
                        checkedLeaseAfterLastWork = false;
                    } else {
                        boolean cleaned = true;
                        for (DurableJobRetentionCleanupHook hook : matchingHooks) {
                            if (!lease.isHeld()) {
                                status.setRollbackOnly();
                                return null;
                            }
                            boolean hookResult;
                            try {
                                hookResult = hook.cleanupBeforeRetentionDelete(work);
                            } catch (RuntimeException failure) {
                                if (!lease.isHeld()) {
                                    status.setRollbackOnly();
                                    return null;
                                }
                                log.warn("[durable-work-retention] 보존 정리 훅 오류로 행을 보존합니다(jobSn={}, type={})",
                                        job.getJobSn(), failure.getClass().getSimpleName());
                                cleaned = false;
                                checkedLeaseAfterLastWork = true;
                                break;
                            }
                            if (!lease.isHeld()) {
                                status.setRollbackOnly();
                                return null;
                            }
                            checkedLeaseAfterLastWork = true;
                            if (!hookResult) {
                                cleaned = false;
                                break;
                            }
                        }
                        if (cleaned) {
                            idsToDelete.add(job.getJobSn());
                        } else {
                            retained++;
                        }
                    }
                }
                if (!idsToDelete.isEmpty() && !checkedLeaseAfterLastWork && !lease.isHeld()) {
                    status.setRollbackOnly();
                    return null;
                }
                int deleted = idsToDelete.isEmpty() ? 0 : durableJobRepository.deleteSucceededByIdIn(idsToDelete);
                BigInteger lastSn = jobs.getLast().getJobSn();
                boolean reachedBoundary = jobs.size() < BATCH_SIZE
                        || (upperBoundJobSn != null && lastSn.compareTo(upperBoundJobSn) >= 0);
                return new BatchOutcome(jobs.size(), deleted, retained, lastSn, reachedBoundary);
            });
            if (outcome == null) {
                aborted = true;
                log.warn("[durable-work-retention] 분산 잠금 세션 상실 또는 배리어 확보 실패 — 남은 완료 작업 정리를 중단");
                break;
            }
            totalDeleted += outcome.deletedCount();
            totalRetained += outcome.retainedCount();
            if (outcome.reachedBoundary()) {
                if (!wrappedToStart) {
                    // 중간 창에서 끝에 닿았으면 남은 배치 예산 안에서 선두부터 순회한다.
                    cursorJobSn = null;
                    wrappedToStart = true;
                    continue;
                }
                cursorJobSn = null;
                completedCycle = true;
                break;
            }
            cursorJobSn = outcome.lastJobSn();
        }

        if (completedCycle) {
            resumeAfterJobSn.set(null);
        } else if (!aborted) {
            // 꼬리→선두 순환 직후 상한에 닿은 경우 0으로 표시해 다음 실행이 선두부터 이어 가게 한다.
            resumeAfterJobSn.set(cursorJobSn == null ? BigInteger.ZERO : cursorJobSn);
            // 한 회차 상한에 닿아 순환을 다 돌지 못했다 — 매일 닿으면 성공 행이 보존기간을 넘겨 쌓이므로 알린다.
            log.warn("[durable-work-retention] 한 회차 상한({}묶음 × {}건)에 닿았다 — 남은 완료 작업이 있으면 다음 실행에서 이어서 정리한다",
                    MAX_BATCHES_PER_RUN, BATCH_SIZE);
        } else if (cursorJobSn != null) {
            resumeAfterJobSn.set(cursorJobSn);
        }
        int totalOrphans = aborted ? 0 : purgeExpiredOrphans(lease, cutoff);
        log.info("[durable-work-retention] {} 이전에 완료된 SUCCEEDED 작업 {}건 정리, 보존 {}건, 고아 아티팩트 {}건 정리 (days={})",
                cutoff, totalDeleted, totalRetained, totalOrphans, retentionDays);
        return totalDeleted;
    }

    private int purgeExpiredOrphans(DistributedSchedulerLock.LockLease lease, LocalDateTime cutoff) {
        if (cleanupHooks.isEmpty() || !lease.isHeld()) {
            return 0;
        }
        int totalPurged = 0;
        for (DurableJobRetentionCleanupHook hook : cleanupHooks) {
            if (!lease.isHeld()) {
                log.warn("[durable-work-retention] 분산 잠금 세션 상실 — 고아 아티팩트 정리를 중단");
                break;
            }
            try {
                totalPurged += Math.max(0, hook.purgeExpiredOrphans(cutoff, lease::isHeld));
            } catch (RuntimeException failure) {
                log.warn("[durable-work-retention] 고아 아티팩트 정리 훅 오류(type={})",
                        failure.getClass().getSimpleName());
            }
        }
        return totalPurged;
    }

    private List<DurableJob> fetchBatchForUpdate(
            LocalDateTime cutoff, BigInteger afterJobSn, BigInteger upperBoundJobSn) {
        Limit limit = Limit.of(BATCH_SIZE);
        if (upperBoundJobSn != null) {
            return afterJobSn == null
                    ? durableJobRepository.findFirstSucceededBatchCompletedBeforeUpToForUpdate(
                            cutoff, upperBoundJobSn, limit)
                    : durableJobRepository.findNextSucceededBatchCompletedBeforeUpToForUpdate(
                            cutoff, afterJobSn, upperBoundJobSn, limit);
        }
        return afterJobSn == null
                ? durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(cutoff, limit)
                : durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(cutoff, afterJobSn, limit);
    }

    private BigInteger resolveColdStartCursor(LocalDateTime cutoff, LocalDateTime now, long eligibleCount) {
        if (eligibleCount <= MAX_EXAMINED_PER_RUN) {
            return null;
        }
        long windowCount = ((eligibleCount - 1L) / MAX_EXAMINED_PER_RUN) + 1L;
        long windowIndex = Math.floorMod(now.toLocalDate().toEpochDay(), windowCount);
        if (windowIndex == 0L) {
            return null;
        }
        long skipRows = windowIndex * MAX_EXAMINED_PER_RUN;
        int anchorOffset = (int) Math.min(skipRows - 1L, Integer.MAX_VALUE);
        List<BigInteger> anchors = durableJobRepository.findSucceededJobSnsCompletedBefore(
                cutoff, PageRequest.of(anchorOffset, 1));
        return anchors.isEmpty() ? null : anchors.getFirst();
    }

    private List<DurableJobRetentionCleanupHook> matchingHooksFor(String jobType) {
        if (cleanupHooks.isEmpty()) {
            return List.of();
        }
        List<DurableJobRetentionCleanupHook> matches = new ArrayList<>(1);
        for (DurableJobRetentionCleanupHook hook : cleanupHooks) {
            if (hook.supports(jobType)) {
                matches.add(hook);
            }
        }
        return matches;
    }

    private static DurableWork toDurableWorkOrNull(DurableJob job) {
        String rawKey = job.getJobMngNo();
        if (rawKey == null || !CANONICAL_UUID_PATTERN.matcher(rawKey).matches()) {
            log.warn("[durable-work-retention] 잘못된 작업 키 형식(jobSn={}, type={}) — 행을 보존하고 건너뜁니다.",
                    job.getJobSn(), job.getJobSeNm());
            return null;
        }
        try {
            return job.work();
        } catch (IllegalArgumentException invalidWork) {
            log.warn("[durable-work-retention] 잘못된 작업 유형/내용(jobSn={}, type={}) — 행을 보존하고 건너뜁니다.",
                    job.getJobSn(), job.getJobSeNm());
            return null;
        }
    }

    private record BatchOutcome(
            int examinedCount,
            int deletedCount,
            int retainedCount,
            BigInteger lastJobSn,
            boolean reachedBoundary) {
        static final BatchOutcome EMPTY = new BatchOutcome(0, 0, 0, null, true);
    }
}
