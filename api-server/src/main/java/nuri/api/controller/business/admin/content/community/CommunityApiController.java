package nuri.api.controller.business.admin.content.community;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.community.CommunityService;
import nuri.business.service.community.dto.CommunityDto;
import nuri.business.service.community.dto.CommunityMemberDto;
import nuri.business.service.community.dto.CommunityTemplateOptionsDto;
import nuri.business.domain.community.CommunityMemberStatus;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.web.bind.annotation.*;
import java.util.List;

@Tag(name = "Community", description = "커뮤니티 관리 API (Admin)")
@RestController("systemCommunityApiController")
@RequestMapping("/api/v1/admin/content/community")
@RequiredArgsConstructor
public class CommunityApiController {

    private final CommunityService communityService;

    @Operation(summary = "커뮤니티 목록 조회", description = "시스템에 등록된 전체 커뮤니티 목록을 페이징하여 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#getCommunities')")
    public ResponseEntity<ApiResponse<PageResponse<CommunityDto>>> getCommunities(
            @RequestParam(required = false) String searchCnd,
            @RequestParam(required = false) String searchWrd,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<CommunityDto> page = communityService.getCommunityList(searchCnd, searchWrd, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "커뮤니티 상세 조회", description = "특정 커뮤니티의 상세 기본 정보를 조회합니다.")
    @GetMapping("/{cmntySn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#getCommunity')")
    public ResponseEntity<ApiResponse<CommunityDto>> getCommunity(
            @Parameter(description = "커뮤니티 일련번호") @PathVariable Long cmntySn) {
        return ResponseEntity.ok(ApiResponse.success(communityService.getCommunity(cmntySn)));
    }

    @Operation(summary = "커뮤니티 개설 신청/등록", description = "새로운 커뮤니티 개설을 신청하거나 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#createCommunity')")
    public ResponseEntity<ApiResponse<CommunityDto>> createCommunity(
            @AuthenticationPrincipal UserDetails userDetails,
            @Valid @RequestBody CommunityDto communityDto) {
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED)
                .body(ApiResponse.created(communityService.createCommunity(userDetails.getUsername(), communityDto)));
    }

