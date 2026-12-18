package nuri.business.service.file;

import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;

@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.attachment.integrity.enabled", havingValue = "true")
public class AttachmentIntegrityScheduler {
    static final String LOCK_NAME = "attachment-integrity";

    private final AttachmentIntegrityService files;
    private final AttachmentReferenceIntegrityService references;
    private final AttachmentIntegrityReportStore store;
    private final MeterRegistry metrics;
    private final AttachmentIntegrityMetrics health;
    private final int maxItems;
    private final DistributedSchedulerLock schedulerLock;
    private final ObjectProvider<PlatformTransactionManager> transactionManagerProvider;
    private final Clock clock;

    @Autowired
    public AttachmentIntegrityScheduler(AttachmentIntegrityService files, AttachmentReferenceIntegrityService references,
            AttachmentIntegrityReportStore store, MeterRegistry metrics,
            @Value("${nuri.attachment.integrity.max-items:50000}") int maxItems, AttachmentIntegrityMetrics health,
            DistributedSchedulerLock schedulerLock,
            ObjectProvider<PlatformTransactionManager> transactionManagerProvider) {
        this(files, references, store, metrics, maxItems, health, schedulerLock, transactionManagerProvider, ServiceTime.clock());
    }

    AttachmentIntegrityScheduler(AttachmentIntegrityService files, AttachmentReferenceIntegrityService references,
            AttachmentIntegrityReportStore store, MeterRegistry metrics,
            int maxItems, AttachmentIntegrityMetrics health,
            DistributedSchedulerLock schedulerLock,
            ObjectProvider<PlatformTransactionManager> transactionManagerProvider,
            Clock clock) {
        if (maxItems < 1 || maxItems > 1_000_000) throw new IllegalArgumentException("Invalid attachment scan limit");
        this.files = files;
        this.references = references;
        this.store = store;
        this.metrics = metrics;
        this.health = health;
        this.maxItems = maxItems;
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
        this.transactionManagerProvider = transactionManagerProvider;
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    public AttachmentIntegrityScheduler(AttachmentIntegrityService files, AttachmentReferenceIntegrityService references,
            AttachmentIntegrityReportStore store, MeterRegistry metrics,
            int maxItems, AttachmentIntegrityMetrics health,
            DistributedSchedulerLock schedulerLock) {
        this(files, references, store, metrics, maxItems, health, schedulerLock, null, ServiceTime.clock());
    }

    public AttachmentIntegrityScheduler(AttachmentIntegrityService files, AttachmentReferenceIntegrityService references,
            AttachmentIntegrityReportStore store, MeterRegistry metrics, int maxItems, AttachmentIntegrityMetrics health) {
        this(files, references, store, metrics, maxItems, health, DistributedSchedulerLock.inJvmOnly(), null, ServiceTime.clock());
    }

    AttachmentIntegrityScheduler(AttachmentIntegrityService files, AttachmentReferenceIntegrityService references,
            AttachmentIntegrityReportStore store, MeterRegistry metrics, int maxItems, AttachmentIntegrityMetrics health,
            Clock clock) {
        this(files, references, store, metrics, maxItems, health, DistributedSchedulerLock.inJvmOnly(), null, clock);
    }

    public AttachmentIntegrityScheduler(AttachmentIntegrityService files, AttachmentReferenceIntegrityService references,
            AttachmentIntegrityReportStore store, MeterRegistry metrics, int maxItems) {
        this(files, references, store, metrics, maxItems, new AttachmentIntegrityMetrics(store, metrics, true));
    }

    @Scheduled(cron = "${nuri.attachment.integrity.cron:0 15 3 * * *}", zone = "Asia/Seoul")
    @Async("attachmentIntegrityExecutor")
    public void scan() {
        var published = new AtomicBoolean(false);
        boolean ran = schedulerLock.runExclusive(LOCK_NAME, lease -> published.set(doScan(lease)));
        if (!ran || !published.get()) {
            // 분산 잠금과 DB 트랜잭션을 모두 반환한 뒤 공유 저장소와 건강 지표를 동기화한다.
            health.refreshFromStore();
        }
    }

    @Scheduled(fixedDelayString = "${nuri.attachment.integrity.health-refresh-ms:60000}")
    @Async("attachmentIntegrityHealthExecutor")
    public void refreshHealth() {
        health.refreshFromStore();
    }

    private boolean doScan(DistributedSchedulerLock.LockLease lease) {
        if (!lease.isHeld()) return false;
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("startedAt", Instant.now(clock).toString());
        String outcome = "FAILED";
        boolean completed = false;
        try {
            var report = files.scanBounded(maxItems, Duration.ofSeconds(60));
            var links = references.scan(maxItems);
            summary.put("checked", report.checked());
            summary.put("missing", report.missing());
            summary.put("storedFilesChecked", report.storedFilesChecked());
            summary.put("orphanCandidates", report.orphanCandidates());
            summary.put("undecidable", report.undecidable());
            summary.put("referencesChecked", links.checked());
            summary.put("danglingReferences", links.dangling());
            summary.put("sourcesChecked", links.sourcesChecked());
            completed = links.complete() && report.undecidable() == 0;
            outcome = !completed ? "INCOMPLETE"
                    : report.missing() > 0 || links.dangling() > 0 ? "DRIFT" : "PASS";
        } catch (AttachmentIntegrityService.ScanLimitExceededException limit) {
            outcome = "INCOMPLETE";
        } catch (RuntimeException failure) {
            // Raw DB/storage exception text may contain data or connection details.
            outcome = "FAILED";
        }
        try {
            return publishOutcome(lease, summary, completed, outcome);
        } catch (RuntimeException failure) {
            // Raw DB exception text may contain host or connection details.
            log.warn("Attachment integrity scheduled scan skipped outcome persistence due to transaction failure errorType={}",
                    failure.getClass().getSimpleName());
            return false;
        }
    }

    private boolean publishOutcome(DistributedSchedulerLock.LockLease lease, Map<String, Object> summary,
            boolean completed, String initialOutcome) {
        PlatformTransactionManager txManager = transactionManagerProvider == null
                ? null : transactionManagerProvider.getIfAvailable();
        if (txManager != null) {
            TransactionTemplate tx = new TransactionTemplate(txManager);
            tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            return Boolean.TRUE.equals(tx.execute(status -> {
                if (!lease.acquireTransactionBarrier(status)) {
                    status.setRollbackOnly();
                    log.warn("Attachment integrity scheduled scan skipped report write because distributed lock barrier was rejected");
                    return false;
                }
                return persistAndRecord(lease, summary, completed, initialOutcome);
            }));
        }
        return persistAndRecord(lease, summary, completed, initialOutcome);
    }

    private boolean persistAndRecord(DistributedSchedulerLock.LockLease lease, Map<String, Object> summary,
            boolean completed, String initialOutcome) {
        if (!lease.isHeld()) {
            log.warn("Attachment integrity scheduled scan skipped report write because distributed lock lease was lost");
            return false;
        }
        String outcome = initialOutcome;
        summary.put("finishedAt", Instant.now(clock).toString());
        summary.put("outcome", outcome);
        try {
            store.save(summary, completed);
        } catch (Exception writeFailure) {
            if (!lease.isHeld()) {
                log.warn("Attachment integrity scheduled scan skipped report failure update because distributed lock lease was lost");
                return false;
            }
            outcome = "REPORT_FAILED";
        }
        health.recordOutcome(outcome);
        metrics.counter("nuri.attachment.integrity.runs", "outcome", outcome).increment();
        log.info("Attachment integrity scheduled scan outcome={}", outcome);
        return true;
    }
}
