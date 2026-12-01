package nuri.business.service.log;

import nuri.business.domain.log.LogRetentionBatch;
import nuri.business.domain.log.LoginLogRepository;
import nuri.business.domain.log.PrivacyLogRepository;
import nuri.business.domain.log.SensitiveAuditLogRepository;
import nuri.business.domain.log.SysLogRepository;
import nuri.business.domain.log.UserLogRepository;
import nuri.business.domain.log.WebLogRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.function.IntUnaryOperator;
import java.util.function.Supplier;

/**
 * 로그 보존기간 만료 정리 배치.
 *
 * <p><b>접속기록</b>(web/sys/login)은 개인정보 보호법상 삭제 자유보다 <b>보존 의무</b>(개인정보의 안전성
 * 확보조치 기준 제8조: 접속기록 최소 1년, 고유식별정보 처리 등은 2년)가 우선한다. 따라서 만료 <b>이전</b>
 * 데이터만 파기하며(PIPA 제21조 파기 원칙 소명), <b>월수가 법정 최저({@value #LEGAL_MIN_MONTHS}) 미만이면
 * 해당 테이블 삭제를 건너뛴다</b>. 이는 {@code enabled=true} 인데 월수 미설정(기본 0)/오설정(음수)으로
 * cutoff 가 '오늘'이 되어 <b>접속기록 전량이 파기되는 사고</b>(또는 설정 탈취 공격)를 코드 레벨에서 차단한다.
 *
     * <p>{@code nuri.log.retention.enabled=true}일 때 실행한다. 제품 application.yml 기본값은 true이며
     * test profile은 false다. 테이블별 보존월은 {@code nuri.log.retention.{web,sys,login,user,privacy,sensitive}-months}.
 * (사용자 삭제 시 tb_user_log 는 즉시 정리되므로 user 보존은 잔여 백스톱이다.)
 *
 * <p>정책 문서: {@code docs/04-operations/log-retention-policy.md}.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.log.retention.enabled", havingValue = "true")
public class LogRetentionScheduler {

    static final String LOCK_NAME = "log-retention";
    /** 접속기록 법정 최소 보존월(안전성 확보조치 기준 제8조 기본 1년). 이 미만 설정은 삭제하지 않는다. */
    static final int LEGAL_MIN_MONTHS = 12;
    /** D13 승인 민감 작업 감사 원장 최소 보존월(2년). */
    static final int SENSITIVE_MIN_MONTHS = 24;
    static final int BATCH_SIZE = LogRetentionBatch.MAX_BATCH_SIZE;
    /**
     * 테이블당 한 회차의 기본 청크 상한(최대 100만 건). 상한은 한 회차의 실행 시간을 묶어 두려는 것이고, 하루 유입이 이 양을
     * 넘으면 밀린 양이 계속 늘어 보존기간이 지난 로그를 지체 없이 파기하지 못한다. 그래서 운영에서
     * {@code nuri.log.retention.max-batches-per-run} 으로 올릴 수 있게 하고, 상한에 닿으면 WARN 으로 알린다.
     */
    static final int MAX_BATCHES_PER_RUN = 1_000;

    private record RetentionTarget(String table, int months, int minMonths, Supplier<IntUnaryOperator> deleterFactory) { }

    private final WebLogRepository webLogRepository;
    private final SysLogRepository sysLogRepository;
    private final LoginLogRepository loginLogRepository;
    private final UserLogRepository userLogRepository;
    /**
     * [2026-09-02] 개인정보 접근 로그를 파기 대상에 편입한다.
     *
     * <p>종전에는 이 테이블만 스케줄러 밖이었다. 조회 서비스 javadoc 이 "삭제는 보존기간 정책이
     * 담당한다" 고 적어 두었지만 실제 경로는 없었고, 같은 날 리스너가 기록을 시작했으므로
     * 파기 없이는 접근 증적이 무한히 쌓인다. 개인정보 접속기록은 법정 <b>최저</b> 보존기간이
     * 있으므로 {@link #purge} 의 하한 가드가 그대로 적용된다 — 짧게 설정해 전량파기하는 경로는 막힌다.
     */
    private final PrivacyLogRepository privacyLogRepository;
    private final SensitiveAuditLogRepository sensitiveAuditLogRepository;
    private final TransactionTemplate transactionTemplate;
    private final DistributedSchedulerLock schedulerLock;
    private final int batchSize;
    private final int maxBatchesPerRun;
    private final Supplier<LocalDateTime> nowSupplier;

    @Autowired
    public LogRetentionScheduler(
            WebLogRepository webLogRepository,
            SysLogRepository sysLogRepository,
            LoginLogRepository loginLogRepository,
            UserLogRepository userLogRepository,
            PrivacyLogRepository privacyLogRepository,
            SensitiveAuditLogRepository sensitiveAuditLogRepository,
            PlatformTransactionManager transactionManager,
            DistributedSchedulerLock schedulerLock,
            @Value("${nuri.log.retention.max-batches-per-run:" + MAX_BATCHES_PER_RUN + "}") int maxBatchesPerRun) {
        this(webLogRepository, sysLogRepository, loginLogRepository, userLogRepository,
                privacyLogRepository, sensitiveAuditLogRepository, transactionManager, schedulerLock,
                BATCH_SIZE, maxBatchesPerRun, ServiceTime::now);
    }

    LogRetentionScheduler(
            WebLogRepository webLogRepository,
            SysLogRepository sysLogRepository,
            LoginLogRepository loginLogRepository,
            UserLogRepository userLogRepository,
            PrivacyLogRepository privacyLogRepository,
            SensitiveAuditLogRepository sensitiveAuditLogRepository,
            PlatformTransactionManager transactionManager,
            DistributedSchedulerLock schedulerLock,
            int batchSize,
            int maxBatchesPerRun,
            Supplier<LocalDateTime> nowSupplier) {
        if (batchSize <= 0 || batchSize > BATCH_SIZE) {
            throw new IllegalArgumentException("batchSize must be between 1 and " + BATCH_SIZE);
        }
        if (maxBatchesPerRun <= 0) {
            throw new IllegalArgumentException("maxBatchesPerRun must be positive");
        }
        this.webLogRepository = Objects.requireNonNull(webLogRepository, "webLogRepository");
        this.sysLogRepository = Objects.requireNonNull(sysLogRepository, "sysLogRepository");
        this.loginLogRepository = Objects.requireNonNull(loginLogRepository, "loginLogRepository");
        this.userLogRepository = Objects.requireNonNull(userLogRepository, "userLogRepository");
        this.privacyLogRepository = Objects.requireNonNull(privacyLogRepository, "privacyLogRepository");
        this.sensitiveAuditLogRepository = Objects.requireNonNull(sensitiveAuditLogRepository, "sensitiveAuditLogRepository");
        this.transactionTemplate = new TransactionTemplate(
                Objects.requireNonNull(transactionManager, "transactionManager"));
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
        this.nowSupplier = Objects.requireNonNull(nowSupplier, "nowSupplier");
    }

    @Value("${nuri.log.retention.sensitive-months:24}")
    private int sensitiveMonths;

    @Value("${nuri.log.retention.web-months:0}")
    private int webMonths;
    @Value("${nuri.log.retention.sys-months:0}")
    private int sysMonths;
    @Value("${nuri.log.retention.login-months:0}")
    private int loginMonths;
    @Value("${nuri.log.retention.privacy-months:0}")
    private int privacyMonths;

    @Value("${nuri.log.retention.user-months:0}")
    private int userMonths;

    /**
     * 매일 04:00(Asia/Seoul) 만료 로그 정리. cron 은 {@code nuri.log.retention.cron} 으로 재정의 가능.
     * 각 저장소의 청크({@value #BATCH_SIZE}건)를 독립 트랜잭션으로 커밋하고, 실패는 모든 대상 처리 뒤 스케줄러에 전달한다.
     */
    @Scheduled(cron = "${nuri.log.retention.cron:0 0 4 * * *}", zone = "Asia/Seoul")
    public void purgeExpiredLogs() {
        schedulerLock.runExclusive(LOCK_NAME, this::doPurgeExpiredLogs);
    }

    private void doPurgeExpiredLogs(DistributedSchedulerLock.LockLease lease) {
        LocalDateTime now = nowSupplier.get();
        LocalDate today = now.toLocalDate();
        log.info("[log-retention] 만료 로그 정리 시작 (web={}m sys={}m login={}m user={}m privacy={}m sensitive={}m)",
                webMonths, sysMonths, loginMonths, userMonths, privacyMonths, sensitiveMonths);
        List<RuntimeException> failures = new ArrayList<>();
        List<RetentionTarget> targets = List.of(
                new RetentionTarget("web_log", webMonths, LEGAL_MIN_MONTHS, () -> {
                    String cutoffYmd = today.minusMonths(webMonths).format(DateTimeFormatter.BASIC_ISO_DATE);
                    return size -> webLogRepository.deleteExpiredBatch(cutoffYmd, size);
                }),
                new RetentionTarget("sys_log", sysMonths, LEGAL_MIN_MONTHS, () -> {
                    String cutoffYmd = today.minusMonths(sysMonths).format(DateTimeFormatter.BASIC_ISO_DATE);
                    return size -> sysLogRepository.deleteExpiredBatch(cutoffYmd, size);
                }),
                new RetentionTarget("login_log", loginMonths, LEGAL_MIN_MONTHS, () -> {
                    LocalDateTime cutoff = today.minusMonths(loginMonths).atStartOfDay();
                    return size -> loginLogRepository.deleteExpiredBatch(cutoff, size);
                }),
                new RetentionTarget("user_log", userMonths, LEGAL_MIN_MONTHS, () -> {
                    String cutoffYmd = today.minusMonths(userMonths).format(DateTimeFormatter.BASIC_ISO_DATE);
                    return size -> userLogRepository.deleteExpiredBatch(cutoffYmd, size);
                }),
                new RetentionTarget("privacy_log", privacyMonths, LEGAL_MIN_MONTHS, () -> {
                    LocalDateTime cutoff = now.minusMonths(privacyMonths);
                    return size -> privacyLogRepository.deleteExpiredBatch(cutoff, size);
                }),
                new RetentionTarget("sys_adt_log", sensitiveMonths, SENSITIVE_MIN_MONTHS, () -> {
                    LocalDateTime cutoff = now.minusMonths(sensitiveMonths);
                    return size -> sensitiveAuditLogRepository.deleteExpiredBatch(cutoff, size);
                }));
        for (RetentionTarget target : targets) {
            if (target.months() < target.minMonths()) {
                log.warn("[log-retention] {} 보존월={} 이 법정 최저({}) 미만 → 삭제 건너뜀(전량파기 방지)",
                        target.table(), target.months(), target.minMonths());
                continue;
            }
            if (!runTableChunks(lease, failures, target)) {
                log.warn("[log-retention] 분산 잠금 세션 상실 또는 배리어 확보 실패 — 남은 로그 테이블 정리를 중단");
                break;
            }
        }
        if (!failures.isEmpty()) {
            var failure = new IllegalStateException("Log retention failed for " + failures.size() + " table(s)");
            failures.forEach(failure::addSuppressed);
            throw failure;
        }
    }

    private boolean runTableChunks(DistributedSchedulerLock.LockLease lease,
            List<RuntimeException> failures, RetentionTarget target) {
        IntUnaryOperator chunkDeleter;
        try {
            chunkDeleter = target.deleterFactory().get();
        } catch (RuntimeException failure) {
            log.warn("[log-retention] {} 기준시각 계산 실패", target.table(), failure);
            failures.add(failure);
            return true;
        }
        int totalDeleted = 0;
        boolean reachedBatchCap = false;
        for (int batch = 0; batch < maxBatchesPerRun; batch++) {
            Integer deleted;
            try {
                deleted = transactionTemplate.execute(status -> {
                    if (!lease.acquireTransactionBarrier(status)) {
                        return null;
                    }
                    return chunkDeleter.applyAsInt(batchSize);
                });
            } catch (RuntimeException failure) {
                log.warn("[log-retention] {} 청크 정리 실패 (커밋 {}건, batch={})",
                        target.table(), totalDeleted, batch + 1, failure);
                failures.add(failure);
                return true;
            }
            if (deleted == null) {
                log.warn("[log-retention] {} 분산 잠금 세션 상실 또는 배리어 확보 실패 — 정리 중단 (커밋 {}건)",
                        target.table(), totalDeleted);
                return false;
            }
            totalDeleted += deleted;
            if (deleted < batchSize) {
                break;
            }
            if (batch == maxBatchesPerRun - 1) {
                reachedBatchCap = true;
            }
        }
        if (reachedBatchCap) {
            log.warn("[log-retention] {} {}개월 이전 로그 {}건 정리 (회차 상한 {}묶음 도달, 잔여분이 있으면 다음 회차에서 이어 정리)"
                            + " — 매 회차 도달하면 nuri.log.retention.max-batches-per-run 을 올린다",
                    target.table(), target.months(), totalDeleted, maxBatchesPerRun);
        } else {
            log.info("[log-retention] {} {}개월 이전 로그 정리 완료 ({}건)",
                    target.table(), target.months(), totalDeleted);
        }
        return true;
    }
}
