package nuri.business.service.deptjob;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.springframework.stereotype.Component;

/**
 * 업무 관리가 보내는 알림의 종류. 업무 화면에는 변경 이력이 없어, 해야 할 일이 달라지는 변경은 댓글과 나눠 끌 수 없게 둔다. 담당자의
 * 계정이 삭제돼 등록자에게 돌아온 업무는 마감 미리 알림이 유일한 안내다.
 */
@Component
public class DeptJobNotificationTopics implements NotificationTopicProvider {

    static final NotificationTopic CHANGE = NotificationTopic.always("JOB_CHANGE", "업무 배정과 변경",
            "업무를 맡거나 담당에서 빠지거나, 완료되거나 완료가 취소되거나, 마감일이 바뀐 때");
    static final NotificationTopic DEADLINE = NotificationTopic.always("JOB_DEADLINE", "마감 미리 알림",
            "맡은 업무의 마감 하루 전과 당일 오전");
    static final NotificationTopic COMMENT = NotificationTopic.declinable("JOB_COMMENT", "업무의 댓글",
            "등록했거나 맡은 업무에 댓글이 달린 때. 꺼도 업무 상세에서 볼 수 있습니다.");

    @Override
    public String category() {
        return "DEPT_JOB";
    }

    @Override
    public String categoryName() {
        return "업무";
    }

    @Override
    public List<NotificationTopic> topics() {
        return List.of(CHANGE, DEADLINE, COMMENT);
    }
}
