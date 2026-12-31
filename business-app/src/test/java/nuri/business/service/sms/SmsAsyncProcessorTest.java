package nuri.business.service.sms;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import nuri.business.domain.sms.SmsRecptn;
import nuri.business.domain.sms.SmsRecptnId;
import nuri.business.domain.sms.SmsRecptnRepository;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.job.DurableWorkPort;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class SmsAsyncProcessorTest {
    @Mock SmsSender sender;
    @Mock SmsRecptnRepository recipients;
    @Mock ApplicationEventPublisher events;
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private SmsAsyncProcessor processor;
    private static final String PHONE = "01012345678";
    private static final long NOW = 1_800_000_000_000L;

    @Test void exhaustedDeliverySeparatesUnsentFromUnconfirmedAndDoesNotPostEither() {
        var handler = new SmsDeliveryWorkHandler(null, processor, mock(DurableWorkPort.class));
        var work = SmsDeliveryWorkHandler.work(1L, "SENDER-1");
        SmsRecptn unsent = row(1L, PHONE, "P", null);
        SmsRecptn claimed = row(1L, "01000000002", "P", SmsReceiptState.claim(NOW - 120_000).encode());
        String receipt = SmsReceiptState.claim(NOW).submitted(SmsGatewayResult.accepted("request-1"), NOW).encode();
        SmsRecptn accepted = row(1L, "01000000003", "P", receipt);
        SmsRecptn rejected = row(1L, "01000000004", "F", "old rejection");
        when(recipients.findRecipientNumbers(1L)).thenReturn(
                List.of(PHONE, claimed.getRcptnTelno(), accepted.getRcptnTelno(), rejected.getRcptnTelno()));
        handler.onTerminal(work, true);
        assertThat(unsent.getRsltCd()).isEqualTo("P");
        handler.onTerminal(work, false);
        assertThat(unsent.getRsltCd()).isEqualTo("F");
        assertThat(SmsReceiptState.display("F", unsent.getRsltMsg())).contains("미시도", "관리자");
        assertThat(claimed.getRsltCd()).isEqualTo("P");
        assertThat(SmsReceiptState.parse(claimed.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.UNKNOWN);
        assertThat(accepted.getRsltMsg()).isEqualTo(receipt);
        assertThat(rejected.getRsltMsg()).isEqualTo("old rejection");
        assertThat(processor.claimSending(1L, PHONE)).isEmpty();
        handler.onRetry(work);
        assertThat(processor.claimSending(1L, PHONE)).isPresent();
        assertThat(processor.claimSending(1L, claimed.getRcptnTelno())).isEmpty();
        assertThat(processor.claimSending(1L, accepted.getRcptnTelno())).isEmpty();
        assertThat(processor.claimSending(1L, rejected.getRcptnTelno())).isEmpty();
        verifyNoInteractions(sender);
    }

    @Test void interruptedLiveClaimCanRecordOnlyItsOwnResult() {
        var claim = SmsReceiptState.claim(NOW);
        String interrupted = claim.interrupted(NOW).encode();
        assertThat(SmsReceiptState.matchesResult(claim.encode(), interrupted, NOW)).isTrue();
        assertThat(SmsReceiptState.matchesResult(SmsReceiptState.claim(NOW).encode(), interrupted, NOW)).isFalse();
        assertThat(SmsReceiptState.matchesResult(claim.encode(), interrupted, NOW + 120_000)).isFalse();
    }

    @Test void missingNoticeOwnerDoesNotRestartExhaustedJob() {
        doThrow(new IllegalStateException()).when(events).publishEvent(any(NotificationRequestedEvent.class));
        var handler = new SmsExhaustionNoticeWorkHandler(processor, meters);
        assertThat(handler.maximumConcurrentExecutions()).isEqualTo(1);
        var work = SmsExhaustionNoticeWorkHandler.work(new SmsDeliveryWorkHandler.Intent(1L, "SENDER-1"));
        assertThatThrownBy(() -> handler.execute(work)).isInstanceOf(IllegalStateException.class);
        verify(events).publishEvent(any(NotificationRequestedEvent.class));
        assertThat(meters.find("sms.dispatch.exhaustion.notices.lost").counter()).isNull();
        handler.onTerminal(work, false);
        assertThat(meters.counter("sms.dispatch.exhaustion.notices.lost").count()).isOne();
        verifyNoInteractions(sender);
    }

    @BeforeEach void prepare() {
        processor = new SmsAsyncProcessor(sender, recipients, meters, events);
        processor.setSelf(processor);
        processor.setClock(Clock.fixed(Instant.ofEpochMilli(NOW), ZoneOffset.UTC));
    }

    private SmsRecptn row(long id, String phone, String result, String message) {
        SmsRecptn row = SmsRecptn.builder().smsTrsmSn(id).rcptnTelno(phone).rsltCd(result).rsltMsg(message).build();
        when(recipients.findByIdForUpdate(new SmsRecptnId(id, phone))).thenReturn(Optional.of(row));
        return row;
    }

    @Test void providerAcceptanceRemainsPendingUntilCompletedReceipt() {
        SmsRecptn row = row(1L, PHONE, "P", null);
        when(sender.send(PHONE, "private body", "0212345678")).thenReturn(SmsGatewayResult.accepted("request-1"));
        assertThat(processor.sendToRecipient(1L, PHONE, "0212345678", "private body"))
                .isEqualTo(SmsGatewayResult.State.PENDING);
        assertThat(row.getRsltCd()).isEqualTo("P");
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().requestId()).isEqualTo("request-1");
        verify(sender, never()).query(any(), any(), any());
        when(sender.query("request-1", null, PHONE)).thenReturn(SmsGatewayResult.delivered("request-1", "message-1"));
        String claim = processor.prepareReconciliation(1L, PHONE).orElseThrow();
        processor.reconcileRecipient(1L, PHONE, claim);
        assertThat(row.getRsltCd()).isEqualTo("S");
        verify(sender, times(1)).send(any(), any(), any());
        assertThat(meters.get("sms.dispatch.total").tag("result", "pending").counter().count()).isEqualTo(1);
    }

    @Test void claimIsWrittenBeforePostAndDuplicateWorkerCannotSendAgain() {
        SmsRecptn row = row(1L, PHONE, "P", null);
        when(sender.send(any(), any(), any())).thenAnswer(call -> {
            assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.CLAIMED);
            assertThat(processor.sendToRecipient(1L, PHONE, "0212345678", "body"))
                    .isEqualTo(SmsGatewayResult.State.PENDING);
            return SmsGatewayResult.accepted("request-1");
        });
        processor.sendToRecipient(1L, PHONE, "0212345678", "body");
        processor.sendToRecipient(1L, PHONE, "0212345678", "body");
        verify(sender, times(1)).send(any(), any(), any());
        assertThat(row.getRsltCd()).isEqualTo("P");
    }

    @Test void ambiguousPostExceptionRemainsUnknownAndIsNeverRetriedOrPolled() {
        SmsRecptn row = row(1L, PHONE, "P", null);
        when(sender.send(any(), any(), any())).thenThrow(new IllegalStateException("private body " + PHONE));
        processor.sendToRecipient(1L, PHONE, "0212345678", "body");
        processor.sendToRecipient(1L, PHONE, "0212345678", "body");
        assertThat(row.getRsltCd()).isEqualTo("P");
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.UNKNOWN);
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        assertThat(row.getRsltMsg()).doesNotContain(PHONE, "private body");
        verify(sender, times(1)).send(any(), any(), any());
        verify(sender, never()).query(any(), any(), any());
    }

    @Test void postCannotReportDeliveryWithoutAReadReceipt() {
        SmsRecptn row = row(1L, PHONE, "P", null);
        when(sender.send(any(), any(), any())).thenReturn(SmsGatewayResult.delivered("request-1", "message-1"));
        processor.sendToRecipient(1L, PHONE, "0212345678", "body");
        assertThat(row.getRsltCd()).isEqualTo("P");
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.UNKNOWN);
    }

    @Test void definitiveRejectionRecordsFailureWithoutPostRetry() {
        SmsRecptn row = row(1L, PHONE, "P", null);
        when(sender.send(any(), any(), any())).thenReturn(SmsGatewayResult.rejected(SmsGatewayResult.Reason.PROVIDER_REJECTED));
        assertThat(processor.sendToRecipient(1L, PHONE, "0212345678", "body")).isEqualTo(SmsGatewayResult.State.REJECTED);
        assertThat(row.getRsltCd()).isEqualTo("F");
        processor.sendToRecipient(1L, PHONE, "0212345678", "body");
        verify(sender, times(1)).send(any(), any(), any());
    }

    @Test void lookupFailureKeepsReceiptAndOnlyGetCanBeRepeated() {
        SmsReceiptState initial = SmsReceiptState.claim(NOW).submitted(SmsGatewayResult.accepted("request-1"), NOW);
        SmsRecptn row = row(1L, PHONE, "P", initial.encode());
        when(sender.query("request-1", null, PHONE)).thenThrow(new IllegalStateException("provider raw secret"));
        processor.reconcileRecipient(1L, PHONE, processor.prepareReconciliation(1L, PHONE).orElseThrow());
        assertThat(row.getRsltCd()).isEqualTo("P");
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().requestId()).isEqualTo("request-1");
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        processor.setClock(Clock.fixed(Instant.ofEpochMilli(NOW + 60_000), ZoneOffset.UTC));
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        processor.setClock(Clock.fixed(Instant.ofEpochMilli(NOW + 90_000), ZoneOffset.UTC));
        doReturn(SmsGatewayResult.delivered("request-1", "message-1")).when(sender).query("request-1", null, PHONE);
        processor.reconcileRecipient(1L, PHONE, processor.prepareReconciliation(1L, PHONE).orElseThrow());
        assertThat(row.getRsltCd()).isEqualTo("S");
        verify(sender, times(2)).query("request-1", null, PHONE);
        verify(sender, never()).send(any(), any(), any());
    }

    @Test void oneDatabaseRowFailureDoesNotStopHealthyReceiptReconciliation() {
        SmsRecptn broken = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno(PHONE).rsltCd("P").build();
        SmsReceiptState state = SmsReceiptState.claim(NOW).submitted(SmsGatewayResult.accepted("request-2"), NOW);
        SmsRecptn healthy = row(2L, PHONE, "P", state.encode());
        when(recipients.findPendingDeliveryReceipts(anyString(), anyString(), any()))
                .thenReturn(List.of(broken, healthy));
        var spy = spy(processor);
        spy.setSelf(spy);
        doThrow(new org.springframework.dao.TransientDataAccessResourceException("private failure"))
                .when(spy).prepareReconciliation(1L, PHONE);
        when(sender.query("request-2", null, PHONE)).thenReturn(SmsGatewayResult.delivered("request-2", "message-2"));
        spy.reconcilePending().join();
        assertThat(healthy.getRsltCd()).isEqualTo("S");
        assertThat(broken.getRsltCd()).isEqualTo("P");
        verify(sender, never()).send(any(), any(), any());
    }

    @Test void reconcilePendingNowStopsWhenLeaseIsLostOrThreadIsInterrupted() {
        SmsReceiptState state = SmsReceiptState.claim(NOW).submitted(SmsGatewayResult.accepted("request-2"), NOW);
        SmsRecptn first = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno(PHONE).rsltCd("P").rsltMsg(state.encode()).build();
        SmsRecptn second = SmsRecptn.builder().smsTrsmSn(2L).rcptnTelno(PHONE).rsltCd("P").rsltMsg(state.encode()).build();
        when(recipients.findPendingDeliveryReceipts(anyString(), anyString(), any()))
                .thenReturn(List.of(first, second));
        var spy = spy(processor);
        spy.setSelf(spy);

        spy.reconcilePendingNow(() -> false);
        verify(spy, never()).prepareReconciliation(anyLong(), anyString());

        try {
            Thread.currentThread().interrupt();
            spy.reconcilePendingNow(() -> true);
            verify(spy, never()).prepareReconciliation(anyLong(), anyString());
        } finally {
            Thread.interrupted();
        }
    }

    @Test void mismatchedReceiptNeverPromotesAnotherRequestIntoSuccess() {
        SmsReceiptState initial = SmsReceiptState.claim(NOW).submitted(SmsGatewayResult.accepted("request-1"), NOW);
        SmsRecptn row = row(1L, PHONE, "P", initial.encode());
        when(sender.query("request-1", null, PHONE)).thenReturn(SmsGatewayResult.delivered("different-request", "message-1"));
        processor.reconcileRecipient(1L, PHONE, processor.prepareReconciliation(1L, PHONE).orElseThrow());
        assertThat(row.getRsltCd()).isEqualTo("P");
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().reason()).isEqualTo(SmsGatewayResult.Reason.LOOKUP_FAILED);
    }

    @Test void crashedClaimAndExpiredReceiptRequireManualReconciliation() {
        SmsRecptn crashed = row(1L, PHONE, "P", SmsReceiptState.claim(NOW - 120_000).encode());
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        assertThat(SmsReceiptState.parse(crashed.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.UNKNOWN);
        SmsReceiptState accepted = SmsReceiptState.claim(NOW - 86_400_000)
                .submitted(SmsGatewayResult.accepted("request-1"), NOW);
        SmsRecptn expired = row(2L, PHONE, "P", accepted.encode());
        assertThat(processor.prepareReconciliation(2L, PHONE)).isEmpty();
        assertThat(expired.getRsltCd()).isEqualTo("P");
        assertThat(SmsReceiptState.display("P", expired.getRsltMsg())).contains("자동으로 다시 보내지 않습니다");
        verifyNoInteractions(sender);
    }

    @Test void exhaustedReadBudgetCannotResendOrClaimAnotherPoll() {
        SmsReceiptState state = new SmsReceiptState(SmsReceiptState.Stage.ACCEPTED, java.util.UUID.randomUUID().toString(),
                "request-1", "message-1", NOW, NOW, 48, SmsGatewayResult.Reason.LOOKUP_PENDING);
        SmsRecptn row = row(1L, PHONE, "P", state.encode());
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().reason()).isEqualTo(SmsGatewayResult.Reason.EXPIRED);
        verifyNoInteractions(sender);
    }

    @Test void lastAllowedGetLeaseSurvivesAnotherWorkerAndItsDeliveryResultIsRecorded() {
        SmsReceiptState state = new SmsReceiptState(SmsReceiptState.Stage.ACCEPTED, java.util.UUID.randomUUID().toString(),
                "request-1", "message-1", NOW, NOW, 47, SmsGatewayResult.Reason.LOOKUP_PENDING);
        SmsRecptn row = row(1L, PHONE, "P", state.encode());
        String lease = processor.prepareReconciliation(1L, PHONE).orElseThrow();
        assertThat(SmsReceiptState.parse(lease).orElseThrow().polls()).isEqualTo(48);

        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.ACCEPTED);
        assertThat(row.getRsltMsg()).isEqualTo(lease);
        when(sender.query("request-1", "message-1", PHONE))
                .thenReturn(SmsGatewayResult.delivered("request-1", "message-1"));
        processor.reconcileRecipient(1L, PHONE, lease);

        assertThat(row.getRsltCd()).isEqualTo("S");
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.DELIVERED);
        verify(sender, times(1)).query("request-1", "message-1", PHONE);
        verify(sender, never()).send(any(), any(), any());
    }

    @Test void lastAllowedGetLeaseExpiresWithoutStartingA49thPollOrResending() {
        SmsReceiptState state = new SmsReceiptState(SmsReceiptState.Stage.ACCEPTED, java.util.UUID.randomUUID().toString(),
                "request-1", "message-1", NOW, NOW, 47, SmsGatewayResult.Reason.LOOKUP_PENDING);
        SmsRecptn row = row(1L, PHONE, "P", state.encode());
        String lease = processor.prepareReconciliation(1L, PHONE).orElseThrow();

        processor.setClock(Clock.fixed(Instant.ofEpochMilli(NOW + 299_999), ZoneOffset.UTC));
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.ACCEPTED);
        assertThat(row.getRsltMsg()).isEqualTo(lease);

        processor.setClock(Clock.fixed(Instant.ofEpochMilli(NOW + 300_000), ZoneOffset.UTC));
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        SmsReceiptState expired = SmsReceiptState.parse(row.getRsltMsg()).orElseThrow();
        assertThat(row.getRsltCd()).isEqualTo("P");
        assertThat(expired.stage()).isEqualTo(SmsReceiptState.Stage.UNKNOWN);
        assertThat(expired.reason()).isEqualTo(SmsGatewayResult.Reason.EXPIRED);
        assertThat(expired.polls()).isEqualTo(48);
        verifyNoInteractions(sender);
    }

    @Test void receiptAgeDeadlineCannotReplaceAnInFlightGetLease() {
        SmsReceiptState state = SmsReceiptState.claim(NOW - 86_400_000 + 1)
                .submitted(SmsGatewayResult.accepted("request-1"), NOW);
        SmsRecptn row = row(1L, PHONE, "P", state.encode());
        String lease = processor.prepareReconciliation(1L, PHONE).orElseThrow();

        processor.setClock(Clock.fixed(Instant.ofEpochMilli(NOW + 1000), ZoneOffset.UTC));
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.ACCEPTED);
        assertThat(row.getRsltMsg()).isEqualTo(lease);
        when(sender.query("request-1", null, PHONE)).thenReturn(SmsGatewayResult.delivered("request-1", "message-1"));
        processor.reconcileRecipient(1L, PHONE, lease);

        assertThat(row.getRsltCd()).isEqualTo("S");
        verify(sender, times(1)).query("request-1", null, PHONE);
        verify(sender, never()).send(any(), any(), any());
    }

    @Test void resultCasPreservesTerminalAndNewAttemptAndDeletedRows() {
        SmsRecptn delivered = row(1L, PHONE, "S", "completed");
        processor.updateResult(1L, PHONE, "old-claim", "F", "late-failure");
        assertThat(delivered.getRsltCd()).isEqualTo("S");
        SmsRecptn replaced = row(2L, PHONE, "P", "new-claim");
        processor.updateResult(2L, PHONE, "old-claim", "S", "late-success");
        assertThat(replaced.getRsltMsg()).isEqualTo("new-claim");
        when(recipients.findByIdForUpdate(new SmsRecptnId(3L, PHONE))).thenReturn(Optional.empty());
        processor.updateResult(3L, PHONE, "old-claim", "S", "late-success");
        verify(recipients, never()).save(any());
        verifyNoInteractions(sender);
    }

    @Test void legacyCallbackStillFindsCanonicalAndLegacyStoredKeysUnderLock() {
        SmsRecptn canonical = row(1L, PHONE, "P", "expected");
        processor.updateResult(1L, "010-1234-5678", "expected", "S", "ok");
        assertThat(canonical.getRsltCd()).isEqualTo("S");
        verify(recipients, never()).findByIdForUpdate(new SmsRecptnId(1L, "010-1234-5678"));
        when(recipients.findByIdForUpdate(new SmsRecptnId(2L, PHONE))).thenReturn(Optional.empty());
        SmsRecptn legacy = row(2L, "010-1234-5678", "P", "expected");
        processor.updateResult(2L, "010-1234-5678", "expected", "S", "ok");
        assertThat(legacy.getRsltCd()).isEqualTo("S");
    }

    @Test void queueRejectionDoesNotFailAlreadyClaimedOrAcceptedRecipients() {
        SmsRecptn pending = row(1L, PHONE, "P", null);
        SmsRecptn accepted = row(1L, "01000000002", "P", SmsReceiptState.claim(NOW)
                .submitted(SmsGatewayResult.accepted("request-2"), NOW).encode());
        SmsRecptn claimed = row(1L, "01000000003", "P", SmsReceiptState.claim(NOW).encode());
        SmsRecptn delivered = row(1L, "01000000004", "S", "done");
        when(recipients.findRecipientNumbers(1L)).thenReturn(List.of(PHONE, "01000000002", "01000000003", "01000000004"));
        processor.markBatchRejected(1L);
        assertThat(pending.getRsltCd()).isEqualTo("F");
        assertThat(pending.getRsltMsg()).isEqualTo("Dispatch queue saturated");
        assertThat(List.of(accepted, claimed, delivered)).extracting(SmsRecptn::getRsltCd).containsExactly("P", "P", "S");
    }

    @Test void malformedAndImpossibleFutureReceiptsAreQuarantinedAndCannotStarveOtherRows() {
        SmsRecptn malformed = row(1L, PHONE, "P", SmsReceiptState.PREFIX + "ACCEPTED|private-corruption");
        assertThat(processor.prepareReconciliation(1L, PHONE)).isEmpty();
        assertThat(SmsReceiptState.parse(malformed.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.UNKNOWN);
        assertThat(malformed.getRsltMsg()).doesNotContain("private-corruption");
        SmsReceiptState future = SmsReceiptState.claim(NOW + 86_400_000)
                .submitted(SmsGatewayResult.accepted("request-future"), NOW + 86_400_000);
        SmsRecptn row = row(2L, PHONE, "P", future.encode());
        assertThat(processor.prepareReconciliation(2L, PHONE)).isEmpty();
        assertThat(SmsReceiptState.parse(row.getRsltMsg()).orElseThrow().stage()).isEqualTo(SmsReceiptState.Stage.UNKNOWN);
        verifyNoInteractions(sender);
    }

    @Test void onlyDefiniteFailureNotifiesSenderOnceWithoutPhoneOrBody() {
        SmsRecptn accepted = row(1L, PHONE, "P", null);
        SmsRecptn rejected = row(1L, "01000000002", "P", null);
        when(recipients.findByIdSmsTrsmSn(1L)).thenReturn(List.of(accepted, rejected));
        when(sender.send(eq(PHONE), any(), any())).thenReturn(SmsGatewayResult.accepted("request-1"));
        when(sender.send(eq("01000000002"), any(), any())).thenReturn(SmsGatewayResult.rejected(SmsGatewayResult.Reason.PROVIDER_REJECTED));
        processor.dispatchCommitted(1L, "0212345678", "private body", "SENDER-1");
        var captor = org.mockito.ArgumentCaptor.forClass(nuri.foundation.core.event.NotificationRequestedEvent.class);
        verify(events).publishEvent(captor.capture());
        assertThat(captor.getValue().content()).contains("2건 중 1건").doesNotContain(PHONE, "01000000002", "private body");
        assertThat(captor.getValue().linkUrl()).isEqualTo(SmsAsyncProcessor.SMS_ADMIN_PATH);
        assertThat(captor.getValue().topic().code()).isEqualTo("SMS_FAILED");
    }

    @Test void notificationFailureRetriesStoredRejectionWithSameEventAndNoAdditionalPost() {
        SmsRecptn rejected = row(1L, PHONE, "P", null);
        when(recipients.findByIdSmsTrsmSn(1L)).thenReturn(List.of(rejected));
        when(sender.send(any(), any(), any())).thenReturn(SmsGatewayResult.rejected(SmsGatewayResult.Reason.UNCONFIGURED));
        var unavailable = new org.springframework.dao.TransientDataAccessResourceException("notification unavailable");
        doThrow(unavailable).doNothing().when(events).publishEvent(any(NotificationRequestedEvent.class));

        assertThatThrownBy(() -> processor.dispatchCommitted(1L, "0212345678", "body", "SENDER-1"))
                .isSameAs(unavailable);
        assertThat(rejected.getRsltCd()).isEqualTo("F");
        processor.dispatchCommitted(1L, "0212345678", "body", "SENDER-1").join();

        var captor = org.mockito.ArgumentCaptor.forClass(NotificationRequestedEvent.class);
        verify(events, times(2)).publishEvent(captor.capture());
        assertThat(captor.getAllValues().get(1)).isEqualTo(captor.getAllValues().get(0));
        assertThat(captor.getValue().content()).contains("문자 1건 중 1건");
        verify(sender, times(1)).send(any(), any(), any());
    }

    @Test void deferredRecipientPreventsPartialFailureNotice() {
        SmsRecptn rejected = row(1L, PHONE, "P", null);
        SmsRecptn pending = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno("01000000002").rsltCd("P").build();
        when(recipients.findByIdSmsTrsmSn(1L)).thenReturn(List.of(rejected, pending));
        when(sender.send(eq(PHONE), any(), any())).thenReturn(SmsGatewayResult.rejected(SmsGatewayResult.Reason.UNCONFIGURED));
        var unavailable = new org.springframework.dao.DataAccessResourceFailureException("recipient lock unavailable");
        when(recipients.findByIdForUpdate(new SmsRecptnId(1L, "01000000002"))).thenThrow(unavailable);

        assertThatThrownBy(() -> processor.dispatchCommitted(1L, "0212345678", "body", "SENDER-1"))
                .isSameAs(unavailable);
        assertThat(rejected.getRsltCd()).isEqualTo("F");
        assertThat(pending.getRsltMsg()).isNull();
        verifyNoInteractions(events);
        verify(sender, times(1)).send(any(), any(), any());
    }

    @Test void summaryDefersUnclaimedAndClaimedRecipientsEvenWithoutAnyInitialRejection() {
        for (String receipt : java.util.Arrays.asList(null, SmsReceiptState.claim(NOW).encode(),
                SmsReceiptState.claim(NOW - 120_001).encode())) {
            SmsRecptn pending = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno(PHONE).rsltCd("P").rsltMsg(receipt).build();
            when(recipients.findByIdSmsTrsmSn(1L)).thenReturn(List.of(pending));
            assertThatThrownBy(() -> processor.notifyDeliveryFailure(1L, "SENDER-1"))
                    .isInstanceOf(IllegalStateException.class);
            assertThat(pending.getRsltMsg()).isEqualTo(receipt);
        }
        verifyNoInteractions(events, sender);
    }

    @Test void summaryCountsOnlyInitialRejectedReceiptsAndKeepsIdentityAcrossGetRejection() {
        SmsReceiptState rejected = SmsReceiptState.claim(NOW)
                .submitted(SmsGatewayResult.rejected(SmsGatewayResult.Reason.UNCONFIGURED), NOW);
        SmsReceiptState accepted = SmsReceiptState.claim(NOW).submitted(SmsGatewayResult.accepted("request-1"), NOW);
        SmsRecptn initial = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno(PHONE).rsltCd("F").rsltMsg(rejected.encode()).build();
        SmsRecptn receipt = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno("01000000002").rsltCd("P")
                .rsltMsg(accepted.reconciled(SmsGatewayResult.unknown(SmsGatewayResult.Reason.LOOKUP_FAILED)).encode()).build();
        SmsRecptn legacy = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno("01000000003").rsltCd("F")
                .rsltMsg("Dispatch queue saturated").build();
        SmsRecptn malformed = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno("01000000004").rsltCd("F")
                .rsltMsg(SmsReceiptState.PREFIX + "REJECTED|malformed").build();
        SmsRecptn legacyPending = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno("01000000005").rsltCd("P")
                .rsltMsg("legacy pending outcome").build();
        when(recipients.findByIdSmsTrsmSn(1L)).thenReturn(List.of(initial, receipt, legacy, malformed, legacyPending));

        processor.notifyDeliveryFailure(1L, "SENDER-1");
        SmsReceiptState laterRejection = accepted.reconciled(
                SmsGatewayResult.rejected("request-1", "message-1", SmsGatewayResult.Reason.PROVIDER_REJECTED));
        receipt.updateResult("F", laterRejection.encode());
        processor.notifyDeliveryFailure(1L, "SENDER-1");

        var captor = org.mockito.ArgumentCaptor.forClass(NotificationRequestedEvent.class);
        verify(events, times(2)).publishEvent(captor.capture());
        assertThat(captor.getAllValues().get(1)).isEqualTo(captor.getAllValues().get(0));
        assertThat(captor.getValue().content()).contains("문자 5건 중 1건");
        assertThat(legacyPending.getRsltMsg()).isEqualTo("legacy pending outcome");
        verifyNoInteractions(sender);
    }

    @Test void separateTransmissionsHaveDifferentFailureNoticeIdentities() {
        String rejection = SmsReceiptState.claim(NOW)
                .submitted(SmsGatewayResult.rejected(SmsGatewayResult.Reason.UNCONFIGURED), NOW).encode();
        for (long id : new long[] {1L, 2L}) {
            when(recipients.findByIdSmsTrsmSn(id)).thenReturn(List.of(SmsRecptn.builder()
                    .smsTrsmSn(id).rcptnTelno(PHONE).rsltCd("F").rsltMsg(rejection).build()));
            processor.notifyDeliveryFailure(id, "SENDER-1");
        }
        var captor = org.mockito.ArgumentCaptor.forClass(NotificationRequestedEvent.class);
        verify(events, times(2)).publishEvent(captor.capture());
        assertThat(captor.getAllValues().get(0).eventId()).isNotEqualTo(captor.getAllValues().get(1).eventId());
        assertThat(captor.getAllValues().get(0).content()).isEqualTo(captor.getAllValues().get(1).content());
        verifyNoInteractions(sender);
    }

    @Test void durableRetryCompletesUnclaimedRecipientsWithoutRepeatingAcceptedPosts() {
        SmsRecptn accepted = row(1L, PHONE, "P", null);
        SmsRecptn deferred = SmsRecptn.builder().smsTrsmSn(1L).rcptnTelno("01000000002").rsltCd("P").build();
        when(recipients.findByIdSmsTrsmSn(1L)).thenReturn(List.of(accepted, deferred));
        when(recipients.findByIdForUpdate(new SmsRecptnId(1L, "01000000002")))
                .thenThrow(new org.springframework.dao.DataAccessResourceFailureException("unavailable"))
                .thenReturn(Optional.of(deferred));
        when(sender.send(any(), any(), any())).thenReturn(SmsGatewayResult.accepted("request-1"));

        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                processor.dispatchCommitted(1L, "0212345678", "body", null))
                .isInstanceOf(org.springframework.dao.DataAccessResourceFailureException.class);
        processor.dispatchCommitted(1L, "0212345678", "body", null).join();

        verify(sender, times(1)).send(PHONE, "body", "0212345678");
        verify(sender, times(1)).send("01000000002", "body", "0212345678");
    }

    @Test void pendingUnknownAndUnknownSenderDoNotProduceFalseFailureNotices() {
        SmsRecptn row = row(1L, PHONE, "P", null);
        when(recipients.findByIdSmsTrsmSn(1L)).thenReturn(List.of(row));
        when(sender.send(any(), any(), any())).thenReturn(SmsGatewayResult.accepted("request-1"));
        processor.dispatchCommitted(1L, "0212345678", "body", "SENDER-1");
        row.updateResult("P", null);
        when(sender.send(any(), any(), any())).thenReturn(SmsGatewayResult.unknown(SmsGatewayResult.Reason.UNCONFIRMED));
        processor.dispatchCommitted(1L, "0212345678", "body", "SENDER-1");
        row.updateResult("P", null);
        when(sender.send(any(), any(), any())).thenReturn(SmsGatewayResult.rejected(SmsGatewayResult.Reason.PROVIDER_REJECTED));
        processor.dispatchCommitted(1L, "0212345678", "body", null);
        verifyNoInteractions(events);
    }
}
