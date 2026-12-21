package nuri.business.service.sms.listener;

import nuri.business.service.sms.SmsSender;
import nuri.business.service.sms.SmsService;
import nuri.business.service.sms.dto.SmsDto;
import nuri.foundation.core.event.SmsRequestedEvent;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("SmsRequestListener 단위 테스트")
class SmsRequestListenerTest {

    private static final String SENDER_TEL = "0212340000";

    @Mock
    private SmsService smsService;

    @Mock
    private SmsSender smsSender;

    @Test
    @DisplayName("설정된 발신 번호로 요청된 본문을 보내고 요청자를 보존한다")
    void sendsRequestedSms() {
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, SENDER_TEL);

        listener.onSmsRequested(new SmsRequestedEvent(
                "SANCTIONER_001", "01011112222", "결재(번호 1)가 승인되었습니다."));

        ArgumentCaptor<SmsDto> captor = ArgumentCaptor.forClass(SmsDto.class);
        verify(smsService).sendSystemSms(eq("SANCTIONER_001"), captor.capture());
        verify(smsService, never()).sendSms(anyString(), any());
        // 발신 번호는 설정값이다 — 코드에 박힌 대표번호가 아니다.
        assertThat(captor.getValue().getSndngTelno()).isEqualTo(SENDER_TEL);
        assertThat(captor.getValue().getSndngCn()).isEqualTo("결재(번호 1)가 승인되었습니다.");
        assertThat(captor.getValue().getRecipients()).singleElement()
                .extracting(recipient -> recipient.getRcptnTelno())
                .isEqualTo("01011112222");
    }

    @Test
    @DisplayName("nuri.notification.sender.tel 이 비어 있어도 실제 공급자의 등록 발신번호로 발송한다")
    void fallsBackToRegisteredSenderWhenConfiguredTelBlank() {
        when(smsSender.isDeliveryConfigured()).thenReturn(true);
        when(smsSender.registeredSender()).thenReturn("0211112222");
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, " ");
        java.util.UUID key = java.util.UUID.fromString("00000000-0000-0000-0000-000000000021");

        listener.onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문"));
        listener.onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "키 본문", "USR_A", key));

        ArgumentCaptor<SmsDto> sysCaptor = ArgumentCaptor.forClass(SmsDto.class);
        verify(smsService).sendSystemSms(eq("SANCTIONER_001"), sysCaptor.capture());
        assertThat(sysCaptor.getValue().getSndngTelno()).isEqualTo("0211112222");

        ArgumentCaptor<SmsDto> onceCaptor = ArgumentCaptor.forClass(SmsDto.class);
        verify(smsService).sendSmsOnce(eq(key), eq("SANCTIONER_001"), onceCaptor.capture());
        assertThat(onceCaptor.getValue().getSndngTelno()).isEqualTo("0211112222");
    }

    @Test
    @DisplayName("실제 공급자의 등록 발신번호가 있으면 다른 nuri.notification.sender.tel 보다 우선한다")
    void prefersRegisteredSenderOverDifferentConfiguredTel() {
        when(smsSender.isDeliveryConfigured()).thenReturn(true);
        when(smsSender.registeredSender()).thenReturn("0211112222");
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, "0299998888");

        listener.onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문"));

        ArgumentCaptor<SmsDto> captor = ArgumentCaptor.forClass(SmsDto.class);
        verify(smsService).sendSystemSms(eq("SANCTIONER_001"), captor.capture());
        assertThat(captor.getValue().getSndngTelno()).isEqualTo("0211112222");
    }

    @Test
    @DisplayName("실제 공급자가 미구성이면 registeredSender 를 무시하고 nuri.notification.sender.tel 만 쓴다")
    void ignoresRegisteredSenderWhenDeliveryNotConfigured() {
        lenient().when(smsSender.isDeliveryConfigured()).thenReturn(false);
        lenient().when(smsSender.registeredSender()).thenReturn("0211112222");

        new SmsRequestListener(smsService, smsSender, "0299998888")
                .onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문"));

        ArgumentCaptor<SmsDto> captor = ArgumentCaptor.forClass(SmsDto.class);
        verify(smsService).sendSystemSms(eq("SANCTIONER_001"), captor.capture());
        assertThat(captor.getValue().getSndngTelno()).isEqualTo("0299998888");

        new SmsRequestListener(smsService, smsSender, " ")
                .onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문"));
        verify(smsService, times(1)).sendSystemSms(anyString(), any());
    }

    @Test
    @DisplayName("사용자에게 보내는 문자는 이력에 수신자가 남도록 사용자로 지정한다")
    void addressesUserRecipientsByIdentity() {
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, SENDER_TEL);

        listener.onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문", "USR_A"));

        ArgumentCaptor<SmsDto> captor = ArgumentCaptor.forClass(SmsDto.class);
        verify(smsService).sendSystemSms(eq("SANCTIONER_001"), captor.capture());
        assertThat(captor.getValue().getRecipients()).singleElement().satisfies(recipient -> {
            assertThat(recipient.getEsntlId()).isEqualTo("USR_A");
            assertThat(recipient.getRcptnTelno()).isNull();
        });
    }

    /**
     * 종전에는 이 판정이 {@code SanctionEventListener} 안에 있어 결재에서 나가는 문자에만 걸렸다.
     * sms 도메인으로 옮긴 뒤에는 모든 문자 요청이 같은 규칙을 따른다.
     */
    @Test
    @DisplayName("발신 번호가 설정되지 않으면 문자를 건너뛴다")
    void skipsWhenSenderTelIsNotConfigured() {
        new SmsRequestListener(smsService, smsSender, " ")
                .onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문"));
        new SmsRequestListener(smsService, smsSender, null)
                .onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문"));

        verify(smsService, never()).sendSystemSms(anyString(), any());
        verify(smsService, never()).sendSms(anyString(), any());
    }

    @Test
    @DisplayName("수신 번호가 없으면 발송하지 않는다")
    void skipsWhenRecipientIsMissing() {
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, SENDER_TEL);

        listener.onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "  ", "본문"));
        listener.onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", null, "본문"));

        verify(smsService, never()).sendSystemSms(anyString(), any());
        verify(smsService, never()).sendSms(anyString(), any());
    }

    @Test
    @DisplayName("[2026-11-25] 의도 키가 있는 요청은 그 키로 한 번만 접수하는 경로를 탄다")
    void keyedRequestIsAcceptedOnceByItsKey() {
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, SENDER_TEL);
        java.util.UUID key = java.util.UUID.fromString("00000000-0000-0000-0000-000000000011");

        listener.onSmsRequested(new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문", "USR_A", key));

        ArgumentCaptor<SmsDto> captor = ArgumentCaptor.forClass(SmsDto.class);
        verify(smsService).sendSmsOnce(eq(key), eq("SANCTIONER_001"), captor.capture());
        verify(smsService, never()).sendSms(anyString(), any());
        assertThat(captor.getValue().getSndngTelno()).isEqualTo(SENDER_TEL);
        assertThat(captor.getValue().getRecipients()).singleElement()
                .satisfies(recipient -> assertThat(recipient.getEsntlId()).isEqualTo("USR_A"));
    }

    @Test
    @DisplayName("[2026-11-25] 의도 키가 있는 요청의 접수 실패는 되던져 발행부가 다시 시도하게 하고, 입력 거절은 삼킨다")
    void keyedRequestPropagatesStorageFailureButNotRejection() {
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, SENDER_TEL);
        java.util.UUID key = java.util.UUID.fromString("00000000-0000-0000-0000-000000000012");
        SmsRequestedEvent event = new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문", "USR_A", key);

        doThrow(new IllegalStateException("storage down")).when(smsService).sendSmsOnce(eq(key), anyString(), any());
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> listener.onSmsRequested(event))
                .isInstanceOf(IllegalStateException.class);

        doThrow(new nuri.foundation.core.exception.BusinessException(
                nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE))
                .when(smsService).sendSmsOnce(eq(key), anyString(), any());
        assertThatCode(() -> listener.onSmsRequested(event)).doesNotThrowAnyException();
    }

    @Test
    @DisplayName("발송 실패가 발행 측으로 전파되지 않는다")
    void absorbsSendFailure() {
        SmsRequestListener listener = new SmsRequestListener(smsService, smsSender, SENDER_TEL);
        doThrow(new IllegalStateException("gateway down"))
                .when(smsService).sendSystemSms(anyString(), any(SmsDto.class));

        assertThatCode(() -> listener.onSmsRequested(
                new SmsRequestedEvent("SANCTIONER_001", "01011112222", "본문")))
                .doesNotThrowAnyException();
    }
}
