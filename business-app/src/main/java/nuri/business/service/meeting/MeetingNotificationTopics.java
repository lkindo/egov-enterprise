package nuri.business.service.meeting;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 회의록이 보내는 알림의 종류. 정한 일과 맡은 일을 모르고 지나가지 않도록 모두 끌 수 없다. */
@Component
public class MeetingNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic CONFIRMED = NotificationTopic.always("MTG_CFMTN", "회의록 확정", "내가 참석한 회의의 회의록이 확정되거나 다시 확정된 때");
    static final NotificationTopic REOPENED = NotificationTopic.always("MTG_REOPEN", "회의록 다시 열림", "내가 참석한 회의의 회의록을 고치려고 다시 연 때");
    static final NotificationTopic TODO = NotificationTopic.always("MTG_TODO", "회의에서 맡은 할 일", "확정된 회의록에 내가 맡은 할 일이 있는 때");

    @Override
    public String category() {
        return "MEETING";
    }

    @Override
    public String categoryName() {
        return "회의록";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(CONFIRMED, REOPENED, TODO);
    }
}
