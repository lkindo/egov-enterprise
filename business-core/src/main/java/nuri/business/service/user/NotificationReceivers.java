package nuri.business.service.user;

import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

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

    /**
     * 고른 사람이 모두 사용 중이고 업무를 조회할 수 있는가. 아니면 누구 때문인지 이름을 밝혀 거절한다.
     *
     * @param role    거절 문구에 넣을 자리({@code 참석자로})
     * @param subject 거절 문구에 넣을 대상({@code 일정을})
     */
    public void assertSelectable(Collection<String> chosen, LockedUsers lockedUsers, String readPermission, String role, String subject) {
        if (chosen.isEmpty()) {
            return;
        }
        if (chosen.stream().anyMatch(id -> lockedUsers.find(id).isEmpty())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    role + " 지정할 수 없는 사용자가 있습니다. 화면을 새로고침한 뒤 다시 선택해 주세요.");
        }
        reject(chosen.stream().filter(id -> !lockedUsers.isActive(id)).toList(), lockedUsers, "사용 중이 아닌 계정은 " + role);
        Set<String> readers = Set.copyOf(userRepository.findActiveEsntlIdsHoldingPermissionAmong(readPermission, chosen));
        reject(chosen.stream().filter(id -> !readers.contains(id)).toList(), lockedUsers, subject + " 볼 권한이 없는 사용자는 " + role);
    }

    /** 고른 사람이 모두 사용 중이고 업무를 조회할 수 있는가. 누가 왜 아닌지는 가려 말하지 않아야 하는 업무가 쓴다. */
    public boolean selectable(Collection<String> chosen, LockedUsers lockedUsers, String readPermission) {
        return chosen.isEmpty() || notifiable(chosen, lockedUsers, readPermission).size() == Set.copyOf(chosen).size();
    }

    private static void reject(List<String> esntlIds, LockedUsers lockedUsers, String reason) {
        if (esntlIds.isEmpty()) {
            return;
        }
        String names = esntlIds.stream().map(id -> lockedUsers.find(id).map(User::getUserNm)
                .filter(name -> !name.isBlank()).orElse("이름 없는 사용자")).sorted().collect(Collectors.joining(", "));
        throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, reason + " 지정할 수 없습니다: " + names);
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
