package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;
import nuri.business.domain.schedule.AttendanceResponse;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeId;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.schedule.dto.ScheduleOccurrenceDto;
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
    private final ScheduleAttendees attendees;

    public ScheduleAttendanceService(ScheduleRepository scheduleRepository, ScheduleAttendeeRepository attendeeRepository,
            UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.scheduleRepository = scheduleRepository;
        this.attendeeRepository = attendeeRepository;
        this.attendees = new ScheduleAttendees(attendeeRepository, userRepository, eventPublisher);
    }

    /**
     * 참석이나 불참으로 답한다. 일정 행을 잠근 다음 버전과 참석자인지를 본다 — 참석자 행만 바뀌는 저장은 일정의 버전 대조가 막아 주지
     * 않으므로, 잠그지 않으면 옛 시각을 보고 누른 참석이 방금 바뀐 시각에 대한 답으로 남는다.
     */
    @Transactional
    public void respond(Long schdlSn, String response, Integer version) {
        SecurityUtil.assertPermission("SCHEDULE_READ");
        respondAsAttendee(schdlSn, response, version, List.of());
    }

    /** 화면이 고른 이후 회차에도 같은 답을 한다. 하나라도 그 사이 바뀌었으면 아무것도 저장하지 않는다. */
    @Transactional
    public void respondFollowing(Long schdlSn, String response, Integer version, List<ScheduleOccurrenceDto> following) {
        SecurityUtil.assertPermission("SCHEDULE_READ");
        respondAsAttendee(schdlSn, response, version, following);
    }

    private void respondAsAttendee(Long schdlSn, String response, Integer version, List<ScheduleOccurrenceDto> following) {
        String esntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        Schedule schedule = scheduleRepository.findById(schdlSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        String registrar = AttendanceResponse.DECLINE.equals(response) ? attendees.registrarOf(schedule).orElse(null) : null;
        LockedUsers lockedUsers = attendees.lock(peopleToLock(registrar, following.isEmpty() ? null : esntlId));
        try {
            scheduleRepository.refreshForUpdate(schedule);
        } catch (ObjectRetrievalFailureException deletedWhileWaiting) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        ScheduleAttendee mine = attendeeRepository.findById(new ScheduleAttendeeId(schdlSn, esntlId))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        EntityVersions.assertCurrent(version, schedule.getVersion());

        LocalDateTime now = ServiceTime.now();
        ScheduleNotices notices = new ScheduleNotices();
        List<Schedule> others = lockFollowing(schedule, following);
        String before = mine.getAtndRspnsCd();
        answer(schedule, mine, response, registrar, now, notices);
        for (Schedule other : others) {
            ScheduleAttendee row = attendeeRepository.findById(new ScheduleAttendeeId(other.getSchdlSn(), esntlId))
                    .filter(found -> AttendanceResponse.follows(found.getAtndRspnsCd(), before))
                    .orElseThrow(() -> ScheduleFollowing.changed("이후 일정의 참석 여부가 그 사이 바뀌었습니다. 다시 불러온 뒤 확인해 주세요."));
            answer(other, row, response, registrar, now, notices);
        }
        attendees.send(notices, lockedUsers);
    }

    /** 여러 회차에 답할 때는 답하는 사람도 잠근다. 계정 삭제가 그 사람의 참석자 행을 한꺼번에 지우는 일과 서로 기다리지 않게 한다. */
    private static List<String> peopleToLock(String... people) {
        return Stream.of(people).filter(Objects::nonNull).toList();
    }

    /** 시각과 길이도 지금 일정과 같아야 한다. 화면은 같은 회차만 고르므로 다르면 보지 않은 시각에 답하는 것이다. */
    private List<Schedule> lockFollowing(Schedule opened, List<ScheduleOccurrenceDto> following) {
        if (following.isEmpty()) {
            return List.of();
        }
        List<Schedule> rows = scheduleRepository.findBySchdlSnInOrderBySchdlSnAsc(
                following.stream().map(ScheduleOccurrenceDto::schdlSn).toList());
        ScheduleFollowing.assertAsSeen(opened, following, rows.stream().map(ScheduleRepository.Occurrence::of).toList());
        ScheduleContents mine = ScheduleContents.of(opened, List.of());
        if (!rows.stream().allMatch(row -> ScheduleContents.of(row, List.of()).sameTimes(mine))) {
            throw ScheduleFollowing.changed("시각이 다른 이후 일정이 있어 저장하지 않았습니다. 다시 불러온 뒤 확인해 주세요.");
        }
        return rows;
    }

    private static void answer(Schedule schedule, ScheduleAttendee attendee, String response, String registrar,
            LocalDateTime now, ScheduleNotices notices) {
        if (response.equals(attendee.getAtndRspnsCd())) {
            return;
        }
        attendee.respond(response, now);
        if (registrar != null && !ScheduleAttendees.endedAt(schedule.period(), now)) {
            notices.add(ScheduleNotices.Kind.DECLINED, List.of(registrar), ScheduleNotices.Occurrence.of(schedule));
        }
    }
}
