package nuri.business.service.report;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 업무 보고가 보내는 알림의 종류. 보고를 지우면 의견도 함께 사라지므로 삭제 알림은 끌 수 없다. */
@Component
public class WorkReportNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic ARRIVED = NotificationTopic.declinable("RPT_ARRIVED", "보고 도착",
            "나를 받는 사람으로 정한 업무 보고가 온 때. 끄면 보고함을 띄워 둔 동안 새 보고가 저절로 나타나지 않습니다.");
    static final NotificationTopic OPINION = NotificationTopic.declinable("RPT_OPINION", "보고의 의견",
            "보낸 업무 보고에 의견이 달리거나 바뀐 때. 꺼도 보고함에서 볼 수 있습니다.");
    static final NotificationTopic REMOVED = NotificationTopic.always("RPT_REMOVED", "보고 삭제",
            "의견이 달린 업무 보고를 관리자가 삭제한 때");

    @Override
    public String category() {
        return "WORK_REPORT";
    }

    @Override
    public String categoryName() {
        return "업무 보고";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(ARRIVED, OPINION, REMOVED);
    }
}
