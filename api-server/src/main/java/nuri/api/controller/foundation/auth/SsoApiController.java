package nuri.api.controller.foundation.auth;

import io.swagger.v3.oas.annotations.Operation;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import nuri.business.service.auth.dto.TokenResponse;
import nuri.business.service.auth.sso.SsoService;
import nuri.business.service.auth.sso.dto.SsoDto.SsoComplete;
import nuri.business.service.auth.sso.dto.SsoDto.SsoConfirm;
import nuri.business.service.auth.sso.dto.SsoDto.SsoLink;
import nuri.business.service.auth.sso.dto.SsoDto.SsoStart;
import nuri.foundation.core.annotation.SensitiveOperation;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.security.jwt.JwtTokenProvider;
import nuri.foundation.security.net.ClientIpResolver;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 통합로그인(ADR-0086). 비밀번호를 받거나 세션을 여는 요청은 {@code /auth/login/} 아래에 두어 앞단과 백엔드의 로그인 요청 제한을 그대로 받는다. 표는
 * BFF 가 쿠키로 옮기므로 브라우저의 스크립트에는 가지 않는다.
 */
@RestController
@RequestMapping("/api/v1")
@RequiredArgsConstructor
public class SsoApiController {

    private final SsoService sso;
    private final JwtTokenProvider jwt;
    private final ClientIpResolver clientIps;

    @Operation(operationId = "ssoStartLogin", summary = "통합로그인 시작")
    @PostMapping("/auth/login/sso/start")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoStartLogin')")
    public ApiResponse<SsoStart> ssoStartLogin(HttpServletResponse response) {
        noStore(response);
        return ApiResponse.success(sso.startLogin());
    }

    @Operation(operationId = "ssoCompleteLogin", summary = "통합로그인 완료", description = "비밀번호 로그인과 같은 응답입니다. 실패한 까닭은 알리지 않습니다.")
    @PostMapping("/auth/login/sso/complete")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoCompleteLogin')")
    public ApiResponse<TokenResponse> ssoCompleteLogin(@Valid @RequestBody SsoComplete body, HttpServletRequest request, HttpServletResponse response) {
        noStore(response);
        TokenResponse token = sso.completeLogin(body, clientIps.resolve(request));
        if (token.getRefreshToken() != null) jwt.addRefreshTokenCookie(response, token.getRefreshToken());
        else jwt.removeRefreshTokenCookie(response);
        return ApiResponse.success(token);
    }

    @Operation(operationId = "ssoLink", summary = "내 계정에 이은 통합로그인 조회")
    @GetMapping("/auth/sso/link")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoLink')")
    public ApiResponse<SsoLink> ssoLink(HttpServletResponse response) {
        noStore(response);
        return ApiResponse.success(sso.link());
    }

    @Operation(operationId = "ssoStartLink", summary = "내 계정에 통합로그인 잇기 시작")
    @SensitiveOperation("통합로그인 잇기 시작")
    @PostMapping("/auth/login/sso/link/start")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoStartLink')")
    public ApiResponse<SsoStart> ssoStartLink(@Valid @RequestBody SsoConfirm body, HttpServletResponse response) {
        noStore(response);
        return ApiResponse.success(sso.startLink(body));
    }

    @Operation(operationId = "ssoCompleteLink", summary = "내 계정에 통합로그인 잇기 완료")
    @SensitiveOperation("통합로그인 잇기")
    @PostMapping("/auth/login/sso/link/complete")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoCompleteLink')")
    public ApiResponse<SsoLink> ssoCompleteLink(@Valid @RequestBody SsoComplete body, HttpServletResponse response) {
        noStore(response);
        return ApiResponse.success(sso.completeLink(body));
    }

    @Operation(operationId = "ssoUnlink", summary = "통합로그인 끊기", description = "이 계정의 세션도 함께 끊깁니다.")
    @SensitiveOperation("통합로그인 끊기")
    @PostMapping("/auth/login/sso/link/remove")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoUnlink')")
    public ApiResponse<Void> ssoUnlink(@Valid @RequestBody SsoConfirm body, HttpServletResponse response) {
        noStore(response);
        sso.unlink(body);
        jwt.removeRefreshTokenCookie(response);
        return ApiResponse.success(null);
    }

    @Operation(operationId = "ssoLinkOfUser", summary = "사용자가 이은 통합로그인 조회")
    @GetMapping("/admin/system/users/{userId}/sso-link")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoLinkOfUser')")
    public ApiResponse<SsoLink> ssoLinkOfUser(@PathVariable String userId) {
        return ApiResponse.success(sso.linkOf(userId));
    }

    @Operation(operationId = "ssoUnlinkUser", summary = "사용자가 이은 통합로그인 끊기", description = "그 사용자의 세션도 함께 끊깁니다. 보호 계정이면 권한 설정과 권한 배정 권한도 필요합니다.")
    @SensitiveOperation("사용자의 통합로그인 끊기")
    @DeleteMapping("/admin/system/users/{userId}/sso-link")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.auth.SsoApiController#ssoUnlinkUser')")
    public ApiResponse<Void> ssoUnlinkUser(@PathVariable String userId) {
        sso.unlinkOf(userId);
        return ApiResponse.success(null);
    }

    private static void noStore(HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
    }
}
