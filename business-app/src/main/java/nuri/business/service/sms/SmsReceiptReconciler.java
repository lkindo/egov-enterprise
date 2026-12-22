package nuri.business.service.sms;

import java.util.Objects;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** Runs receipt reconciliation synchronously under the cluster lock so the lock stays held until execution finishes. */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.sms.provider", havingValue = "sens")
public class SmsReceiptReconciler {
    static final String LOCK_NAME = "sms-receipt-reconcile";

    private final SmsAsyncProcessor processor;
    private final DistributedSchedulerLock schedulerLock;

    @Autowired
    public SmsReceiptReconciler(SmsAsyncProcessor processor, DistributedSchedulerLock schedulerLock) {
        this.processor = Objects.requireNonNull(processor, "processor");
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
    }

    public SmsReceiptReconciler(SmsAsyncProcessor processor) {
        this(processor, DistributedSchedulerLock.inJvmOnly());
    }

    @Scheduled(fixedDelayString = "${nuri.sms.receipts.interval-ms:30000}",
            initialDelayString = "${nuri.sms.receipts.initial-delay-ms:30000}")
    public void reconcile() {
        try {
            schedulerLock.runExclusive(LOCK_NAME, lease -> processor.reconcilePendingNow(lease::isHeld));
        } catch (RuntimeException failure) {
            log.warn("SMS receipt reconciliation deferred: errorType={}", failure.getClass().getSimpleName());
        }
    }
}
