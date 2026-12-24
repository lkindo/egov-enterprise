package nuri.business.service.sms;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 문자 발송이 보낸 사람에게 알리는 종류. 같은 사건 번호로 다시 요청하므로 끌 수 없다. */
@Component
public class SmsNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic FAILED = NotificationTopic.always("SMS_FAILED", "문자 발송 실패",
            "보낸 문자가 실패했거나 처리가 중단된 때");

    @Override
    public String category() {
        return "SMS";
    }

    @Override
    public String categoryName() {
        return "문자";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(FAILED);
    }
}
