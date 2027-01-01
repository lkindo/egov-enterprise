package nuri.api.controller.foundation.controller.system.login;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.common.ServerSortWhitelist;
import nuri.business.domain.login.LoginPolicyListFilter;
import nuri.business.service.login.LoginPolicyManageService;
import nuri.business.service.login.dto.LoginPolicyDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Sort;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.util.Map;

/**
 * 로그인 정책 관리를 위한 REST API 컨트롤러.
 *
 * <p>[2026-08-27 인가 보강] 이 컨트롤러는 5개 엔드포인트 어디에도 메서드 인가가 없었고
 * URL 게이트({@code secure-paths} 의 {@code /api/v1/admin/**} → {@code ADMIN_ALL}) <b>한 겹</b>에만
 * 의존했다. 그 매핑 한 줄이 빠지면 접속 IP 제한·허용 시간대·2단계 인증(OTP) 설정이 함께 열린다.
 *
 * <p>지금은 핸들러마다 operation binding 이 있다 — 조회 {@code LOGIN_POL_READ}, 등록·수정·삭제
 * {@code LOGIN_POL_CREATE}·{@code LOGIN_POL_UPDATE}·{@code LOGIN_POL_DELETE}(기본 그룹 ROLE_ADMIN·ROLE_SYSTEM).
 * HTTP 계층({@code OperationAuthorizationManager})과 메서드 계층
 * ({@code @PreAuthorize("@permissionPolicy.allowed(...)")})이 같은 binding 을 이중 집행하고,
 * 보호 계정 대상 쓰기는 서비스가 한 번 더 막는다.
 *
 * <p>개인정보 증적처럼 열람 자체가 통제 대상인 자원이 아니므로 {@code ROLE_SYSTEM} 강제 제외
 * ({@code excludedGroups})는 두지 않는다 — 인가 의미를 넓히지도 좁히지도 않는다(H3).
 */
@Slf4j
@Tag(name = "LoginPolicy", description = "로그인 정책 관리 API (Admin)")
@RestController("systemLoginPolicyApiController")
@RequestMapping("/api/v1/admin/system/login-policies")
@RequiredArgsConstructor
public class LoginPolicyApiController {

    private final LoginPolicyManageService loginPolicyManageService;

    /** 로그인 정책 목록 서버 정렬 허용 목록 — tb_user_info 인덱스 열(userId uk·userNm ix)만 연다. */
    private static final ServerSortWhitelist LOGIN_POLICY_SORT =
            ServerSortWhitelist.of(Map.of("userId", "userId", "userNm", "userNm"));

    @Operation(summary = "로그인 정책 목록 조회", description = "전체 사용자와 로그인 정책을 페이징하여 조회합니다. "
            + "정책 설정 여부(regYn: Y 설정됨·N 미설정)와 접속 제한 여부(lmtYn: Y 제한됨·N 정상)로 좁힐 수 있고, "
            + "정렬은 sortBy(userId 로그인 ID·userNm 성명, 인덱스가 받치는 열만)와 sortDir(asc·desc)로 목록 전체에 걸립니다. "
            + "비우면 로그인 ID 오름차순이며 어휘 밖 값은 400 입니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.login.LoginPolicyApiController#getLoginPolicyList')")
    public ResponseEntity<ApiResponse<PageResponse<LoginPolicyDto>>> getLoginPolicyList(
            @Valid @ModelAttribute BaseSearchDto searchDto,
            @Parameter(description = "정책 설정 여부(Y 설정됨·N 미설정)", schema = @Schema(allowableValues = { "Y", "N" }))
            @RequestParam(required = false) String regYn,
            @Parameter(description = "접속 제한 여부(Y 제한됨·N 정상)", schema = @Schema(allowableValues = { "Y", "N" }))
            @RequestParam(required = false) String lmtYn,
            @Parameter(description = "정렬 기준(userId 로그인 ID·userNm 성명)", schema = @Schema(allowableValues = { "userId", "userNm" }))
            @RequestParam(required = false) String sortBy,
            @Parameter(description = "정렬 방향(asc·desc)", schema = @Schema(allowableValues = { "asc", "desc" }))
            @RequestParam(required = false) String sortDir) {
        Sort sort = LOGIN_POLICY_SORT.resolve(sortBy, sortDir);
        LoginPolicyListFilter filter = LoginPolicyListFilter.of(regYn, lmtYn);
        return ResponseEntity.ok(ApiResponse.success(
                PageResponse.of(loginPolicyManageService.selectLoginPolicyPage(searchDto, filter, sort))));
    }

    @Operation(summary = "로그인 정책 상세 조회")
    @GetMapping("/{userId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.login.LoginPolicyApiController#getLoginPolicy')")
    public ResponseEntity<ApiResponse<LoginPolicyDto>> getLoginPolicy(
            @PathVariable("userId") String userId) {
        LoginPolicyDto result = loginPolicyManageService.selectLoginPolicy(userId);
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    @Operation(summary = "로그인 정책 등록")
    @nuri.foundation.core.annotation.SensitiveOperation("로그인 정책 등록")
    @PostMapping("/{userId}")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.login.LoginPolicyApiController#insertLoginPolicy')")
    public ResponseEntity<ApiResponse<String>> insertLoginPolicy(
            @PathVariable("userId") String userId,
            @Valid @RequestBody LoginPolicyDto loginPolicy) {
        loginPolicy.setUserId(userId);
        loginPolicyManageService.insertLoginPolicy(loginPolicy);
        // 로그인 정책은 사용자 ID 로 식별한다(PUT·DELETE /{userId}).
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(userId));
    }

    @Operation(summary = "로그인 정책 수정")
    @nuri.foundation.core.annotation.SensitiveOperation("로그인 정책 변경")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{userId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.login.LoginPolicyApiController#updateLoginPolicy')")
    public ResponseEntity<ApiResponse<Void>> updateLoginPolicy(
            @PathVariable("userId") String userId,
            @Valid @RequestBody LoginPolicyDto loginPolicy) {
        loginPolicy.setUserId(userId);
        loginPolicyManageService.updateLoginPolicy(loginPolicy);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "로그인 정책 삭제", description = "정책이 이미 없으면 아무 일도 하지 않습니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @nuri.foundation.core.annotation.SensitiveOperation("로그인 정책 삭제")
    @DeleteMapping("/{userId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.login.LoginPolicyApiController#deleteLoginPolicy')")
    public ResponseEntity<ApiResponse<Void>> deleteLoginPolicy(
            @PathVariable("userId") String userId,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        LoginPolicyDto dto = LoginPolicyDto.builder().userId(userId).version(version).build();
        loginPolicyManageService.deleteLoginPolicy(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
