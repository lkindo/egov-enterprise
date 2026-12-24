package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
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
import nuri.business.service.schedule.ScheduleNotices.Kind;
import nuri.business.service.schedule.ScheduleNotices.Occurrence;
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

    /** 저장하는 사람(없으면 null)과 등록자. 등록자의 계정이 지워졌으면 비어 있다. */
    record Editors(String actor, List<String> registrar) {

        /** 잠글 사람 — 지금 참석자, 새로 넣을 사람, 스스로 저장하지 않는 등록자. */
        Set<String> withOthers(Collection<String> attendeeIds, List<String> requested) {
            Set<String> people = new LinkedHashSet<>(attendeeIds);
            if (requested != null) {
                people.addAll(requested);
            }
            registrar.stream().filter(id -> !id.equals(actor)).forEach(people::add);
            return people;
        }
    }

    Editors editors(Schedule schedule, String actorEsntlId) {
        return new Editors(actorEsntlId, registrarOf(schedule).stream().toList());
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

    List<String> idsOf(Collection<Long> schdlSns) {
        return repository.findAttendeeIdsIn(schdlSns);
    }

    /** 일정 행을 잠근 뒤 부른다. 참석자가 없는 일정은 빈 목록이다. */
    Map<Long, List<ScheduleAttendee>> rowsOf(Collection<Schedule> schedules) {
        Map<Long, List<ScheduleAttendee>> rows = new HashMap<>();
        schedules.forEach(schedule -> rows.put(schedule.getSchdlSn(), new ArrayList<>()));
        repository.findBySchedules(rows.keySet()).forEach(row -> rows.get(row.getId().getSchdlSn()).add(row));
        return rows;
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

    /** 잠근 뒤 읽은 참석자를 요청과 견준다. 새로 넣는 사람만 자격을 본다 — 이미 참석자인 사람이 휴직 처리돼도 일정은 고칠 수 있어야 한다. */
    Change plan(List<ScheduleAttendee> current, List<String> requested, LockedUsers lockedUsers) {
        Change change = compare(current, requested);
        assertInvitable(change.added(), lockedUsers);
        return change;
    }

    /** 내용이 같은 회차에 다시 견줄 때 쓴다. 넣을 사람의 자격은 {@link #plan} 이 이미 보았다. */
    static Change compare(List<ScheduleAttendee> current, List<String> requested) {
        if (requested == null) {
            return new Change(List.of(), List.of(), current);
        }
        Set<String> currentIds = current.stream().map(ScheduleAttendee::esntlId).collect(Collectors.toSet());
        Set<String> requestedIds = Set.copyOf(requested);
        return new Change(requested.stream().filter(id -> !currentIds.contains(id)).toList(),
                current.stream().filter(attendee -> !requestedIds.contains(attendee.esntlId())).toList(),
                current.stream().filter(attendee -> requestedIds.contains(attendee.esntlId())).toList());
    }

    void assertInvitable(List<String> added, LockedUsers lockedUsers) {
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

    /** 새 일정의 참석자를 넣는다. 자격은 {@link #assertInvitable} 로 먼저 본다. */
    void invite(Schedule schedule, List<String> requested, LocalDateTime now, ScheduleNotices notices) {
        if (requested == null || requested.isEmpty()) {
            return;
        }
        add(schedule, requested);
        if (!endedAt(schedule.period(), now)) {
            notices.add(Kind.INVITED, requested, Occurrence.of(schedule));
        }
    }

    /** 고친 일정에 참석자 변경을 반영하고 알릴 일을 모은다. 일정에는 이미 새 값이 들어 있다. */
    void apply(Schedule schedule, Before before, Change change, Editors editors, LocalDateTime now, ScheduleNotices notices) {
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
            told.addAll(editors.registrar());
        }
        notices.add(periodChanged ? Kind.MOVED : Kind.RELOCATED, without(told, editors.actor()), Occurrence.of(schedule));
        notices.add(Kind.INVITED, without(change.added(), editors.actor()), Occurrence.of(schedule));
        // 이제 볼 수 없는 사람에게 새 제목과 시각이 가지 않게 고치기 전의 내용만 싣는다.
        notices.add(Kind.EXCLUDED, without(change.removed().stream().map(ScheduleAttendee::esntlId).toList(), editors.actor()),
                Occurrence.gone(before.name(), before.period()));
    }

    /** 지운 일정을 알린다. 불참한 사람은 이미 오지 않기로 했으므로 뺀다. */
    void cancel(Schedule schedule, List<ScheduleAttendee> attendees, Editors editors, LocalDateTime now, ScheduleNotices notices) {
        if (endedAt(schedule.period(), now)) {
            return;
        }
        List<String> told = new ArrayList<>(attendees.stream().filter(attendee -> !attendee.declined())
                .map(ScheduleAttendee::esntlId).toList());
        told.addAll(editors.registrar());
        notices.add(Kind.CANCELLED, without(told, editors.actor()), Occurrence.gone(schedule.getSchdlNm(), schedule.period()));
    }

    /** 모은 알림을 보낸다. 받을 자격은 여기서 한 번에 본다. */
    void send(ScheduleNotices notices, LockedUsers lockedUsers) {
        notices.forEach(receivers.notifiable(notices.people(), lockedUsers, READ_PERMISSION), (receiver, message) ->
                eventPublisher.publishEvent(new NotificationRequestedEvent(receiver, message.title(), message.content(), message.url())));
    }

    void remind(Schedule schedule, Collection<String> candidates, LockedUsers lockedUsers) {
        Occurrence occurrence = Occurrence.of(schedule);
        receivers.notifiable(candidates, lockedUsers, READ_PERMISSION).forEach(receiver -> eventPublisher.publishEvent(
                new NotificationRequestedEvent(receiver, "일정 시작 알림", occurrence.describe(0), occurrence.url())));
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

    private static List<String> without(List<String> esntlIds, String actorEsntlId) {
        return esntlIds.stream().filter(id -> !id.equals(actorEsntlId)).toList();
    }
}
