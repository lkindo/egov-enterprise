package nuri.business.service.user;

import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;

/**
 * 업무를 저장하면서 알릴 사람의 행을 잠그고, 그 가운데 받을 수 있는 사람을 가린다.
 *
 * <p>알림을 저장하면 받는 사람의 행을 외래키가 참조한다. 계정 삭제는 사용자 행을 먼저 잠그고 업무를 고치므로, 업무 쪽도
 * 사용자 → 업무 순으로 잠가야 서로 기다리다 멈추지 않는다.</p>
 */
public final class NotificationReceivers {

    private static final String ACTIVE = "P";

    private final UserRepository userRepository;

    public NotificationReceivers(UserRepository userRepository) {
        this.userRepository = Objects.requireNonNull(userRepository, "userRepository");
    }

    public record LockedUsers(Map<String, Optional<User>> byEsntlId) {
        static final LockedUsers EMPTY = new LockedUsers(Map.of());

        public Optional<User> find(String esntlId) {
            return byEsntlId.getOrDefault(esntlId, Optional.empty());
        }

        public boolean isActive(String esntlId) {
            return find(esntlId).filter(user -> ACTIVE.equals(user.getUserSttsCd())).isPresent();
        }
    }

    /**
     * 여러 사용자 행을 잠글 때 일괄 사용자 삭제(UserService#cleanupDependentsAndDelete)와
     * 같은 esntlId 오름차순으로 확보해 상호 잠금 순환(교착)을 막는다.
     */
    public LockedUsers lockInOrder(Collection<String> esntlIds) {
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

    /** 감사 열의 로그인 ID 로만 남은 등록자의 내부 번호. 계정이 없으면 비어 있다. */
    public Optional<String> esntlIdOf(String loginId) {
        return loginId == null || loginId.isBlank() ? Optional.empty() : userRepository.findEsntlIdByUserId(loginId);
    }

    /** 잠근 사람 가운데 사용 중이고 업무를 조회할 기능 권한이 있는 사람. 권한을 회수한 사람에게 업무 이름이 계속 가지 않게 한다. */
    public List<String> notifiable(Collection<String> candidates, LockedUsers lockedUsers, String readPermission) {
        List<String> active = candidates.stream().filter(lockedUsers::isActive).toList();
        if (active.isEmpty()) {
            return active;
        }
        Set<String> readers = Set.copyOf(userRepository.findActiveEsntlIdsHoldingPermissionAmong(readPermission, active));
        return active.stream().filter(readers::contains).toList();
    }
}
