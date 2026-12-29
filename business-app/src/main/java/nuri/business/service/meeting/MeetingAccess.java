package nuri.business.service.meeting;

import java.util.Collection;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;
import nuri.business.domain.meeting.Meeting;
import nuri.business.domain.meeting.MeetingRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.NotificationReceivers;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.notification.NotificationTopic;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.util.StringUtils;

/**
 * 회의록을 보고 바꿀 수 있는 사람, 잠그는 순서, 알릴 사람을 한곳에서 정한다(ADR-0087).
 *
 * <p>쓰기는 첨부 → 사용자(번호 순) → 회의 → 할 일 순으로 잠근다. 계정 삭제가 사용자부터 잠그므로 거꾸로 잡으면 서로 기다린다. 자격과 상태는 회의 행을
 * 잠근 뒤에 다시 본다.</p>
 */
final class MeetingAccess {

    static final String READ = "MTG_READ";

    private final MeetingRepository meetings;
    private final NotificationReceivers receivers;
    private final ApplicationEventPublisher eventPublisher;

    MeetingAccess(MeetingRepository meetings, UserRepository users, ApplicationEventPublisher eventPublisher) {
        this.meetings = Objects.requireNonNull(meetings, "meetings");
        this.receivers = new NotificationReceivers(users);
        this.eventPublisher = Objects.requireNonNull(eventPublisher, "eventPublisher");
    }

    static String currentUser() {
        return SecurityUtil.getCurrentEsntlId().filter(StringUtils::hasText)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }

    /** 내가 적은 회의록만. 아니면 없는 회의록과 같은 답을 한다. */
    MeetingRepository.Reference mine(Long mtgSn) {
        return meetings.findReference(Objects.requireNonNull(mtgSn)).filter(read -> currentUser().equals(read.userInsdIdntfr()))
                .orElseThrow(MeetingAccess::missing);
    }

    public void assertParty(Long mtgSn, String me) {
        if (!meetings.isParty(Objects.requireNonNull(mtgSn), me)) {
            throw missing();
        }
    }

    /** @param single 비어 있을 수 있는 사람(지워진 담당자) */
    LockedUsers lock(Collection<String> group, String... single) {
        LockedUsers users = receivers.lockInOrder(Stream.concat(group.stream(), Stream.of(single)).filter(Objects::nonNull).toList());
        if (!users.isActive(currentUser())) {
            throw new BusinessException(CommonErrorCode.UNAUTHORIZED);
        }
        return users;
    }

    /** 잠근 뒤에도 내가 적은 회의록인지 본다. 기다리는 사이 지워졌을 수 있다. */
    public Meeting lockMine(Long mtgSn) {
        Meeting meeting = lockMeeting(mtgSn);
        if (!currentUser().equals(meeting.getUserInsdIdntfr())) {
            throw missing();
        }
        return meeting;
    }

    Meeting lockMeeting(Long mtgSn) {
        return meetings.findByIdForUpdate(mtgSn).orElseThrow(MeetingAccess::missing);
    }

    /** 화면이 본 차수 그대로인지 본다. 그사이 다시 열었거나 다시 확정했으면 409 다. */
    static void assertRound(Meeting meeting, Integer round) {
        if (meeting.draft() || !round.equals(meeting.getCfmtnCycl())) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, "그사이 회의록이 다시 열렸습니다. 바뀐 내용을 다시 불러온 뒤 확인해 주세요.");
        }
    }

    void assertAttendable(Collection<String> chosen, LockedUsers users) {
        receivers.assertSelectable(chosen, users, READ, "참석자로", "회의록을");
    }

    /** 새로 일을 맡을 사람. 쉬는 참석자는 기록으로 남길 수 있지만 새 일을 맡기지는 못한다. */
    void assertAssignable(Collection<String> chosen, LockedUsers users) {
        receivers.assertSelectable(chosen, users, READ, "할 일의 담당자로", "회의록을");
    }

    /** 지금 회의록을 볼 수 있는 사람이 한 명이라도 있는가. 이미 적힌 참석자 가운데 계정이 쉬는 사람도 있을 수 있다. */
    boolean anyoneReads(Collection<String> people, LockedUsers users) {
        return !receivers.notifiable(people, users, READ).isEmpty();
    }

    /** 참석한 사람에게 정해 둔 문구만 보낸다. 참석자에서 빠져도 받은 알림은 남으므로 제목이나 내용을 싣지 않는다. */
    void tell(NotificationTopic topic, Collection<String> people, LockedUsers users, String title, String content, Long mtgSn) {
        String actor = currentUser();
        List<String> others = people.stream().filter(id -> !id.equals(actor)).distinct().toList();
        receivers.notifiable(others, users, READ)
                .forEach(id -> eventPublisher.publishEvent(new NotificationRequestedEvent(topic, id, title, content, "/meetings/" + mtgSn)));
    }

    static BusinessException missing() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "회의록을 찾을 수 없습니다.");
    }

    static BusinessException conflict(String message) {
        return new BusinessException(CommonErrorCode.RESOURCE_IN_USE, message);
    }

    static BusinessException invalid(String field, String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message).forField(field);
    }
}
