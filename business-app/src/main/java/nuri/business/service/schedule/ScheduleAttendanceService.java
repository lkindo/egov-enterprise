package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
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

    /** 화면이 본 것과 달라졌다는 뜻의 거절. 함께 답할 때는 무엇이 달라졌는지 가려 말하지 않는다. */
    private static final Set<CommonErrorCode> CHANGED_MEANWHILE = Set.of(CommonErrorCode.RESOURCE_NOT_FOUND,
            CommonErrorCode.CONCURRENT_MODIFICATION);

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
     * 바뀌었으면 아무것도 저장하지 않는다 — 다른 창에서 방금 한 답을 모르고 뒤집지 않게 한다. 지금 일정에서 난 거절도 같은 말로 바꾼다.
     */
    @Transactional
    public void respondFollowing(Long schdlSn, String response, Integer version, String seen, List<ScheduleInvitationDto> following) {
        SecurityUtil.assertPermission("SCHEDULE_READ");
        try {
            respondAsAttendee(schdlSn, response, version, seen, following);
        } catch (BusinessException refused) {
            throw CHANGED_MEANWHILE.contains(refused.getErrorCode()) ? ScheduleFollowing.changed() : refused;
        }
    }

    private void respondAsAttendee(Long schdlSn, String response, Integer version, String seen, List<ScheduleInvitationDto> following) {
        String esntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        assertMyInvitations(schdlSn, seen, following, esntlId);
        Schedule schedule = scheduleRepository.findById(schdlSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        String registrar = AttendanceResponse.DECLINE.equals(response) ? attendees.registrarOf(schedule).orElse(null) : null;
        LockedUsers lockedUsers = attendees.lock(peopleToLock(registrar, following.isEmpty() ? null : esntlId));
        try {
            scheduleRepository.refreshForUpdate(schedule);
        } catch (ObjectRetrievalFailureException deletedWhileWaiting) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        // 함께 답할 때는 앞에서 참석자임을 보았으므로, 여기서 없으면 기다리는 사이 빠진 것이다.
        ScheduleAttendee mine = attendeeRepository.findById(new ScheduleAttendeeId(schdlSn, esntlId)).orElseThrow(() ->
                following.isEmpty() ? new BusinessException(CommonErrorCode.ACCESS_DENIED) : ScheduleFollowing.changed());
        EntityVersions.assertCurrent(version, schedule.getVersion());

        List<Schedule> others = lockFollowing(schedule, following);
        // 답은 일정 행을 잠근 채 바꾸므로, 잠근 뒤에 다시 본 답은 저장할 때까지 그대로다. 시각도 기다린 뒤의 것이어야 그 사이 끝난 회차를 가린다.
        assertMyInvitations(schdlSn, seen, following, esntlId);
        LocalDateTime now = ServiceTime.now();
        ScheduleFollowing.assertNotEnded(others, now);
        ScheduleNotices notices = new ScheduleNotices();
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
     * 모두 내가 참석자인 회차이고 내 답도 화면이 본 그대로인가. 다르게 답해 둔 회차는 옮기지 않는다. 다른 확인보다 먼저 해서, 초대받지 않은
     * 회차의 번호를 넣어도 그 일정을 잠그거나 있는지를 답에서 알아내지 못하게 한다. 번호 순서도 잠그기 전에 본다 — 뒤 번호를 지금 일정으로
     * 보내면 두 사람이 서로 거꾸로 잠근다.
     */
    private void assertMyInvitations(Long schdlSn, String seen, List<ScheduleInvitationDto> following, String esntlId) {
        if (following.isEmpty()) {
            return;
        }
        List<Long> numbers = Stream.concat(Stream.of(schdlSn), following.stream().map(ScheduleInvitationDto::schdlSn)).toList();
        Map<Long, String> answers = attendeeRepository.findResponses(numbers, esntlId).stream()
                .collect(Collectors.toMap(ScheduleAttendeeRepository.ResponseOf::schdlSn, ScheduleAttendeeRepository.ResponseOf::atndRspnsCd));
        boolean asSeen = numbers.stream().distinct().count() == numbers.size() && Objects.equals(seen, answers.get(schdlSn))
                && following.stream().allMatch(item -> item.schdlSn() > schdlSn && item.atndRspnsCd().equals(answers.get(item.schdlSn()))
                && AttendanceResponse.follows(item.atndRspnsCd(), seen));
        if (!asSeen) {
            throw ScheduleFollowing.changed();
        }
    }

    /** 시각과 길이도 지금 일정과 같아야 한다. 화면은 같은 회차만 고르므로 다르면 보지 않은 시각에 답하는 것이다. */
    private List<Schedule> lockFollowing(Schedule opened, List<ScheduleInvitationDto> following) {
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
