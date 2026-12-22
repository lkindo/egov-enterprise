package nuri.business.service.menu;

import nuri.business.domain.menu.Menu;
import nuri.business.domain.menu.MenuRepository;
import nuri.business.domain.menu.NavigationGrantRepository;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.menu.dto.MenuDto;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.cache.CacheManager;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.cache.concurrent.ConcurrentMapCacheManager;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/**
 * MenuService의 전체 메뉴 및 계층 조회가 Spring Caching(@EnableCaching) 활성 컨텍스트에서도
 * 로컬 캐시를 거치지 않고 매번 저장소 최신 상태를 읽는지 검증한다.
 */
@DisplayName("MenuService — 로컬 캐시 없이 매 조회마다 DB 를 읽는다")
class MenuServiceCachingTest {

    @Configuration
    @EnableCaching
    static class CachingContext {
        static final MenuRepository MENUS = mock(MenuRepository.class);
        static final NavigationGrantRepository GRANTS = mock(NavigationGrantRepository.class);

        @Bean
        CacheManager cacheManager() {
            return new ConcurrentMapCacheManager();
        }

        @Bean
        MenuService menuService() {
            return new MenuService(MENUS, mock(nuri.business.domain.menu.BkmkMenuRepository.class), GRANTS, mock(AuthorizationAdministrationService.class), mock(SensitiveAuditPort.class));
        }
    }

    private static Menu menu(long id, String name) {
        return Menu.builder().menuSn(id).menuNm(name).menuOrdr((int) id).useYn("Y").modernRoute("/m/" + id).build();
    }

    @Test
    @DisplayName("다른 노드의 변경을 모사해 연속 조회 시 getMenuHierarchy·getAllMenus 모두 최신 메뉴를 즉시 반환한다")
    void readsRepositoryEveryTimeEvenWithCachingEnabled() {
        Menu initial = menu(1L, "초기 메뉴");
        Menu renamed = menu(1L, "수정된 메뉴");
        Menu added = menu(2L, "추가 메뉴");

        given(CachingContext.GRANTS.findAllowedMenuIds(List.of("ROLE_ADMIN"))).willReturn(Set.of(1L, 2L));
        given(CachingContext.MENUS.findAllByOrderByUpMenuSnAscMenuOrdrAsc())
                .willReturn(List.of(initial))
                .willReturn(List.of(renamed, added))
                .willReturn(List.of(initial))
                .willReturn(List.of(renamed, added));

        CustomUserDetails principal = CustomUserDetails.builder()
                .userId("tester")
                .esntlId("TESTER_001")
                .groups(List.of("ROLE_ADMIN"))
                .enabled(true)
                .build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));

        try (var context = new AnnotationConfigApplicationContext(CachingContext.class)) {
            MenuService service = context.getBean(MenuService.class);

            List<MenuDto> firstHierarchy = service.getMenuHierarchy();
            List<MenuDto> secondHierarchy = service.getMenuHierarchy();
            List<MenuDto> firstAll = service.getAllMenus();
            List<MenuDto> secondAll = service.getAllMenus();

            assertThat(firstHierarchy).extracting(MenuDto::getMenuNm).containsExactly("초기 메뉴");
            assertThat(secondHierarchy).extracting(MenuDto::getMenuNm).containsExactly("수정된 메뉴", "추가 메뉴");
            assertThat(firstAll).extracting(MenuDto::getMenuNm).containsExactly("초기 메뉴");
            assertThat(secondAll).extracting(MenuDto::getMenuNm).containsExactly("수정된 메뉴", "추가 메뉴");
            verify(CachingContext.MENUS, times(4)).findAllByOrderByUpMenuSnAscMenuOrdrAsc();
        } finally {
            SecurityContextHolder.clearContext();
        }
    }
}
