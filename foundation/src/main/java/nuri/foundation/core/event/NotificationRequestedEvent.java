package nuri.foundation.core.event;

import nuri.foundation.core.notification.NotificationTopic;

/**
 * 어떤 업무 사건이 특정 사용자에게 알릴 만한 일이 되었다.
 *
 * <p><b>왜 foundation 에 두는가</b> — 여러 도메인(결재·쪽지·게시판…)이 발행하고 notification
 * 도메인이 소비한다. 이벤트를 발행자나 소비자 어느 한쪽 패키지에 두면 반대편이 그 패키지를
 * import 하게 되어, 주입은 사라져도 <b>컴파일 의존은 그대로 남는다</b>. 그러면 교차 결합
 * census 의 숫자만 내려가고 실제로는 어느 도메인도 떼어 낼 수 없다(AGENTS H2 — 신호 은폐).
 * {@link PostCommentCountChangedEvent} 가 comment↔board 를 떼어 놓은 것과 같은 자리다.
 *
 * <p>업무 트랜잭션 안에서 동기로 발행한다. 소비자는 알림과 전달 의도를 같은 트랜잭션에
 * 저장하며, 외부 전달만 커밋된 작업으로 재시도한다. 재발행은 같은 eventId를 보존한다.
 *
 * @param topic           알림의 종류. 받는 사람이 끈 종류면 알림을 만들지 않는다(보낸 업무의 결과는 달라지지 않는다)
 * @param receiverEsntlId 수신자 고유 ID(esntlId). {@code tb_user_noti.rcvr_id} 축과 같다 —
 *                        loginId 를 넣으면 알림이 아무에게도 보이지 않는다
 * @param title           알림 제목({@code noti_ttl_nm}, 100자)
 * @param content         알림 본문({@code noti_cn}, 4000자)
 * @param linkUrl         눌렀을 때 이동할 내부 경로. 없으면 {@code null}
 */
public record NotificationRequestedEvent(
        java.util.UUID eventId,
        NotificationTopic topic,
        String receiverEsntlId,
        String title,
        String content,
        String linkUrl
) implements DomainEvent {

    public NotificationRequestedEvent {
        java.util.Objects.requireNonNull(eventId, "eventId");
        java.util.Objects.requireNonNull(topic, "topic");
    }

    public NotificationRequestedEvent(NotificationTopic topic, String receiverEsntlId, String title, String content, String linkUrl) {
        this(java.util.UUID.randomUUID(), topic, receiverEsntlId, title, content, linkUrl);
    }

    /** 수신자가 없으면 알림을 만들 수 없다 — 발행 측에서 걸러야 하지만 소비 측도 방어한다. */
    public boolean hasReceiver() {
        return receiverEsntlId != null && !receiverEsntlId.isBlank();
    }
}
