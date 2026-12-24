package nuri.business.service.memoreport;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/**
 * 메모 보고가 보내는 알림의 종류. 지시할 수 있는 사람은 받는 사람 하나뿐이고, 지시를 기다리는 보고인지 나누기만 하는 보고인지 구별하는
 * 값이 없으므로 도착 알림도 끌 수 없다.
 */
@Component
public class MemoReportNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic ARRIVED = NotificationTopic.always("MEMO_ARRIVED", "메모 보고 도착",
            "메모 보고를 받은 때");
    static final NotificationTopic ORDER = NotificationTopic.always("MEMO_ORDER", "지시",
            "보낸 메모 보고에 지시가 달리거나 바뀐 때, 지시가 달린 메모 보고가 삭제된 때");

    @Override
    public String category() {
        return "MEMO_REPORT";
    }

    @Override
    public String categoryName() {
        return "메모 보고";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(ARRIVED, ORDER);
    }
}
