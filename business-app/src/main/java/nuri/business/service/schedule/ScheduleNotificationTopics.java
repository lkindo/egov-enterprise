package nuri.business.service.schedule;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 일정이 보내는 알림의 종류. 둘이 만나는 일정에서 상대의 불참을 모르면 헛걸음하므로 불참 알림은 끌 수 없다. */
@Component
public class ScheduleNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic CHANGE = NotificationTopic.always("SCHDL_CHANGE", "일정 초대와 변경",
            "일정에 초대되거나 제외되거나, 날짜·시각·장소가 바뀌거나, 일정이 취소된 때");
    static final NotificationTopic ANSWER = NotificationTopic.always("SCHDL_ANSWER", "참석자의 불참",
            "등록한 일정에 참석자가 불참으로 답한 때");
    static final NotificationTopic REMIND = NotificationTopic.declinable("SCHDL_REMIND", "시작 미리 알림",
            "일정마다 등록자가 정한 때. 끄면 모든 일정의 시작 알림이 오지 않습니다.");

    @Override
    public String category() {
        return "SCHEDULE";
    }

    @Override
    public String categoryName() {
        return "일정";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(CHANGE, ANSWER, REMIND);
    }
}
