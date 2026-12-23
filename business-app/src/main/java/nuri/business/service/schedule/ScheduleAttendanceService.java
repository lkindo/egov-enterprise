package nuri.business.service.schedule;

import java.util.List;
import nuri.business.domain.schedule.AttendanceResponse;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeId;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.orm.ObjectRetrievalFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 참석자의 응답. 본인 것만 바꾸며 일정의 버전은 올리지 않는다. */
@Service
@Transactional(readOnly = true)
public class ScheduleAttendanceService {

    private final ScheduleRepository scheduleRepository;
    private final ScheduleAttendeeRepository attendeeRepository;
    private final UserRepository userRepository;
    private final ScheduleAttendees attendees;

    public ScheduleAttendanceService(ScheduleRepository scheduleRepository, ScheduleAttendeeRepository attendeeRepository,
            UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.scheduleRepository = scheduleRepository;
        this.attendeeRepository = attendeeRepository;
        this.userRepository = userRepository;
        this.attendees = new ScheduleAttendees(attendeeRepository, userRepository, eventPublisher);
    }

    /**
     * 참석이나 불참으로 답한다. 일정 행을 잠근 다음 버전과 참석자인지를 본다 — 참석자 행만 바뀌는 저장은 일정의 버전 대조가 막아 주지
     * 않으므로, 잠그지 않으면 옛 시각을 보고 누른 참석이 방금 바뀐 시각에 대한 답으로 남는다.
     */
    @Transactional
    public void respond(Long schdlSn, String response, Integer version) {
        SecurityUtil.assertPermission("SCHEDULE_READ");
        String esntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        Schedule schedule = scheduleRepository.findById(schdlSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        String registrar = AttendanceResponse.DECLINE.equals(response) ? attendees.registrarOf(schedule).orElse(null) : null;
        LockedUsers lockedUsers = attendees.lock(registrar == null ? List.of() : List.of(registrar));
        try {
            scheduleRepository.refreshForUpdate(schedule);
        } catch (ObjectRetrievalFailureException deletedWhileWaiting) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        ScheduleAttendee attendee = attendeeRepository.findById(new ScheduleAttendeeId(schdlSn, esntlId))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        EntityVersions.assertCurrent(version, schedule.getVersion());
        if (response.equals(attendee.getAtndRspnsCd())) {
            return;
        }
        attendee.respond(response, ServiceTime.now());
        if (registrar != null && !ScheduleAttendees.endedAt(schedule.period(), ServiceTime.now())) {
            String name = userRepository.findByEsntlId(esntlId).map(user -> user.getUserNm()).orElse("참석자");
            attendees.tellDeclined(schedule, name, lockedUsers, registrar);
        }
    }
}
