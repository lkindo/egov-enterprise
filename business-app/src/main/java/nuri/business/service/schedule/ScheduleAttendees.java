package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.SchedulePeriod;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.user.NotificationReceivers;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.context.ApplicationEventPublisher;

/**
 * 일정의 참석자를 정하고 바뀐 일을 알린다. 일정 저장·삭제·응답·미리 알림이 함께 쓴다.
 *
 * <p>잠그는 순서는 첨부 → 사용자(내부 번호 오름차순) → 일정 → 참석자다. 부르는 쪽은 잠근 사람({@link LockedUsers})만 넘긴다.</p>
 */
final class ScheduleAttendees {

    static final String READ_PERMISSION = "SCHEDULE_READ";
    static final int MAX_ATTENDEES = 50;

    private static final String CALENDAR_URL = "/smart-toolkit/schedule";

    private final ScheduleAttendeeRepository repository;
    private final NotificationReceivers receivers;
    private final UserRepository userRepository;
    private final ApplicationEventPublisher eventPublisher;

    ScheduleAttendees(ScheduleAttendeeRepository repository, UserRepository userRepository,
            ApplicationEventPublisher eventPublisher) {
        this.repository = Objects.requireNonNull(repository, "repository");
        this.userRepository = Objects.requireNonNull(userRepository, "userRepository");
        this.receivers = new NotificationReceivers(userRepository);
        this.eventPublisher = Objects.requireNonNull(eventPublisher, "eventPublisher");
    }

    /** 고치기 전의 일정. 제외된 사람에게는 이 내용만 알린다. */
    record Before(String name, SchedulePeriod period, String place) {
        static Before of(Schedule schedule) {
            return new Before(schedule.getSchdlNm(), schedule.period(), blankToNull(schedule.getSchdlPlcNm()));
        }
    }

    /** 잠근 뒤 다시 읽은 참석자를 요청과 견준 결과. */
    record Change(List<String> added, List<ScheduleAttendee> removed, List<ScheduleAttendee> kept) {
        boolean isEmpty() {
            return added.isEmpty() && removed.isEmpty();
        }
    }

    Optional<String> registrarOf(Schedule schedule) {
        return receivers.esntlIdOf(schedule.getFrstRgtrId());
    }

    Optional<String> registrarOf(String registrarLoginId) {
        return receivers.esntlIdOf(registrarLoginId);
    }

    List<String> idsOf(Long schdlSn) {
        return repository.findAttendeeIds(schdlSn);
    }

    LockedUsers lock(Collection<String> esntlIds) {
        return receivers.lockInOrder(esntlIds);
    }

