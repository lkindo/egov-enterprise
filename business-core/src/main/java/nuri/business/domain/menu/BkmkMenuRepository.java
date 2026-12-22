package nuri.business.domain.menu;

import java.util.Collection;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/** 메뉴 즐겨찾기(2026-09-26 DIP B5 F2). 사용자 축은 esntlId 다. */
public interface BkmkMenuRepository extends JpaRepository<BkmkMenu, BkmkMenu.BkmkMenuId> {

    List<BkmkMenu> findByIdUserIdOrderByCrtDtAsc(String userId);

    long countByIdUserId(String userId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("DELETE FROM BkmkMenu b WHERE b.id.userId IN :userIds")
    int deleteByUserIdIn(@Param("userIds") Collection<String> userIds);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("DELETE FROM BkmkMenu b WHERE b.id.menuId IN :menuIds")
    int deleteByMenuIdIn(@Param("menuIds") Collection<Long> menuIds);
}
