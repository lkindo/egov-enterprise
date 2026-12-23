package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import nuri.business.domain.schedule.AttendanceResponse;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeId;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.schedule.dto.ScheduleInvitationDto;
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
        respondAsAttendee(schdlSn, response, version, null, List.of());
    }

    /**
     * 화면이 고른 이후 회차에도 같은 답을 한다. {@code seen} 은 화면이 본 지금 일정의 내 답이다. 일정이나 내 답이 하나라도 그 사이
     * 바뀌었으면 아무것도 저장하지 않는다 — 다른 창에서 방금 한 답을 모르고 뒤집지 않게 한다.
     */
    @Transactional
    public void respondFollowing(Long schdlSn, String response, Integer version, String seen, List<ScheduleInvitationDto> following) {
        SecurityUtil.assertPermission("SCHEDULE_READ");
        respondAsAttendee(schdlSn, response, version, seen, following);
    }

    private void respondAsAttendee(Long schdlSn, String response, Integer version, String seen, List<ScheduleInvitationDto> following) {
        String esntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        Schedule schedule = scheduleRepository.findById(schdlSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        assertMyInvitations(following, esntlId);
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
        if (!following.isEmpty() && !mine.getAtndRspnsCd().equals(seen)) {
            throw ScheduleFollowing.changed();
        }
        List<Schedule> others = lockFollowing(schedule, following, now);
        // 답은 일정 행을 잠근 채 바꾸므로, 잠근 뒤에 다시 본 답은 저장할 때까지 그대로다.
        assertMyInvitations(following, esntlId);
        answer(schedule, mine, response, registrar, now, notices);
        for (Schedule other : others) {
            answer(other, attendeeRepository.findById(new ScheduleAttendeeId(other.getSchdlSn(), esntlId)).orElseThrow(ScheduleFollowing::changed),
                    response, registrar, now, notices);
        }
        attendees.send(notices, lockedUsers);
    }

    /** 여러 회차에 답할 때는 답하는 사람도 잠근다. 계정 삭제가 그 사람의 참석자 행을 한꺼번에 지우는 일과 서로 기다리지 않게 한다. */
    private static List<String> peopleToLock(String... people) {
        return Stream.of(people).filter(Objects::nonNull).toList();
    }

    /**
     * 내가 참석자인 회차이고 내 답도 화면이 본 그대로인가. 다른 확인보다 먼저 해서, 초대받지 않은 회차의 번호를 넣어도 그 일정을 잠그거나
     * 있는지를 답에서 알아내지 못하게 한다.
     */
    private void assertMyInvitations(List<ScheduleInvitationDto> following, String esntlId) {
        if (following.isEmpty()) {
            return;
        }
        Map<Long, String> answers = attendeeRepository.findResponses(following.stream().map(ScheduleInvitationDto::schdlSn).toList(), esntlId)
                .stream().collect(Collectors.toMap(ScheduleAttendeeRepository.ResponseOf::schdlSn, ScheduleAttendeeRepository.ResponseOf::atndRspnsCd));
        if (!following.stream().allMatch(item -> item.atndRspnsCd().equals(answers.get(item.schdlSn())))) {
            throw ScheduleFollowing.changed();
        }
    }

    /** 시각과 길이도 지금 일정과 같아야 한다. 화면은 같은 회차만 고르므로 다르면 보지 않은 시각에 답하는 것이다. */
    private List<Schedule> lockFollowing(Schedule opened, List<ScheduleInvitationDto> following, LocalDateTime now) {
        if (following.isEmpty()) {
            return List.of();
        }
        List<Schedule> rows = scheduleRepository.findBySchdlSnInOrderBySchdlSnAsc(
                following.stream().map(ScheduleInvitationDto::schdlSn).toList());
        ScheduleFollowing.assertAsSeen(opened, following.stream().map(item -> new ScheduleOccurrenceDto(item.schdlSn(), item.version())).toList(), rows.stream().map(ScheduleRepository.Occurrence::of).toList());
        ScheduleContents mine = ScheduleContents.of(opened, List.of());
        if (!rows.stream().allMatch(row -> ScheduleContents.of(row, List.of()).sameTimes(mine))) {
            throw ScheduleFollowing.changed();
        }
        ScheduleFollowing.assertNotEnded(rows, now);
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