    /** 요청한 참석자. 중복과 등록자를 뺀다. 요청하지 않았으면(유지) null 이다. */
    static List<String> requested(List<String> attendeeIds, String registrarEsntlId) {
        if (attendeeIds == null) {
            return null;
        }
        Set<String> ids = attendeeIds.stream().filter(Objects::nonNull).map(String::trim).filter(id -> !id.isEmpty())
                .collect(Collectors.toCollection(LinkedHashSet::new));
        ids.remove(registrarEsntlId);
        if (ids.size() > MAX_ATTENDEES) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "참석자는 " + MAX_ATTENDEES + "명까지 지정할 수 있습니다.");
        }
        return List.copyOf(ids);
    }

    /** 일정 행을 잠근 뒤 부른다. 새로 넣는 사람만 자격을 본다 — 이미 참석자인 사람이 휴직 처리돼도 일정은 고칠 수 있어야 한다. */
    Change plan(Long schdlSn, List<String> requested, LockedUsers lockedUsers) {
        List<ScheduleAttendee> current = repository.findBySchedule(schdlSn);
        if (requested == null) {
            return new Change(List.of(), List.of(), current);
        }
        Set<String> currentIds = current.stream().map(ScheduleAttendee::esntlId).collect(Collectors.toSet());
        List<String> added = requested.stream().filter(id -> !currentIds.contains(id)).toList();
        assertInvitable(added, lockedUsers);
        Set<String> requestedIds = Set.copyOf(requested);
        return new Change(added,
                current.stream().filter(attendee -> !requestedIds.contains(attendee.esntlId())).toList(),
                current.stream().filter(attendee -> requestedIds.contains(attendee.esntlId())).toList());
    }

    private void assertInvitable(List<String> added, LockedUsers lockedUsers) {
        if (added.isEmpty()) {
            return;
        }
        if (added.stream().anyMatch(id -> lockedUsers.find(id).isEmpty())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "참석자로 지정할 수 없는 사용자가 있습니다. 화면을 새로고침한 뒤 다시 선택해 주세요.");
        }
        reject(added.stream().filter(id -> !lockedUsers.isActive(id)).toList(), lockedUsers, "사용 중이 아닌 계정은");
        Set<String> readers = Set.copyOf(userRepository.findActiveEsntlIdsHoldingPermissionAmong(READ_PERMISSION, added));
        reject(added.stream().filter(id -> !readers.contains(id)).toList(), lockedUsers, "일정을 볼 권한이 없는 사용자는");
    }

    private static void reject(List<String> esntlIds, LockedUsers lockedUsers, String reason) {
        if (esntlIds.isEmpty()) {
            return;
        }
        String names = esntlIds.stream().map(id -> lockedUsers.find(id).map(User::getUserNm)
                .filter(name -> !name.isBlank()).orElse("이름 없는 사용자")).sorted().collect(Collectors.joining(", "));
        throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, reason + " 참석자로 지정할 수 없습니다: " + names);
    }

    /** 새 일정의 참석자를 넣고 초대를 알린다. */
    void invite(Schedule schedule, List<String> requested, LockedUsers lockedUsers, LocalDateTime now) {
        if (requested == null || requested.isEmpty()) {
            return;
        }
        assertInvitable(requested, lockedUsers);
        add(schedule, requested);
        if (!endedAt(schedule.period(), now)) {
            tell(requested, lockedUsers, "일정에 초대되었습니다", describe(schedule), detailUrl(schedule));
        }
    }

    /** 고친 일정에 참석자 변경을 반영하고, 한 사람에게 한 번씩 알린다. 일정에는 이미 새 값이 들어 있다. */
    void apply(Schedule schedule, Before before, Change change, LockedUsers lockedUsers, String actorEsntlId, LocalDateTime now) {
        boolean periodChanged = !Objects.equals(before.period(), schedule.period());
        boolean placeChanged = !Objects.equals(before.place(), blankToNull(schedule.getSchdlPlcNm()));
        List<String> told = new ArrayList<>();
        if (periodChanged) {
            change.kept().stream().map(ScheduleAttendee::esntlId).forEach(told::add);
            change.kept().forEach(ScheduleAttendee::askAgain);
        } else if (placeChanged) {
            change.kept().stream().filter(attendee -> !attendee.declined()).map(ScheduleAttendee::esntlId).forEach(told::add);
        }
        repository.deleteAll(change.removed());
        add(schedule, change.added());
        if (!change.isEmpty()) {
            schedule.markAttendeesChanged(now);
        }
        if (endedAt(before.period(), now) && endedAt(schedule.period(), now)) {
            return;
        }
        if (periodChanged || placeChanged) {
            registrarOf(schedule).ifPresent(told::add);
        }
        told.remove(actorEsntlId);
        tell(told, lockedUsers, periodChanged ? "일정의 날짜나 시각이 바뀌었습니다" : "일정의 장소가 바뀌었습니다",
                describe(schedule), detailUrl(schedule));
        tell(without(change.added(), actorEsntlId), lockedUsers, "일정에 초대되었습니다", describe(schedule), detailUrl(schedule));
        // 이제 볼 수 없는 사람에게 새 제목과 시각이 가지 않게 고치기 전의 내용만 싣는다.
        tell(without(change.removed().stream().map(ScheduleAttendee::esntlId).toList(), actorEsntlId), lockedUsers,
                "일정 참석자에서 제외되었습니다", describe(before.name(), before.period()), CALENDAR_URL);
    }

    /** 지운 일정을 알린다. 불참한 사람은 이미 오지 않기로 했으므로 뺀다. */
    void cancel(Schedule schedule, List<ScheduleAttendee> attendees, LockedUsers lockedUsers, String actorEsntlId, LocalDateTime now) {
        if (endedAt(schedule.period(), now)) {
            return;
        }
        List<String> told = new ArrayList<>(attendees.stream().filter(attendee -> !attendee.declined())
                .map(ScheduleAttendee::esntlId).toList());
        registrarOf(schedule).ifPresent(told::add);
        told.remove(actorEsntlId);
        tell(told, lockedUsers, "일정이 취소되었습니다", describe(schedule), CALENDAR_URL);
    }

    /** 누가 답했는지는 싣지 않는다. 받은 알림은 일정을 볼 수 없게 된 뒤에도 남으므로, 이름은 열 때마다 열람을 판정하는 상세에서만 보인다. */
    void tellDeclined(Schedule schedule, LockedUsers lockedUsers, String registrarEsntlId) {
        tell(List.of(registrarEsntlId), lockedUsers, "참석자가 불참으로 답했습니다", describe(schedule), detailUrl(schedule));
    }

    void remind(Schedule schedule, Collection<String> candidates, LockedUsers lockedUsers) {
        tell(candidates, lockedUsers, "일정 시작 알림", describe(schedule), detailUrl(schedule));
    }

    static boolean endedAt(SchedulePeriod period, LocalDateTime now) {
        return period == null || period.ended(now);
    }

    static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }

    private void add(Schedule schedule, List<String> esntlIds) {
        repository.saveAll(esntlIds.stream().map(id -> ScheduleAttendee.invite(schedule.getSchdlSn(), id)).toList());
    }

    private void tell(Collection<String> candidates, LockedUsers lockedUsers, String title, String content, String url) {
        receivers.notifiable(candidates, lockedUsers, READ_PERMISSION).forEach(receiver ->
                eventPublisher.publishEvent(new NotificationRequestedEvent(receiver, title, content, url)));
    }

    private static List<String> without(List<String> esntlIds, String actorEsntlId) {
        return esntlIds.stream().filter(id -> !id.equals(actorEsntlId)).toList();
    }

    private static String describe(Schedule schedule) {
        return describe(schedule.getSchdlNm(), schedule.period());
    }

    private static String describe(String name, SchedulePeriod period) {
        String title = blankToNull(name) == null ? "(제목 없음)" : name;
        return period == null ? title : title + " (" + period.text() + ")";
    }

    private static String detailUrl(Schedule schedule) {
        return CALENDAR_URL + "/" + schedule.getSchdlSn();
    }
}
