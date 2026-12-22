package nuri.business.domain.menu;

import java.util.List;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import static org.assertj.core.api.Assertions.assertThat;

@Transactional
@DisplayName("즐겨찾기 메뉴 리포지토리 테스트")
class BkmkMenuRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private BkmkMenuRepository bkmkMenuRepository;

    @Test
    @DisplayName("사용자/메뉴 일괄 삭제는 일치하는 행만 제거하고 다른 즐겨찾기는 보존한다")
    void deleteByUserIdInAndMenuIdInRemoveOnlyMatchingRows() {
        bkmkMenuRepository.save(BkmkMenu.create(new BkmkMenu.BkmkMenuId(101L, "USR_A"), "메뉴101", null));
        bkmkMenuRepository.save(BkmkMenu.create(new BkmkMenu.BkmkMenuId(102L, "USR_A"), "메뉴102", null));
        bkmkMenuRepository.save(BkmkMenu.create(new BkmkMenu.BkmkMenuId(101L, "USR_B"), "메뉴101", null));
        bkmkMenuRepository.save(BkmkMenu.create(new BkmkMenu.BkmkMenuId(103L, "USR_B"), "메뉴103", null));
        bkmkMenuRepository.flush();

        assertThat(bkmkMenuRepository.deleteByUserIdIn(List.of("USR_A"))).isEqualTo(2);
        assertThat(bkmkMenuRepository.countByIdUserId("USR_A")).isZero();
        assertThat(bkmkMenuRepository.countByIdUserId("USR_B")).isEqualTo(2);

        assertThat(bkmkMenuRepository.deleteByMenuIdIn(List.of(101L))).isEqualTo(1);
        assertThat(bkmkMenuRepository.findByIdUserIdOrderByCrtDtAsc("USR_B"))
                .extracting(row -> row.getId().getMenuId())
                .containsExactly(103L);
    }
}
