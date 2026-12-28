package nuri.api.controller.foundation.controller.system;

import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.auth.dto.AuthorizationDto.*;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import io.swagger.v3.oas.annotations.tags.Tag;

@RestController
@RequestMapping("/api/v1/admin/authorization")
@RequiredArgsConstructor
@Tag(name="Authorization", description="복수 그룹 및 기능 권한 관리")
public class AuthorizationApiController {
    private final AuthorizationAdministrationService service;

    @GetMapping("/catalog")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzCatalog", summary="권한 카탈로그 조회")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#catalog')")
    public ApiResponse<Catalog> catalog() { return ApiResponse.success(service.catalog()); }

    @GetMapping("/groups")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzGroups", summary="권한 그룹 목록 조회")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#groups')")
    public ApiResponse<List<GroupSummary>> groups() { return ApiResponse.success(service.groups()); }

    @GetMapping("/groups/{code}")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzGroup", summary="권한 그룹 상세 조회")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#group')")
    public ApiResponse<GroupSnapshot> group(@PathVariable String code) { return ApiResponse.success(service.group(code)); }

    @GetMapping("/groups/{code}/members")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzGroupMembers", summary="그룹에 배정된 사용자")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#groupMembers')")
    public ApiResponse<PageResponse<GroupMember>> groupMembers(@PathVariable String code,
            @org.springframework.data.web.PageableDefault(size=20) @nuri.api.support.UnsortedPageable org.springframework.data.domain.Pageable page) {
        return ApiResponse.success(PageResponse.of(service.groupMembers(code,page.getPageNumber(),page.getPageSize())));
    }

    @PatchMapping("/groups/{code}/members")
    @nuri.foundation.core.annotation.SensitiveOperation("권한 그룹 구성원 변경")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzChangeGroupMembers", summary="그룹 구성원 일괄 추가·회수")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#changeGroupMembers')")
    public ApiResponse<GroupMembersChange> changeGroupMembers(@PathVariable String code,@Valid @RequestBody ChangeGroupMembers request) {
        return ApiResponse.success(service.changeGroupMembers(code,request));
    }

    @PostMapping("/groups/{code}/copies")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @nuri.foundation.core.annotation.SensitiveOperation("권한 그룹 복제")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzCopyGroup", summary="권한 그룹 복제")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#copyGroup')")
    public ApiResponse<GroupSnapshot> copyGroup(@PathVariable String code,@Valid @RequestBody CopyGroup request) {
        return ApiResponse.created(service.copyGroup(code,request));
    }

    @GetMapping("/grants")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzGrantMatrix", summary="전체 그룹 권한")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#grantMatrix')")
    public ApiResponse<GrantMatrix> grantMatrix() { return ApiResponse.success(service.grantMatrix()); }

    @PostMapping("/groups")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @nuri.foundation.core.annotation.SensitiveOperation("권한 그룹 생성")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzCreateGroup", summary="권한 그룹 등록")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#createGroup')")
    public ApiResponse<GroupSnapshot> createGroup(@Valid @RequestBody CreateGroup request) { return ApiResponse.created(service.createGroup(request)); }

    @nuri.api.support.ConflictResponse("권한 그룹 버전이 다름 (code: C013)")
    @PutMapping("/groups/{code}")
    @nuri.foundation.core.annotation.SensitiveOperation("권한 그룹 변경")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzUpdateGroup", summary="권한 그룹 수정")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#updateGroup')")
    public ApiResponse<GroupSnapshot> updateGroup(@PathVariable String code,@Valid @RequestBody UpdateGroup request) { return ApiResponse.success(service.updateGroup(code,request)); }

    @DeleteMapping("/groups/{code}")
    @nuri.foundation.core.annotation.SensitiveOperation("권한 그룹 삭제")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzDeleteGroup", summary="권한 그룹 삭제")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#deleteGroup')")
    public ApiResponse<Void> deleteGroup(@PathVariable String code,@RequestParam String version) { service.deleteGroup(code,version); return ApiResponse.success(null); }

    @nuri.api.support.ConflictResponse("권한 그룹의 권한 배정 버전이 다름 (code: C013)")
    @PutMapping("/groups/{code}/grants")
    @nuri.foundation.core.annotation.SensitiveOperation("그룹 기능 권한 변경")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzReplaceGrants", summary="권한 그룹의 권한 일괄 교체")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#replaceGrants')")
    public ApiResponse<GroupSnapshot> replaceGrants(@PathVariable String code,@Valid @RequestBody ReplaceGrants request) { return ApiResponse.success(service.replaceGrants(code,request)); }

    @GetMapping("/users/{userId}/groups")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzMemberships", summary="사용자의 권한 그룹 조회")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#memberships')")
    public ApiResponse<MembershipSnapshot> memberships(@PathVariable String userId) { return ApiResponse.success(service.memberships(userId)); }

    @nuri.api.support.ConflictResponse("사용자의 그룹 배정 버전이 다름 (code: C013)")
    @PutMapping("/users/{userId}/groups")
    @nuri.foundation.core.annotation.SensitiveOperation("사용자 그룹 변경")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzReplaceMemberships", summary="사용자의 권한 그룹 일괄 교체")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#replaceMemberships')")
    public ApiResponse<Void> replaceMemberships(@PathVariable String userId,@Valid @RequestBody ReplaceGroups request) { service.replaceMemberships(userId,request); return ApiResponse.success(null); }

    @GetMapping("/users")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzUsers", summary="권한 배정 대상 사용자 검색")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#users')")
    public ApiResponse<PageResponse<UserChoice>> users(@RequestParam(defaultValue="") String keyword,
            @org.springframework.data.web.PageableDefault(size=20) @nuri.api.support.UnsortedPageable org.springframework.data.domain.Pageable page) {
        return ApiResponse.success(PageResponse.of(service.users(keyword,page.getPageNumber(),page.getPageSize())));
    }

    @GetMapping("/history")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzHistory", summary="권한 변경 이력 조회")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#history')")
    public ApiResponse<PageResponse<Change>> history(@org.springframework.data.web.PageableDefault(size=20) @nuri.api.support.UnsortedPageable org.springframework.data.domain.Pageable page,
            @RequestParam(required=false) String groupCode, @RequestParam(required=false) String userId, @RequestParam(required=false) String actorId,
            @RequestParam(required=false) @org.springframework.format.annotation.DateTimeFormat(iso=org.springframework.format.annotation.DateTimeFormat.ISO.DATE) java.time.LocalDate fromDate,
            @RequestParam(required=false) @org.springframework.format.annotation.DateTimeFormat(iso=org.springframework.format.annotation.DateTimeFormat.ISO.DATE) java.time.LocalDate toDate) {
        return ApiResponse.success(PageResponse.of(service.history(page.getPageNumber(),page.getPageSize(),groupCode,userId,actorId,fromDate,toDate)));
    }

    @GetMapping("/departments")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzDepartments", summary="권한 배정 대상 부서 목록 조회")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#departments')")
    public ApiResponse<List<DepartmentChoice>> departments() { return ApiResponse.success(service.departments()); }

    @GetMapping("/departments/{departmentId}/memberships")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzDepartmentMemberships", summary="부서의 권한 그룹 조회")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#departmentMemberships')")
    public ApiResponse<DepartmentSnapshot> departmentMemberships(@PathVariable String departmentId) {
        return ApiResponse.success(service.departmentMemberships(departmentId));
    }

    @nuri.api.support.ConflictResponse("부서 구성원 배정 버전이 다름 (code: C013)")
    @PutMapping("/departments/{departmentId}/memberships")
    @nuri.foundation.core.annotation.SensitiveOperation("부서 구성원 그룹 변경")
    @io.swagger.v3.oas.annotations.Operation(operationId="authzUpdateDepartmentMemberships", summary="부서의 권한 그룹 변경")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AuthorizationApiController#changeDepartmentGroups')")
    public ApiResponse<DepartmentSnapshot> changeDepartmentGroups(@PathVariable String departmentId,@Valid @RequestBody ChangeDepartmentGroups request) {
        return ApiResponse.success(service.changeDepartmentGroups(departmentId,request));
    }
}
