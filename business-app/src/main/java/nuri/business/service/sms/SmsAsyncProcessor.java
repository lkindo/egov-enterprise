package nuri.business.service.sms;

import io.micrometer.core.instrument.MeterRegistry;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.sms.SmsRecipientNumber;
import nuri.business.domain.sms.SmsRecptn;
import nuri.business.domain.sms.SmsRecptnId;
import nuri.business.domain.sms.SmsRecptnRepository;
import nuri.business.service.sms.SmsGatewayResult.Reason;
import nuri.business.service.sms.SmsGatewayResult.State;
import nuri.business.service.sms.SmsReceiptState.Stage;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.util.PiiMaskUtil;
import nuri.foundation.core.util.ServiceTime;
import org.hibernate.dialect.PostgreSQLDialect;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.dao.DataAccessException;
import org.springframework.data.domain.PageRequest;
import org.springframework.retry.annotation.Backoff;
import org.springframework.retry.annotation.Recover;
import org.springframework.retry.annotation.Retryable;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.event.TransactionalEventListener;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/**
 * Claim commits before external POST. Its unknown outcome must never cause an automatic resend.
 * Receipt lookup is read-only I/O; result CAS and DB-only retries use short REQUIRES_NEW transactions.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class SmsAsyncProcessor {
    private final SmsSender smsSender;
    private final SmsRecptnRepository smsRecptnRepository;
    private final MeterRegistry meterRegistry;
    private final ApplicationEventPublisher eventPublisher;
    static final String SMS_ADMIN_PATH = "/admin/uss/ion/sms";
    private Clock clock = ServiceTime.clock();
    private SmsAsyncProcessor self;
    @PersistenceContext
    private EntityManager entityManager;

    @Autowired(required = false)
    private VendorSqlDialect vendorSql;

    @Autowired
    public void setSelf(@Lazy SmsAsyncProcessor self) {
        this.self = self;
    }

    void setClock(Clock clock) { this.clock = Objects.requireNonNull(clock); }

    /**
     * SmsDeliveryWorkHandler runs this for a committed SMS_DELIVERY job and blocks on the returned future.
     * Duplicate POSTs are stopped per recipient by claimSending, not here: sendToRecipient is public and
     * does not check which job called it.
     */
    @Async("taskExecutor")
    public CompletableFuture<Void> dispatchCommitted(Long smsTrsmSn, String senderTel, String content, String senderEsntlId) {
        dispatchRecipients(smsTrsmSn, senderTel, content, senderEsntlId);
        return CompletableFuture.completedFuture(null);
    }

    private void dispatchRecipients(Long smsTrsmSn, String senderTel, String content, String senderEsntlId) {
        List<SmsRecptn> recipients = smsRecptnRepository.findByIdSmsTrsmSn(smsTrsmSn);
        RuntimeException deferred = null;
        for (SmsRecptn recipient : recipients) {
            if (Thread.currentThread().isInterrupted()) {
                throw new CancellationException("SMS batch interrupted before the next recipient");
            }
            try {
                self.sendToRecipient(smsTrsmSn, recipient.getRcptnTelno(), senderTel, content);
            } catch (RuntimeException failure) {
                deferred = failure;
                // A DB/worker failure does not prove the provider rejected a possibly accepted POST.
                log.error("SMS dispatch remains unconfirmed: transmission={}, recipient={}, errorType={}",
                        smsTrsmSn, PiiMaskUtil.phone(recipient.getRcptnTelno()),
                        failure.getClass().getSimpleName());
            }
        }
        // A retry may finish never-claimed recipients. Already claimed recipients remain protected
        // by claimSending, including a POST whose outcome or result commit was not confirmed.
        if (deferred != null) throw deferred;
        self.notifyDeliveryFailure(smsTrsmSn, senderEsntlId);
    }

    /** Rebuild a stable summary from committed results; notice failures keep the durable job retryable. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void notifyDeliveryFailure(Long smsTrsmSn, String senderEsntlId) {
        List<SmsRecptn> recipients = smsRecptnRepository.findByIdSmsTrsmSn(smsTrsmSn);
        int failed = 0;
        for (SmsRecptn recipient : recipients) {
            var receipt = SmsReceiptState.parse(recipient.getRsltMsg());
            if (isUnclaimedPending(recipient)
                    || receipt.filter(state -> state.stage() == Stage.CLAIMED).isPresent()) {
                // Expiry alone does not settle CLAIMED: its worker may still commit a matching result CAS.
                throw new IllegalStateException("SMS recipients are not fully processed");
            }
            // GET rejections retain requestId; legacy text does not prove an initial POST rejection.
            if ("F".equals(recipient.getRsltCd()) && receipt.filter(state ->
                    state.stage() == Stage.REJECTED && state.requestId() == null).isPresent()) failed++;
        }
        if (failed == 0 || senderEsntlId == null || senderEsntlId.isBlank()) return;
        publishNotice("SMS_DELIVERY_FAILURE:", smsTrsmSn, senderEsntlId, "문자 발송 실패",
                "문자 " + recipients.size() + "건 중 " + failed + "건을 보내지 못했습니다. 문자 관리에서 수신자 결과를 확인해 주세요.");
    }

    /** No retry annotation: even an exception after acceptance cannot justify a second POST. */
    public State sendToRecipient(Long smsTrsmSn, String recipientPhone, String senderTel, String content) {
        Optional<String> claimed = self.claimSending(smsTrsmSn, recipientPhone);
        if (claimed.isEmpty()) return State.PENDING;
        SmsGatewayResult result;
        try {
            result = Objects.requireNonNull(smsSender.send(recipientPhone, content, senderTel));
        } catch (RuntimeException failure) {
            log.warn("SMS provider outcome unconfirmed: transmission={}, recipient={}, errorType={}",
                    smsTrsmSn, PiiMaskUtil.phone(recipientPhone),
                    failure.getClass().getSimpleName());
            result = SmsGatewayResult.unknown(Reason.UNCONFIRMED);
        }
        SmsReceiptState receipt = SmsReceiptState.parse(claimed.get()).orElseThrow().submitted(result, clock.millis());
        String metricResult = switch (receipt.stage()) {
            case ACCEPTED -> "pending";
            case REJECTED -> "failure";
            default -> "unknown";
        };
        meterRegistry.counter("sms.dispatch.total", "result", metricResult).increment();
        self.recordResult(smsTrsmSn, recipientPhone, claimed.get(), receipt.resultCode(), receipt.encode());
        return switch (receipt.stage()) {
            case REJECTED -> State.REJECTED;
            case UNKNOWN -> State.UNKNOWN;
            default -> State.PENDING;
        };
    }

    /** Only a never-claimed committed recipient can initiate a POST. The lock serializes workers. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Optional<String> claimSending(Long smsTrsmSn, String recipientPhone) {
        boundRecipientLockWait();
        return lockedRecipient(smsTrsmSn, recipientPhone)
                .filter(SmsAsyncProcessor::isUnclaimedPending)
                .map(row -> {
                    String claim = SmsReceiptState.claim(clock.millis()).encode();
                    row.updateResult("P", claim);
                    return claim;
                });
    }

    /** Bounded candidates and elapsed start budget; the current in-flight query also has an HTTP timeout. */
    @Async("taskExecutor")
    public CompletableFuture<Void> reconcilePending() {
        reconcilePendingNow(() -> true);
        return CompletableFuture.completedFuture(null);
    }

    /** Executes receipt reconciliation on the caller thread so cluster locks remain held until completion. */
    public void reconcilePendingNow(BooleanSupplier shouldContinue) {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        List<SmsRecptn> candidates = smsRecptnRepository.findPendingDeliveryReceipts(
                SmsReceiptState.ACCEPTED_PATTERN, SmsReceiptState.CLAIMED_PATTERN,
                PageRequest.of(0, 200));
        int queried = 0;
        for (SmsRecptn row : candidates) {
            if (queried >= 50 || System.nanoTime() >= deadline
                    || Thread.currentThread().isInterrupted() || !shouldContinue.getAsBoolean()) {
                break;
            }
            try {
                Optional<String> prepared = self.prepareReconciliation(row.getSmsTrsmSn(), row.getRcptnTelno());
                if (prepared.isEmpty()) continue;
                queried++;
                self.reconcileRecipient(row.getSmsTrsmSn(), row.getRcptnTelno(), prepared.get());
            } catch (RuntimeException failure) {
                log.warn("SMS receipt row reconciliation deferred: errorType={}", failure.getClass().getSimpleName());
                meterRegistry.counter("sms.delivery.receipts.total", "result", "lookup_failed").increment();
            }
        }
    }

    /** Persists the read budget/next poll before GET so concurrent schedulers do not duplicate work. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Optional<String> prepareReconciliation(Long smsTrsmSn, String recipientPhone) {
        boundRecipientLockWait();
        return lockedRecipient(smsTrsmSn, recipientPhone)
                .filter(row -> "P".equals(row.getRsltCd()))
                .flatMap(this::prepareRowReconciliation);
    }

    private Optional<String> prepareRowReconciliation(SmsRecptn row) {
        var parsed = SmsReceiptState.parse(row.getRsltMsg());
        if (parsed.isEmpty() || parsed.get().implausibleTiming(clock.millis())) {
            // Quarantine bad private envelopes. Otherwise old malformed candidates starve later receipts.
            if (row.getRsltMsg() != null && row.getRsltMsg().startsWith(SmsReceiptState.PREFIX)) {
                quarantineMalformedReceipt(row);
            }
            return Optional.empty();
        }
        SmsReceiptState state = parsed.get();
        if (state.stage() != Stage.CLAIMED && state.stage() != Stage.ACCEPTED) {
            return Optional.empty();
        }
        // The last allowed GET already consumed its poll budget when this lease committed.
        // Preserve that worker's receipt until the lease ends so its result can still win the CAS.
        if (state.stage() == Stage.ACCEPTED && state.nextPollAt() > clock.millis()) {
            return Optional.empty();
        }
        if (state.expired(clock.millis())) {
            row.updateResult("P", state.expired().encode());
            meterRegistry.counter("sms.delivery.receipts.total", "result", "expired").increment();
            return Optional.empty();
        }
        if (state.stage() == Stage.CLAIMED || state.nextPollAt() > clock.millis()) {
            return Optional.empty();
        }
        String claim = state.pollClaim(clock.millis()).encode();
        row.updateResult("P", claim);
        return Optional.of(claim);
    }

    private void quarantineMalformedReceipt(SmsRecptn row) {
        row.updateResult("P", SmsReceiptState.claim(clock.millis())
                .submitted(SmsGatewayResult.unknown(Reason.UNCONFIRMED), clock.millis()).encode());
    }

    public void reconcileRecipient(Long smsTrsmSn, String recipientPhone, String expectedReceipt) {
        SmsReceiptState previous = SmsReceiptState.parse(expectedReceipt).orElseThrow();
        SmsGatewayResult result;
        try {
            result = Objects.requireNonNull(smsSender.query(previous.requestId(), previous.messageId(), recipientPhone));
        } catch (RuntimeException failure) {
            log.warn("SMS receipt lookup unconfirmed: transmission={}, errorType={}", smsTrsmSn, failure.getClass().getSimpleName());
            result = SmsGatewayResult.unknown(Reason.LOOKUP_FAILED);
        }
        SmsReceiptState receipt = previous.reconciled(result);
        self.recordResult(smsTrsmSn, recipientPhone, expectedReceipt, receipt.resultCode(), receipt.encode());
        String metricResult = switch (receipt.stage()) {
            case DELIVERED -> "success";
            case REJECTED -> "failure";
            default -> receipt.reason() == Reason.LOOKUP_FAILED ? "lookup_failed" : "pending";
        };
        meterRegistry.counter("sms.delivery.receipts.total", "result", metricResult).increment();
    }

    @Retryable(
        retryFor = { DataAccessException.class, TransactionException.class },
        recover = "recoverRecording", maxAttempts = 3,
        backoff = @Backoff(delay = 1000)
    )
    public void recordResult(Long smsTrsmSn, String recipientPhone, String expectedReceipt, String rsltCd, String rsltMsg) {
        self.updateResult(smsTrsmSn, recipientPhone, expectedReceipt, rsltCd, rsltMsg);
    }

    @Recover
    public void recoverRecording(Exception failure, Long smsTrsmSn, String recipientPhone, String expectedReceipt, String rsltCd, String rsltMsg) {
        log.error("SMS result recording exhausted: transmission={}, recipient={}, intendedResult={}, errorType={}",
                smsTrsmSn, PiiMaskUtil.phone(recipientPhone), rsltCd, failure.getClass().getSimpleName());
        meterRegistry.counter("sms.dispatch.recording.failures").increment();
    }

    /** A stale result cannot overwrite terminal state, a new attempt, or an already removed recipient. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void updateResult(Long smsTrsmSn, String recipientPhone, String expectedReceipt, String rsltCd, String rsltMsg) {
        boundRecipientLockWait();
        lockedRecipient(smsTrsmSn, recipientPhone)
                .filter(row -> "P".equals(row.getRsltCd()) && SmsReceiptState.matchesResult(expectedReceipt, row.getRsltMsg(), clock.millis()))
                .ifPresent(r -> r.updateResult(rsltCd, rsltMsg));
    }

    record Exhausted(long transmission, String sender) {}

    /** The job lock fences stale workers. Recipient locks serialize with claims and result recording. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void finishExhausted(long transmission, String sender) {
        boundRecipientLockWait();
        boolean found = false;
        for (String phone : smsRecptnRepository.findRecipientNumbers(transmission)) {
            var row = smsRecptnRepository.findByIdForUpdate(new SmsRecptnId(transmission, phone)).orElse(null);
            if (row == null) continue;
            found = true;
            if (!"P".equals(row.getRsltCd())) continue;
            if (row.getRsltMsg() == null) {
                row.updateResult("F", SmsReceiptState.UNSENT);
            } else {
                SmsReceiptState.parse(row.getRsltMsg())
                        .filter(state -> state.stage() == Stage.CLAIMED)
                        .ifPresent(state -> row.updateResult("P", state.interrupted(clock.millis()).encode()));
            }
        }
        if (found && sender != null && !sender.isBlank()) eventPublisher.publishEvent(new Exhausted(transmission, sender));
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void reopenUnsent(long transmission) {
        boundRecipientLockWait();
        for (String phone : smsRecptnRepository.findRecipientNumbers(transmission)) {
            smsRecptnRepository.findByIdForUpdate(new SmsRecptnId(transmission, phone))
                    .filter(row -> "F".equals(row.getRsltCd()) && SmsReceiptState.UNSENT.equals(row.getRsltMsg()))
                    .ifPresent(row -> row.updateResult("P", null));
        }
    }

    // A missing inbox owner must not roll back FAILED and restart the exhausted delivery loop.
    @TransactionalEventListener
    public void afterExhaustion(Exhausted exhausted) {
        try {
            self.notifyExhausted(exhausted);
        } catch (RuntimeException failure) {
            meterRegistry.counter("sms.dispatch.exhaustion.notices.lost").increment();
            log.warn("SMS exhaustion notice failed: transmission={}, errorType={}",
                    exhausted.transmission(), failure.getClass().getSimpleName());
        }
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void notifyExhausted(Exhausted exhausted) {
        publishNotice("SMS_DELIVERY_EXHAUSTED:", exhausted.transmission(), exhausted.sender(), "문자 발송 처리 중단",
                "재시도 한도에 도달했습니다. 문자 관리에서 수신자별 결과를 확인해 주세요. "
                        + "결과가 미확정인 문자는 다시 보내지 마세요. 미시도 건은 관리자 재처리 여부를 먼저 확인해 주세요.");
    }

    /** Queue rejection is a failure only before any worker claimed the POST; accepted receipts stay P. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markBatchRejected(Long smsTrsmSn) {
        boundRecipientLockWait();
        for (String recipient : smsRecptnRepository.findRecipientNumbers(smsTrsmSn)) {
            lockedRecipient(smsTrsmSn, recipient)
                    .filter(SmsAsyncProcessor::isUnclaimedPending)
                    .ifPresent(row -> row.updateResult("F", "Dispatch queue saturated"));
        }
    }

    private void publishNotice(String keyPrefix, long smsTrsmSn, String recipientEsntlId, String title, String content) {
        UUID key = UUID.nameUUIDFromBytes((keyPrefix + smsTrsmSn).getBytes(StandardCharsets.UTF_8));
        eventPublisher.publishEvent(new nuri.foundation.core.event.NotificationRequestedEvent(
                key, recipientEsntlId, title, content, SMS_ADMIN_PATH));
    }

    private static boolean isUnclaimedPending(SmsRecptn row) {
        return "P".equals(row.getRsltCd()) && row.getRsltMsg() == null;
    }

    private Optional<SmsRecptn> lockedRecipient(Long smsTrsmSn, String recipientPhone) {
        String canonical = SmsRecipientNumber.requireValid(recipientPhone);
        return smsRecptnRepository.findByIdForUpdate(new SmsRecptnId(smsTrsmSn, canonical))
                .or(() -> canonical.equals(recipientPhone) ? Optional.empty()
                        : smsRecptnRepository.findByIdForUpdate(new SmsRecptnId(smsTrsmSn, recipientPhone)));
    }

    private void boundRecipientLockWait() {
        // Production JPA injects this shared proxy. Pure port/proxy unit fixtures have no persistence context.
        // PostgreSQL's local transaction setting enforces the deadline, unlike a positive JPA lock hint.
        if (entityManager != null && entityManager.getEntityManagerFactory()
                .unwrap(SessionFactoryImplementor.class)
                .getJdbcServices().getDialect() instanceof PostgreSQLDialect)
            entityManager.createNativeQuery(vendorSql.transactionLockWaitSql(Duration.ofSeconds(2))).executeUpdate();
    }
}
