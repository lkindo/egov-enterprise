package nuri.api.controller.foundation.controller.system;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.service.group.GroupManageService;
import nuri.business.service.group.dto.GroupManageDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.ArraySchema;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.util.List;

/**
 * 시스템 사용자 그룹 관리 API 컨트롤러
 */
@Tag(name = "User Group Management", description = "시스템 사용자 그룹 관리 API (Admin)")
@Slf4j
@RestController("systemGroupApiController")
@RequestMapping("/api/v1/admin/system/groups")
@RequiredArgsConstructor
public class GroupApiController {

    private final GroupManageService groupManageService;

    @Operation(summary = "그룹 목록 조회", description = "시스템에 정의된 전체 사용자 그룹 목록을 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.GroupApiController#getGroups')")
    public ResponseEntity<ApiResponse<PageResponse<GroupManageDto>>> getGroups(
            @Valid @ModelAttribute BaseSearchDto searchVO) {
        // [ADR-0036] 다른 목록과 같은 BaseSearchDto 바인딩이다. 종전에는 pageIndex 만 받고 건수를 10 으로 고정해,
        //   그룹 화면의 페이지당 건수 선택이 서버에 닿지 않았다(서비스가 size 를 버리고 여기서 10 으로 덮었다).
        List<GroupManageDto> list = groupManageService.selectGroupList(searchVO);
        int total = groupManageService.selectGroupListTotCnt(searchVO);

        return ResponseEntity.ok(ApiResponse.success(
                PageResponse.of(list, searchVO.getPage(), searchVO.getSize(), total)));
    }

    @Operation(summary = "그룹 상세 조회", description = "특정 사용자 그룹의 상세 정보를 조회합니다.")
    @GetMapping("/{groupId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.GroupApiController#getGroup')")
    public ResponseEntity<ApiResponse<GroupManageDto>> getGroup(@PathVariable String groupId) {
        return ResponseEntity.ok(ApiResponse.success(groupManageService.selectGroup(groupId)));
    }

    @Operation(summary = "그룹 등록", description = "새로운 시스템 사용자 그룹을 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.GroupApiController#createGroup')")
    public ResponseEntity<ApiResponse<String>> createGroup(@Valid @RequestBody GroupManageDto dto) {
        String groupId = groupManageService.insertGroup(dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(groupId));
    }

    @Operation(summary = "그룹 수정", description = "기존 시스템 사용자 그룹 정보를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{groupId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.GroupApiController#updateGroup')")
    public ResponseEntity<ApiResponse<Void>> updateGroup(
            @PathVariable String groupId,
            @Valid @RequestBody GroupManageDto dto) {
        dto.setGroupId(groupId);
        groupManageService.updateGroup(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "그룹 삭제", description = "시스템 사용자 그룹 정보를 삭제합니다. 읽은 버전과 다르면 409 입니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{groupId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.GroupApiController#deleteGroup')")
    public ResponseEntity<ApiResponse<Void>> deleteGroup(
            @PathVariable String groupId,
            @RequestParam @jakarta.validation.constraints.NotNull @jakarta.validation.constraints.Min(0) Integer version) {
        groupManageService.deleteGroup(groupId, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "그룹 다중 삭제", description = "한 번에 최대 "
            + GroupManageService.MAX_BULK_DELETE_GROUPS + "개의 사용자 그룹 정보를 삭제합니다.")
    @DeleteMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.GroupApiController#deleteGroups')")
    public ResponseEntity<ApiResponse<Void>> deleteGroups(
            @io.swagger.v3.oas.annotations.parameters.RequestBody(required = true,
                    content = @Content(array = @ArraySchema(schema = @Schema(implementation = String.class),
                            maxItems = GroupManageService.MAX_BULK_DELETE_GROUPS)))
            @RequestBody @Size(max = GroupManageService.MAX_BULK_DELETE_GROUPS,
                    message = "한 번에 삭제할 그룹 ID는 {max}개 이하여야 합니다.") List<String> groupIds) {
        groupManageService.deleteGroups(groupIds.toArray(new String[0]));
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
