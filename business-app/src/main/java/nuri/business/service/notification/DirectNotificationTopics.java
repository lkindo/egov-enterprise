package nuri.business.service.notification;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 업무를 거치지 않고 알림 API 로 바로 만드는 알림의 종류. 종류는 서버가 정하고 요청으로 받지 않는다. */
@Component
public class DirectNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic SENT = NotificationTopic.always("DIRECT_SENT", "직접 보낸 알림",
            "관리자가 알림 센터의 알림 보내기로 알림을 보낸 때");

    @Override
    public String category() {
        return "DIRECT";
    }

    @Override
    public String categoryName() {
        return "안내";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(SENT);
    }
}
