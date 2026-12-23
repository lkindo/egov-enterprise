package nuri.business.service.deptjob;

import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import nuri.business.domain.deptjob.DeptJob;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.event.NotificationRequestedEvent;
import org.springframework.context.ApplicationEventPublisher;

/**
 * 업무와 관련된 사람(담당자·등록자·쓴 사람)의 행을 잠그고 알린다. 업무 저장·댓글·마감 알림이 함께 쓴다.
 *
 * <p>알림을 저장하면 받는 사람의 행을 외래키가 참조한다. 계정 삭제는 사용자 행을 먼저 잠그고 업무를 고치므로, 업무 쪽도
 * 사용자 → 업무 순으로 잠가야 서로 기다리다 멈추지 않는다.</p>
 */
final class DeptJobPeople {

    private static final String ACTIVE = "P";
    private static final String READ_PERMISSION = "DEPT_JOB_READ";

    private final UserRepository userRepository;
    private final ApplicationEventPublisher eventPublisher;

    DeptJobPeople(UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.userRepository = Objects.requireNonNull(userRepository, "userRepository");
        this.eventPublisher = Objects.requireNonNull(eventPublisher, "eventPublisher");
    }

    record LockedUsers(Map<String, Optional<User>> byEsntlId) {
        static final LockedUsers EMPTY = new LockedUsers(Map.of());

        Optional<User> find(String esntlId) {
            return byEsntlId.getOrDefault(esntlId, Optional.empty());
        }

        boolean isActive(String esntlId) {
            return find(esntlId).filter(user -> ACTIVE.equals(user.getUserSttsCd())).isPresent();
        }
    }

    /**
     * 여러 사용자 행을 잠글 때 일괄 사용자 삭제(UserService#cleanupDependentsAndDelete)와
     * 같은 esntlId 오름차순으로 확보해 상호 잠금 순환(교착)을 막는다.
     */
    LockedUsers lockInOrder(Collection<String> esntlIds) {
        List<String> orderedIds = esntlIds.stream()
                .filter(id -> id != null && !id.isBlank())
                .distinct()
                .sorted()
                .toList();
        if (orderedIds.isEmpty()) {
            return LockedUsers.EMPTY;
        }
        Map<String, Optional<User>> locked = new HashMap<>();
        for (String id : orderedIds) {
            locked.put(id, userRepository.findByEsntlIdForUpdate(id));
        }
        return new LockedUsers(locked);
    }

    /** 등록자의 내부 번호. 등록자는 감사 열의 로그인 ID 로만 남으므로 계정을 찾아 바꾼다. 계정이 없으면 비어 있다. */
    Optional<String> registrarEsntlId(String registrarLoginId) {
        return registrarLoginId == null || registrarLoginId.isBlank()
                ? Optional.empty()
                : userRepository.findEsntlIdByUserId(registrarLoginId);
    }

    /** 등록자와 담당자 가운데 {@code actorEsntlId} 가 아닌 사람. 한 사람이 둘 다면 한 번만 나온다. */
    Set<String> counterparts(String registrarLoginId, String assigneeEsntlId, String actorEsntlId) {
        Set<String> people = new LinkedHashSet<>();
        registrarEsntlId(registrarLoginId).ifPresent(people::add);
        if (assigneeEsntlId != null && !assigneeEsntlId.isBlank()) {
            people.add(assigneeEsntlId);
        }
        people.remove(actorEsntlId);
        return people;
    }

    /**
     * 잠근 사람 가운데 업무 소식을 받을 수 있는 사람 — 사용 중이고 업무를 조회할 기능 권한이 있다. 권한을 회수한 사람에게 업무명이
     * 알림으로 계속 가지 않게 한다.
     */
    List<String> notifiable(Collection<String> receivers, LockedUsers lockedUsers) {
        List<String> active = receivers.stream().filter(lockedUsers::isActive).toList();
        if (active.isEmpty()) {
            return active;
        }
        Set<String> readers = Set.copyOf(userRepository.findActiveEsntlIdsHoldingPermissionAmong(READ_PERMISSION, active));
        return active.stream().filter(readers::contains).toList();
    }

    /** 잠근 사람 가운데 업무 소식을 받을 수 있는 사람에게만 알린다. */
    void notifyReaders(Collection<String> receivers, LockedUsers lockedUsers, DeptJob deptJob, String title, String detail) {
        notifiable(receivers, lockedUsers).forEach(receiver -> notify(receiver, deptJob, title, detail));
    }

    /** 업무 화면으로 가는 알림을 요청한다. 발행하는 트랜잭션이 취소되면 알림도 남지 않는다. */
    void notify(String receiverEsntlId, DeptJob deptJob, String title, String detail) {
        String name = deptJob.getDeptTaskNm() != null && !deptJob.getDeptTaskNm().isBlank()
                ? deptJob.getDeptTaskNm() : "(업무명 없음)";
        eventPublisher.publishEvent(new NotificationRequestedEvent(receiverEsntlId, title,
                detail == null ? name : name + " (" + detail + ")",
                "/smart-toolkit/dept-job/" + deptJob.getDeptTaskSn()));
    }

    /** 알림 문구에 쓰는 마감일. */
    static String deadlineText(String ddlnYmd) {
        return "마감일 " + ddlnYmd.substring(0, 4) + "-" + ddlnYmd.substring(4, 6) + "-" + ddlnYmd.substring(6);
    }
}