    @Operation(summary = "커뮤니티 정보 수정", description = "커뮤니티 명칭, 소개 등 기본 정보를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{cmntySn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#updateCommunity')")
    public ResponseEntity<ApiResponse<Void>> updateCommunity(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "커뮤니티 일련번호") @PathVariable Long cmntySn,
            @Valid @RequestBody CommunityDto communityDto) {
        communityDto.setCmntySn(cmntySn);
        communityService.updateCommunity(userDetails.getUsername(), communityDto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "커뮤니티 폐쇄/삭제", description = "커뮤니티를 폐쇄 처리하거나 삭제합니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{cmntySn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#deleteCommunity')")
    public ResponseEntity<ApiResponse<Void>> deleteCommunity(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "커뮤니티 일련번호") @PathVariable Long cmntySn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        communityService.deleteCommunity(cmntySn, userDetails.getUsername(), version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /**
     * 관리 창의 템플릿 후보. 템플릿은 커뮤니티의 선택 연동이라, 관리 창이 템플릿 관리 API 를 직접 부르면 템플릿이
     * 빠진 구성에서 그 호출이 남는다. 후보는 커뮤니티 API 로 받고, 템플릿 기능이 템플릿 조회 권한을 다시 확인한다.
     */
    @Operation(summary = "커뮤니티 템플릿 후보",
            description = "커뮤니티에 새로 지정할 수 있는 사용 중 템플릿을 조회합니다. 이 구성에 템플릿 기능이 없으면 available=false 와 빈 목록입니다. 템플릿 조회 권한이 없으면 403 입니다.")
    @GetMapping("/template-options")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#getTemplateOptions')")
    public ResponseEntity<ApiResponse<CommunityTemplateOptionsDto>> getTemplateOptions() {
        return ResponseEntity.ok(ApiResponse.success(communityService.getTemplateOptions()));
    }

    // ─── 멤버십 ──────────────────────────────────────────────────────────
    //   가입 신청(mbrSttsCd='A')을 읽고 승인·반려로 옮기는 첫 경로다(GAP-CMTY-001). 이 컨트롤러의 다른 핸들러처럼
    //   HTTP·메서드 계층이 같은 operation binding 을 집행하고, 멤버십 전이는 사람의 소속을 바꾸는 쓰기라
    //   서비스 2차 가드(SecurityUtil.assertPermission — COMMUNITY_READ_ALL·COMMUNITY_APPROVE·COMMUNITY_REJECT,
    //   탈퇴는 assertOwnerOrPermissionByEsntlId + COMMUNITY_UPDATE_ALL)까지 함께 둔다(백엔드 헌법 제8조).

    @Operation(summary = "커뮤니티 회원·가입 신청 목록",
            description = "커뮤니티의 회원과 가입 신청을 페이징 조회합니다. status 를 주면 그 상태만(REQUESTED=가입 신청, APPROVED=회원). 이름은 사용자 도메인에서 해석하며 연락처는 싣지 않습니다.")
    @GetMapping("/{cmntySn}/members")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#getMembers')")
    public ResponseEntity<ApiResponse<PageResponse<CommunityMemberDto>>> getMembers(
            @Parameter(description = "커뮤니티 일련번호") @PathVariable Long cmntySn,
            @Parameter(description = "멤버십 상태 필터(REQUESTED·APPROVED·WITHDRAWN). 생략하면 전체")
            @RequestParam(required = false) CommunityMemberStatus status,
            @PageableDefault(size = 20) Pageable pageable) {
        Page<CommunityMemberDto> page = communityService.getMembers(cmntySn, status, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "커뮤니티 가입 신청 승인", description = "가입 신청 상태(REQUESTED)인 사용자를 회원으로 승인합니다. 신청 상태가 아니면 400 입니다.")
    @PatchMapping("/{cmntySn}/members/{userId}/approve")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#approveMember')")
    public ResponseEntity<ApiResponse<Void>> approveMember(
            @Parameter(description = "커뮤니티 일련번호") @PathVariable Long cmntySn,
            @Parameter(description = "사용자 식별자(esntlId)") @PathVariable String userId) {
        communityService.approveMember(cmntySn, userId);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "커뮤니티 회원 탈퇴 처리", description = "승인된 회원(APPROVED)을 탈퇴 상태(WITHDRAWN)로 옮깁니다. 행은 남아 가입·탈퇴 일자를 보존하고, 회원 전용 게시판 접근이 즉시 끊깁니다. 회원이 아니면 400 입니다. 탈퇴한 사용자는 다시 가입을 신청할 수 있습니다.")
    @PatchMapping("/{cmntySn}/members/{userId}/withdraw")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#withdrawMember')")
    public ResponseEntity<ApiResponse<Void>> withdrawMember(
            @Parameter(description = "커뮤니티 일련번호") @PathVariable Long cmntySn,
            @Parameter(description = "사용자 식별자(esntlId)") @PathVariable String userId) {
        communityService.withdrawMember(cmntySn, userId);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "커뮤니티 가입 신청 반려", description = "가입 신청 상태(REQUESTED)인 행을 삭제합니다. 사용자는 다시 신청할 수 있습니다. 이미 회원인 행은 반려 대상이 아니라 400 입니다(탈퇴 처리는 별도).")
    @DeleteMapping("/{cmntySn}/members/{userId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#rejectMember')")
    public ResponseEntity<ApiResponse<Void>> rejectMember(
            @Parameter(description = "커뮤니티 일련번호") @PathVariable Long cmntySn,
            @Parameter(description = "사용자 식별자(esntlId)") @PathVariable String userId) {
        communityService.rejectMember(cmntySn, userId);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "포틀릿용 커뮤니티 목록", description = "메인 화면 포틀릿 표시에 최적화된 커뮤니티 목록을 조회합니다.")
    @GetMapping("/portlet")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.admin.content.community.CommunityApiController#getCommunityPortlet')")
    public ResponseEntity<ApiResponse<List<CommunityDto>>> getCommunityPortlet() {
        return ResponseEntity.ok(ApiResponse.success(communityService.getCommunityListPortlet()));
    }
}
