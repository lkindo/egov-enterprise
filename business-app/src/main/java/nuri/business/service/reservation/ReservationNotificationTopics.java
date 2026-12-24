package nuri.business.service.reservation;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 예약이 보내는 알림의 종류. */
@Component
public class ReservationNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic CHANGE = NotificationTopic.always("RSVT_CHANGE", "내 예약의 변경",
            "담당자가 내 예약을 바꾸거나 취소한 때");

    @Override
    public String category() {
        return "RESERVATION";
    }

    @Override
    public String categoryName() {
        return "예약";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(CHANGE);
    }
}
