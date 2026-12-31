package nuri.business.service.sms;

public interface SmsSender {

    /**
     * Sends an SMS message.
     *
     * @param recipientPhone the recipient's phone number
     * @param message the message content
     * @param senderPhone the sender's phone number
     * @return acceptance remains PENDING; POST never proves final delivery
     */
    SmsGatewayResult send(String recipientPhone, String message, String senderPhone);

    /** Safe read-only reconciliation. Implementations must never resend from this method. */
    default SmsGatewayResult query(String requestId, String messageId, String recipientPhone) {
        return SmsGatewayResult.unknown(SmsGatewayResult.Reason.LOOKUP_FAILED);
    }

    /** Registered deployment sender, used as the form default when a real provider is configured. */
    default String registeredSender() {
        return null;
    }

    /**
     * 이 배포에 <b>실제 발송 게이트웨이</b>가 연결돼 있는가.
     *
     * <p>발송하지 않는 구현({@code LoggingSmsSender}, {@code UnavailableSmsSender})이면 접수는 되지만 수신자 결과가 전부
     * 'F' 가 된다. 발송 파이프라인은 정상이라 이는 장애가 아니라 <b>배포 형상</b>이고, 형상은 보내 보기 전에 알려야 한다.
     *
     * <p>기본값이 {@code false} 인 것은 이 메서드를 잊은 새 구현체가 "연결됨"으로 보여 관리자가 전달을 기대하지 않게 하려는
     * 것이다(거짓 안심은 침묵보다 나쁘다). 실제 공급자 어댑터만 {@code true} 를 명시적으로 선언한다.
     *
     * @return 실제 공급자 게이트웨이가 연결돼 있으면 {@code true}
     */
    default boolean isDeliveryConfigured() {
        return false;
    }

    /**
     * 이 게이트웨이가 본문을 보낼 수 없는가(길이·문자 집합, 예: SENS 2,000바이트·EUC-KR). 접수할 때 물어, 보낼 수 없는 본문을
     * 접수 단계에서 알린다(접수된 뒤 수신자 결과가 모두 실패로 끝나지 않게). 기본값은 false(가리지 않음)다 — 발송하지 않는
     * 구현(기록·미연결)은 본문을 가리지 않는다. 거부 쪽을 true 로 둔 것은 시험의 목(기본 메서드에 false)이 실제 기본값과 같은
     * 뜻이 되게 하려는 것이다.
     */
    default boolean rejectsMessage(String message) {
        return false;
    }

    /** 이 게이트웨이가 해당 발신번호를 거부하는가(예: SENS 사전 등록 발신번호 불일치). */
    default boolean rejectsSender(String senderPhone) {
        return false;
    }
}
