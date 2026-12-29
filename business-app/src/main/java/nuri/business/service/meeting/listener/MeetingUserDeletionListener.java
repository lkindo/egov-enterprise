package nuri.business.service.meeting.listener;

import java.time.LocalDateTime;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.meeting.MeetingAttendeeRepository;
import nuri.business.domain.meeting.MeetingChangeRepository;
import nuri.business.domain.meeting.MeetingRepository;
import nuri.business.domain.meeting.MeetingTodoRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 계정을 지우기 전에 그 사람을 회의록에서 뗀다. 회의록과 정한 일은 남긴다.
 *
 * <p>지울 사람의 행은 이미 잠겨 있다. 회의록을 바꾸는 저장도 사용자를 먼저 잠그므로 여기서 회의 행을 고쳐도 서로 기다리지 않는다.</p>
 */
@Component
@RequiredArgsConstructor
public class MeetingUserDeletionListener {

    private final MeetingRepository meetings;
    private final MeetingAttendeeRepository attendees;
    private final MeetingTodoRepository todos;
    private final MeetingChangeRepository changes;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }
        String actorLoginId = SecurityUtil.getCurrentLoginId().orElse("SYSTEM");
        LocalDateTime now = ServiceTime.now();
        meetings.releaseAuthors(esntlIds, actorLoginId, now);
        attendees.removeEverywhere(esntlIds);
        todos.releaseAssignees(esntlIds, actorLoginId, now);
        changes.releaseActors(esntlIds, actorLoginId, now);
    }
}
