package nuri.business.service.event;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 행사가 보내는 알림의 종류. */
@Component
public class EventNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic RESULT = NotificationTopic.always("EVNT_RESULT", "참가 신청 결과",
            "행사 참가 신청이 승인되거나 반려된 때");

    @Override
    public String category() {
        return "EVENT";
    }

    @Override
    public String categoryName() {
        return "행사";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(RESULT);
    }
}
