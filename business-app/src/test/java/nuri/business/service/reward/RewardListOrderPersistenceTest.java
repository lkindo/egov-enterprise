package nuri.business.service.reward;

import nuri.business.domain.reward.RewardManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.mock;

/**
 * 서비스가 붙이는 정렬이 실제 질의에서 통하는지 본다. 모의 저장소 시험은 넘긴 정렬 값만 보므로, 속성 이름이 엔티티와
 * 맞지 않으면 운영에서만 500 이 난다. 순서 값 자체는 서비스의 단위 시험이 본다.
 */
@DisplayName("포상 목록의 정렬 속성")
class RewardListOrderPersistenceTest extends PersistenceTestSupport {

    private static final Pageable FIRST_PAGE = PageRequest.of(0, 10);

    @Autowired
    private RewardManageRepository rewardManageRepository;

    @Test
    @DisplayName("포상 목록은 전체 조회와 검색 모두 고유키를 붙인 순서로 질의된다")
    void rewardListQueriesWithItsTieBreaker() {
        RewardManageService rewards = new RewardManageService(
                rewardManageRepository, mock(AttachmentAssignmentPolicy.class), mock(UserRepository.class));

        assertThatCode(() -> {
            rewards.getRewardList(null, FIRST_PAGE);
            rewards.getRewardList("없는 포상", FIRST_PAGE);
        }).doesNotThrowAnyException();
    }
}
