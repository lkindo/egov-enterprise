package nuri.business.domain.menu;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.auth.MenuAuthorityProjection;
import nuri.foundation.core.persistence.VendorSqlDialect;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;

/** 메뉴 노출은 NAVIGATION grant만 소비하며 OPERATION 권한으로 승격하지 않는다. */
@Repository
@RequiredArgsConstructor
public class NavigationGrantRepository {
    private final NamedParameterJdbcTemplate jdbc;
    private final VendorSqlDialect vendorSql;

    public Set<Long> findAllowedMenuIds(List<String> groups) {
        if (groups.isEmpty()) {
            return Set.of();
        }
        return new HashSet<>(jdbc.query("""
                SELECT DISTINCT menu.menu_sn
                  FROM tb_menu_info menu
                  JOIN tb_authrt_grnt_map grant_row
                    ON grant_row.authrt_grnt_cd=%s
                 WHERE grant_row.authrt_type_cd='NAVIGATION'
                   AND grant_row.authrt_cd IN (:groups)
                """.formatted(menuGrantCode()), Map.of("groups", groups), (result, row) -> result.getLong("menu_sn")));
    }

    /** 기존 메뉴 배정 조회 API의 읽기 호환 표현이다. 저장은 버전이 있는 새 계약을 사용한다. */
    public List<MenuAuthorityProjection> selectMenuCreatList(String group) {
        return jdbc.query("""
                SELECT menu.menu_sn,menu.menu_nm,menu.up_menu_sn,
                       CASE WHEN EXISTS (
                           SELECT 1 FROM tb_authrt_grnt_map grant_row
                            WHERE grant_row.authrt_cd=:group
                              AND grant_row.authrt_type_cd='NAVIGATION'
                              AND grant_row.authrt_grnt_cd=%s
                       ) THEN 'Y' ELSE 'N' END AS reg_yn
                  FROM tb_menu_info menu
                 ORDER BY menu.menu_ordr,menu.menu_sn
                """.formatted(menuGrantCode()), Map.of("group", group), (result, row) -> MenuAuthorityProjection.builder()
                .authrtCd(group)
                .menuSn(result.getLong("menu_sn"))
                .menuNm(result.getString("menu_nm"))
                .upperMenuSn(result.getObject("up_menu_sn", Long.class))
                .regYn(result.getString("reg_yn"))
                .build());
    }

    private String menuGrantCode() {
        return vendorSql.castToVarchar("menu.menu_sn", 20);
    }
}
