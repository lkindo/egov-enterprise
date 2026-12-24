package nuri.business.service.note;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 쪽지가 보내는 알림의 종류. */
@Component
public class NoteNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic ARRIVED = NotificationTopic.declinable("NOTE_ARRIVED", "새 쪽지",
            "쪽지를 받은 때. 꺼도 쪽지함에서 읽지 않은 쪽지를 볼 수 있습니다.");

    @Override
    public String category() {
        return "NOTE";
    }

    @Override
    public String categoryName() {
        return "쪽지";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(ARRIVED);
    }
}
