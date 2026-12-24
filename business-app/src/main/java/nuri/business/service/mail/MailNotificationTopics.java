package nuri.business.service.mail;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 메일 발송이 보낸 사람에게 알리는 종류. 같은 사건 번호로 다시 요청하므로 끌 수 없다. */
@Component
public class MailNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic FAILED = NotificationTopic.always("MAIL_FAILED", "메일 발송 실패",
            "보낸 메일이 실패했거나 도착했는지 알 수 없는 때");

    @Override
    public String category() {
        return "MAIL";
    }

    @Override
    public String categoryName() {
        return "메일";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(FAILED);
    }
}
