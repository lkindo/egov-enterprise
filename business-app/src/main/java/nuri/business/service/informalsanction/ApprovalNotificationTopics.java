package nuri.business.service.informalsanction;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 결재가 보내는 알림의 종류. 결재선에서 빠진 사람은 결재선 행이 지워져 문서를 다시 찾을 수 없으므로 그 알림은 끌 수 없다. */
@Component
public class ApprovalNotificationTopics implements NotificationTopicProvider {

    public static final NotificationTopic TODO = NotificationTopic.always("APRV_TODO", "내가 처리할 결재",
            "결재할 차례가 되거나, 보완을 요청받거나, 요청한 보완의 답이 온 때");
    public static final NotificationTopic RESULT = NotificationTopic.always("APRV_RESULT", "결재 결과와 내 결재의 변동",
            "올린 결재가 끝나거나, 대리결재자가 대신 처리하거나, 결재할 문서가 바뀌거나 처리할 필요가 없어진 때");
    public static final NotificationTopic REFERENCE = NotificationTopic.declinable("APRV_REF", "참조 문서",
            "참조로 지정되거나 참조로 받은 문서의 결재가 끝난 때. 꺼도 결재함의 참조된 결재에서 볼 수 있습니다.");

    @Override
    public String category() {
        return "APPROVAL";
    }

    @Override
    public String categoryName() {
        return "결재";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(TODO, RESULT, REFERENCE);
    }
}
