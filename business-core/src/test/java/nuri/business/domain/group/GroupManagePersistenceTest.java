package nuri.business.domain.group;

import nuri.business.support.PersistenceTestSupport;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.group.GroupManageService;
import org.hibernate.Session;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import jakarta.persistence.EntityManager;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class GroupManagePersistenceTest extends PersistenceTestSupport {

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private GroupManageRepository groupManageRepository;

    @Autowired
    private UserRepository userRepository;

    @Test
    @DisplayName("그룹 정보 CRUD 테스트")
    void groupManageCrud() {
        // given
        GroupManage group = GroupManage.builder()
                .groupId("GROUP_01")
                .groupNm("테스트 그룹")
                .groupDc("테스트 그룹 설명")
                .build();

        // when: Save
        groupManageRepository.save(group);
        groupManageRepository.flush();
        entityManager.clear();

        // then: Find
        GroupManage saved = groupManageRepository.findById("GROUP_01").orElseThrow();
        assertThat(saved.getGroupNm()).isEqualTo("테스트 그룹");

        // when: Update
        saved.update("수정된 그룹", "수정된 설명");
        groupManageRepository.save(saved);
        groupManageRepository.flush();
        entityManager.clear();

        // then: Verify Update
        GroupManage updated = groupManageRepository.findById("GROUP_01").orElseThrow();
        assertThat(updated.getGroupNm()).isEqualTo("수정된 그룹");
        assertThat(updated.getGroupDc()).isEqualTo("수정된 설명");

        // when: Delete
        groupManageRepository.delete(updated);
        groupManageRepository.flush();
        entityManager.clear();

        // then: Verify Delete
        assertThat(groupManageRepository.findById("GROUP_01")).isEmpty();
    }

    @Test
    @DisplayName("그룹 검색 기능 테스트")
    void searchByKeyword() {
        // given
        groupManageRepository.save(GroupManage.builder()
                .groupId("GROUP_02")
                .groupNm("Team 검색용 그룹")
                .build());
        groupManageRepository.flush();
        entityManager.clear();

        // when
        Page<GroupManage> result = groupManageRepository.searchByKeyword("tEAM 검색", PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
        assertThat(result.getContent().get(0).getGroupNm()).contains("검색");
        assertThat(groupManageRepository.countByKeyword("tEAM 검색")).isEqualTo(result.getTotalElements());
    }

    @ParameterizedTest
    @CsvSource({"팀, 3", "팀%, 1", "%, 0", "_, 0", "없는이름, 0"})
    @DisplayName("검색 총건수는 이름의 앞부분을 글자 그대로 찾고 그룹 엔티티를 적재하지 않는다")
    void countSearchMatchesWithoutLoadingGroups(String keyword, int expectedCount) {
        String[] names = {"팀A", "팀B", "타팀A", "팀%기호", "다른그룹"};
        for (int i = 0; i < names.length; i++) {
            groupManageRepository.save(GroupManage.builder()
                    .groupId("COUNT_0" + i)
                    .groupNm(names[i])
                    .build());
        }
        groupManageRepository.flush();
        entityManager.clear();
        BaseSearchDto search = new BaseSearchDto();
        search.setSearchKeyword(keyword);
        GroupManageService service = new GroupManageService(groupManageRepository, userRepository);

        int count = service.selectGroupListTotCnt(search);

        assertThat(count).isEqualTo(expectedCount);
        assertThat(entityManager.unwrap(Session.class).getStatistics().getEntityCount())
                .as("총건수 조회가 일치하는 그룹 전체를 영속성 컨텍스트에 적재해서는 안 된다")
                .isZero();
    }

    @Test
    @DisplayName("검색 목록도 총건수와 같이 % 와 _ 를 글자로 찾는다")
    void listSearchTreatsPatternCharactersLiterally() {
        groupManageRepository.save(GroupManage.builder().groupId("LIST_01").groupNm("팀A").build());
        groupManageRepository.save(GroupManage.builder().groupId("LIST_02").groupNm("팀%기호").build());
        groupManageRepository.flush();
        entityManager.clear();
        BaseSearchDto search = new BaseSearchDto();
        search.setSearchKeyword("팀%");
        GroupManageService service = new GroupManageService(groupManageRepository, userRepository);

        assertThat(service.selectGroupList(search)).extracting(group -> group.getGroupId()).containsExactly("LIST_02");
    }

    @Test
    @DisplayName("다중 삭제는 부모 행 잠금 → 사용자 groupId 해제(flushAutomatically) → 그룹 삭제를 한 트랜잭션에서 완료한다")
    void deleteGroupsUnlinksUsersAndDeletesLockedGroups() {
        groupManageRepository.save(GroupManage.builder().groupId("DEL_B").groupNm("삭제B").build());
        groupManageRepository.save(GroupManage.builder().groupId("DEL_A").groupNm("삭제A").build());
        groupManageRepository.flush();
        entityManager.clear();

        List<GroupManage> locked = groupManageRepository.findAllByGroupIdInOrderByGroupIdAscForUpdate(List.of("DEL_A", "DEL_B"));
        assertThat(locked).extracting(GroupManage::getGroupId).containsExactly("DEL_A", "DEL_B");

        int cleared = userRepository.clearGroupIdByGroupIdIn(List.of("DEL_A", "DEL_B"));
        assertThat(cleared).isZero();
        groupManageRepository.deleteAllById(List.of("DEL_A", "DEL_B"));
        groupManageRepository.flush();
        entityManager.clear();

        assertThat(groupManageRepository.findById("DEL_A")).isEmpty();
        assertThat(groupManageRepository.findById("DEL_B")).isEmpty();
    }
}
