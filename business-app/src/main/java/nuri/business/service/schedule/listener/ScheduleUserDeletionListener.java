package nuri.business.service.schedule.listener;

import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.service.user.event.UserDeletionEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 계정을 지우기 전에 그 사람의 참석자 행을 지운다. 일정의 버전은 올리지 않는다 — 올리려면 그 사람이 참석한 일정을 모두 잠가야 한다.
 */
@Component
@RequiredArgsConstructor
public class ScheduleUserDeletionListener {

    private final ScheduleAttendeeRepository attendeeRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }
        attendeeRepository.deleteByAttendeeIn(esntlIds);
    }
}
