package nuri.business.domain.menu;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import java.util.List;

@Repository
public interface MenuRepository extends JpaRepository<Menu, Long>, MenuRowLockRepository {

    /**
     * 메뉴 구조를 캐시를 거치지 않고 DB 에서 읽는다 — 메뉴 목록 캐시는 인스턴스마다 따로 10분이라 그 값으로 버전을 만들면
     * 다른 인스턴스에서 저장할 때 409 가 되풀이된다.
     */
    @Query(value = """
            SELECT menu_sn AS "menuSn", up_menu_sn AS "upMenuSn", menu_ordr AS "menuOrdr", menu_nm AS "menuNm",
                   use_yn AS "useYn", modern_route AS "modernRoute", menu_expln AS "menuExpln"
            FROM tb_menu_info ORDER BY menu_sn
            """, nativeQuery = true)
    List<StructureRow> findStructureRows();

    List<Menu> findAllByOrderByUpMenuSnAscMenuOrdrAsc();

    org.springframework.data.domain.Page<Menu> findByMenuNmContainingIgnoreCase(String menuNm,
            org.springframework.data.domain.Pageable pageable);

    long countByMenuNmContainingIgnoreCase(String menuNm);

    // [V2_13 결속] 일괄 삭제 시 "삭제 집합 밖의 자식" 존재 검사 (자기참조 FK 가드)
    int countByUpMenuSnAndMenuSnNotIn(Long upMenuSn, java.util.Collection<Long> menuSns);

}

