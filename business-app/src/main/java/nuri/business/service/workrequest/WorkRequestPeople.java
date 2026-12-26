package nuri.business.service.workrequest;

import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Stream;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.domain.workrequest.RequestDeskHandlerRepository;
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
 * 업무 요청에 걸린 사람. 이 요청을 어떤 자격으로 보는지, 누가 처리할 수 있는지, 누구에게 알릴지를 한곳에서 정한다(ADR-0078).
 *
 * <p>쓰기는 첨부 → 사용자(번호 순) → 창구(번호 순) → 요청 순으로 잠근다. 새로 가리킬 사람과 알림을 받을 사람을 합쳐 먼저 잠그고,
 * 알림은 잠근 사람 가운데 지금도 자격이 있는 사람에게만 보낸다.</p>
 */
final class WorkRequestPeople {

    static final String READ = "TASK_DMND_READ";
    static final String UPDATE = "TASK_DMND_UPDATE";
    static final String READ_ALL = "TASK_DMND_READ_ALL";

    private final UserRepository userRepository;
    private final RequestDeskHandlerRepository handlerRepository;
    private final NotificationReceivers receivers;
    private final ApplicationEventPublisher eventPublisher;

    WorkRequestPeople(UserRepository userRepository, RequestDeskHandlerRepository handlerRepository, ApplicationEventPublisher eventPublisher) {
        this.userRepository = Objects.requireNonNull(userRepository, "userRepository");
        this.handlerRepository = Objects.requireNonNull(handlerRepository, "handlerRepository");
        this.receivers = new NotificationReceivers(userRepository);
        this.eventPublisher = Objects.requireNonNull(eventPublisher, "eventPublisher");
    }

    /**
     * 로그인한 사람이 요청에 대해 가진 자격. 요청자나 담당자라는 사실이 기능 권한을 대신하지 않는다.
     *
     * @param reads  조회 권한이 있는가
     * @param writes 조회·수정 권한이 모두 있는가
     */
    record Standing(String me, boolean requester, boolean handler, boolean reads, boolean readsAll, boolean writes) {

        boolean visible() {
            return reads && (requester || handler || readsAll);
        }

        /** 첨부와 대화에 낄 수 있는 당사자. 전체 조회 권한은 여기에 들지 않는다. */
        boolean party() {
            return reads && (requester || handler);
        }

        boolean asks() {
            return writes && requester;
        }

        boolean handles() {
            return writes && handler;
        }

        boolean talks() {
            return writes && (requester || handler);
        }
    }

    Standing standing(String requesterId, Long deskSn) {
        String me = currentUser();
        boolean reads = SecurityUtil.hasPermission(READ);
        return new Standing(me, me.equals(requesterId), handlerRepository.isHandler(deskSn, me), reads,
                SecurityUtil.hasPermission(READ_ALL), reads && SecurityUtil.hasPermission(UPDATE));
    }

    static String currentUser() {
        return SecurityUtil.getCurrentEsntlId().filter(StringUtils::hasText)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }

    /** @param single 비어 있을 수 있는 사람(지워진 요청자, 아직 없는 담당자) */
    LockedUsers lock(Collection<String> group, String... single) {
        return receivers.lockInOrder(Stream.concat(group.stream(), Stream.of(single)).filter(Objects::nonNull).toList());
    }

    /** 잠근 본인이 아직 쓰는 계정인가. 기다리는 사이 지워졌으면 그 사람을 가리키는 행을 만들 수 없다. */
    void assertStillHere(String me, LockedUsers users) {
        if (!users.isActive(me)) {
            throw new BusinessException(CommonErrorCode.UNAUTHORIZED);
        }
    }

    /** 고른 사람 가운데 요청을 처리할 수 있는 사람. 계정을 쓰고 있고 조회·수정 권한이 모두 있어야 한다. */
    Set<String> ready(Collection<String> candidates) {
        if (candidates.isEmpty()) {
            return Set.of();
        }
        Set<String> ready = new HashSet<>(userRepository.findActiveEsntlIdsHoldingPermissionAmong(READ, candidates));
        if (!ready.isEmpty()) {
            ready.retainAll(userRepository.findActiveEsntlIdsHoldingPermissionAmong(UPDATE, candidates));
        }
        return ready;
    }

    /**
     * 지금 창구에 요청을 처리할 사람이 있는가. 창구 행을 잠근 뒤에 부른다. 기다리는 사이 명단이 통째로 바뀌면 새 담당자는 이 저장이 잠근
     * 사람이 아니지만 요청은 받을 수 있으므로, 잠갔는지는 묻지 않는다.
     */
    boolean staffed(Long deskSn) {
        return !ready(handlerRepository.findPicIds(deskSn)).isEmpty();
    }

    /** 지금 창구 명단에 있고 요청을 처리할 수 있으며 이 저장이 잠근 사람. 새로 가리키거나 알릴 사람은 이 안에서만 고른다. */
    List<String> readyHandlers(Long deskSn, LockedUsers users) {
        List<String> locked = handlerRepository.findPicIds(deskSn).stream().filter(users::isActive).toList();
        Set<String> ready = ready(locked);
        return locked.stream().filter(ready::contains).toList();
    }

    /** 요청자에게. 볼 권한을 잃은 사람에게는 보내지 않는다. */
    void tellRequester(NotificationTopic topic, String requesterId, LockedUsers users, String title, String content, Long taskDmndSn) {
        if (requesterId != null) {
            tell(topic, receivers.notifiable(List.of(requesterId), users, READ), title, content, route(taskDmndSn));
        }
    }

    /** 처리할 수 있는 담당자에게. 부르는 쪽이 {@link #readyHandlers} 로 가린 사람만 넘긴다. */
    void tellHandlers(NotificationTopic topic, Collection<String> readyHandlers, String title, String content, Long taskDmndSn) {
        tell(topic, readyHandlers, title, content, route(taskDmndSn));
    }

    /** 창구 담당이 바뀐 사실만 전한다. 이제 볼 수 없는 요청일 수 있어 주소를 싣지 않는다. */
    void tellAboutDesk(Collection<String> people, LockedUsers users, String title, String deskName) {
        tell(WorkRequestNotificationTopics.DESK, people.stream().filter(users::isActive).toList(), title, deskName, null);
    }

    private void tell(NotificationTopic topic, Collection<String> people, String title, String content, String route) {
        String actor = currentUser();
        people.stream().filter(id -> !id.equals(actor)).distinct()
                .forEach(id -> eventPublisher.publishEvent(new NotificationRequestedEvent(topic, id, title, content, route)));
    }

    private static String route(Long taskDmndSn) {
        return "/requests/" + taskDmndSn;
    }
}
