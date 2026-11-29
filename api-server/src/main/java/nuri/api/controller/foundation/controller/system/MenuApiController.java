package nuri.api.controller.foundation.controller.system;

import jakarta.validation.Valid;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.service.menu.MenuService;
import nuri.business.service.menu.dto.MenuCreateDto;
import nuri.business.service.menu.dto.MenuDto;
import nuri.business.service.menu.dto.MenuStructureDto.MenuStructure;
import nuri.business.service.menu.dto.MenuStructureDto.MenuStructureSave;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.util.List;
import java.util.stream.Collectors;

/**
 * 메뉴 및 권한별 메뉴 관리를 위한 REST 컨트롤러 (Admin)
 */
@Tag(name = "MenuAdmin", description = "시스템 메뉴 관리 API (Admin)")
@RestController("systemMenuApiController")
@RequestMapping("/api/v1/admin/system/menus")
@RequiredArgsConstructor
public class MenuApiController {

    private final MenuService menuService;

    @Operation(summary = "메뉴 목록 조회", description = "시스템 전체 메뉴 목록을 페이징하여 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#getMenuList')")
    public ResponseEntity<ApiResponse<PageResponse<MenuDto>>> getMenuList(
            @Valid @ModelAttribute BaseSearchDto searchDto) throws Exception {

        List<MenuDto> list = menuService.selectMenuManageList(searchDto);
        int total = menuService.selectMenuManageListTotCnt(searchDto);

        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(list, searchDto.getPageIndex(), searchDto.getPageUnit(), total)));
    }

    @Operation(summary = "메뉴 전체 트리 조회", description = "시스템 메뉴를 트리 구조 구성을 위한 전체 목록으로 조회합니다.")
    @GetMapping("/all")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#getAllMenus')")
    public ResponseEntity<ApiResponse<List<MenuDto>>> getAllMenus() throws Exception {
        return ResponseEntity.ok(ApiResponse.success(menuService.getAllMenus()));
    }

    @Operation(summary = "메뉴 상세 조회", description = "특정 메뉴의 상세 정보를 조회합니다.")
    @GetMapping("/{menuNo}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#getMenu')")
    public ResponseEntity<ApiResponse<MenuDto>> getMenu(@PathVariable Long menuNo) throws Exception {
        return ResponseEntity.ok(ApiResponse.success(menuService.selectMenuManage(menuNo)));
    }

    @Operation(operationId = "getMenuStructure", summary = "메뉴 구조 조회",
            description = "메뉴 구조 편집기가 쓰는 전체 메뉴와 구조 버전을 캐시를 거치지 않고 조회합니다.")
    @GetMapping("/structure")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#getMenuStructure')")
    public ResponseEntity<ApiResponse<MenuStructure>> getMenuStructure() {
        return ResponseEntity.ok(ApiResponse.success(menuService.getMenuStructure()));
    }

    @Operation(operationId = "saveMenuStructure", summary = "메뉴 구조 저장",
            description = "메뉴 위치·속성·추가·삭제와 그 메뉴의 그룹별 메뉴 표시를 한 번에 저장합니다. 구조 버전이 다르면 409 입니다.")
    @PutMapping("/structure")
    @nuri.foundation.core.annotation.SensitiveOperation("메뉴 구조 저장")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#saveMenuStructure')")
    public ResponseEntity<ApiResponse<MenuStructure>> saveMenuStructure(@Valid @RequestBody MenuStructureSave request) {
        return ResponseEntity.ok(ApiResponse.success(menuService.saveMenuStructure(request)));
    }

    @Operation(summary = "메뉴 생성 관리 목록 조회", description = "권한별 메뉴 생성 관리 목록을 조회합니다.")
    @GetMapping("/creation-manage")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#getMenuCreationManageList')")
    public ResponseEntity<ApiResponse<PageResponse<MenuCreateDto>>> getMenuCreationManageList(
            @Valid @ModelAttribute BaseSearchDto searchDto) throws Exception {
        
        List<MenuCreateDto> list = menuService.selectMenuCreatManagList(searchDto);
        int total = menuService.selectMenuCreatManagTotCnt(searchDto);
        
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(list, searchDto.getPageIndex(), searchDto.getPageUnit(), total)));
    }

    @Operation(summary = "권한별 메뉴 목록 조회", description = "특정 권한에 할당된 메뉴 목록 및 상태를 조회합니다.")
    @GetMapping("/creation/{authorCode}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#getMenuCreationList')")
    public ResponseEntity<ApiResponse<List<MenuCreateDto>>> getMenuCreationList(@PathVariable String authorCode) throws Exception {
        MenuCreateDto vo = MenuCreateDto.builder().authrtCd(authorCode).build();
        List<MenuCreateDto> result = menuService.selectMenuCreatList(vo);
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    @Operation(summary = "이전 권한별 메뉴 할당 저장 (지원 종료)",
            description = "이 경로는 400으로 응답합니다. 그룹의 최신 버전을 조회한 뒤 PUT /api/v1/admin/authorization/groups/{code}/grants를 사용하세요. "
                    + "메뉴 구조와 함께 변경하려면 PUT /api/v1/admin/system/menus/structure를 사용하세요.",
            deprecated = true)
    @PostMapping("/creation/{authorCode}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.MenuApiController#createMenuCreation')")
    public ResponseEntity<ApiResponse<Void>> createMenuCreation(
            @PathVariable String authorCode,
            @RequestBody List<Long> menuNos) throws Exception {
        String checkedMenuNoForInsert = menuNos.stream()
                .map(String::valueOf)
                .collect(Collectors.joining(","));
        menuService.insertMenuCreatList(authorCode, checkedMenuNoForInsert);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
