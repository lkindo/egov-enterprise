package nuri.business.service.board;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/** 게시판이 보내는 알림의 종류. */
@Component
public class BoardNotificationTopics implements NotificationTopicProvider {

    public static final NotificationTopic COMMENT = NotificationTopic.declinable("BBS_COMMENT", "내 글의 댓글",
            "쓴 글에 댓글이 달린 때. 꺼도 글에서 댓글을 볼 수 있습니다.");

    @Override
    public String category() {
        return "BOARD";
    }

    @Override
    public String categoryName() {
        return "게시판";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(COMMENT);
    }
}
