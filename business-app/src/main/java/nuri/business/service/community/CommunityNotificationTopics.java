package nuri.business.service.community;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 커뮤니티가 보내는 알림의 종류. 반려한 신청은 행이 지워져 화면에 남지 않으므로 결과 알림도 끌 수 없다. */
@Component
public class CommunityNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic APPLY = NotificationTopic.always("CMNTY_APPLY", "가입 신청 처리",
            "승인을 맡은 커뮤니티에 가입 신청이 들어온 때");
    static final NotificationTopic RESULT = NotificationTopic.always("CMNTY_RESULT", "내 가입 결과",
            "가입 신청이 승인되거나 반려된 때");

    @Override
    public String category() {
        return "COMMUNITY";
    }

    @Override
    public String categoryName() {
        return "커뮤니티";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(APPLY, RESULT);
    }
}
