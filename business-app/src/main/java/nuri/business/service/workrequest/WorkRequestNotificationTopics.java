package nuri.business.service.workrequest;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 업무 요청이 보내는 알림의 종류. 모르고 지나가면 요청한 사람이나 처리할 사람이 기다리게 되어 모두 끌 수 없다. */
@Component
public class WorkRequestNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic ARRIVED = NotificationTopic.always("DMND_ARRIVED", "새 요청",
            "내가 담당하는 창구에 요청이 새로 오거나, 다른 창구에서 넘어오거나, 다시 열려 접수를 기다리는 때");
    static final NotificationTopic RESULT = NotificationTopic.always("DMND_RESULT", "요청 처리",
            "내 요청의 담당자가 정해지거나 바뀐 때, 넘어가거나 반려되거나 완료된 때, 내가 맡을 요청이 정해진 때");
    static final NotificationTopic TALK = NotificationTopic.always("DMND_TALK", "요청 대화",
            "내 요청이나 내가 맡은 요청에 상대가 말을 남긴 때. 맡은 사람이 없으면 창구의 담당자가 모두 받습니다");
    static final NotificationTopic DESK = NotificationTopic.always("DMND_DESK", "창구 담당",
            "요청 창구의 담당자가 바뀐 때, 내가 맡던 요청을 다른 담당자나 창구가 맡게 된 때");

    @Override
    public String category() {
        return "WORK_REQUEST";
    }

    @Override
    public String categoryName() {
        return "업무 요청";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(ARRIVED, RESULT, TALK, DESK);
    }
}
