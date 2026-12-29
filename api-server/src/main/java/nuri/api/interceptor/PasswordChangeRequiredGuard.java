package nuri.api.interceptor;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.web.servlet.HandlerInterceptor;

import java.util.Set;

/**
 * 관리자가 초기화한 임시 비밀번호로 로그인한 사용자는 비밀번호를 바꾸기 전까지 다른 API 를 쓸 수 없다
 * (2026-10-01 결정 18).
 *
 * <p>종전에는 관리자가 정해 알려 준 비밀번호를 그대로 계속 쓸 수 있어, 관리자도 아는 비밀번호가 계정에 남았다.
 * 화면만 막으면 API 를 직접 부르는 경로가 남으므로 서버가 거부한다. 허용하는 것은 로그인 절차(로그인·로그아웃·
 * 재발급·현재 사용자·로그인 추가 인증)와 본인 정보 조회, 본인 비밀번호 변경뿐이다. 변경하면 표시가 풀리고, 변경은
 * 이전 access token 을 끊으므로 화면은 다시 로그인한다.
 */
public class PasswordChangeRequiredGuard implements HandlerInterceptor {

    /**
     * 변경 의무가 있는 동안 열어 두는 요청. 메서드와 경로가 모두 맞아야 한다 — 인증 경로를 접두사로 열면 같은 경로 아래의 2단계 인증
     * 관리(사이트 정책 변경·해제·복구 코드 재발급·다른 계정 복구)까지 임시 비밀번호로 쓸 수 있다. 추가 인증은 도전 토큰으로 이어지는
     * 로그인 단계만 연다 — 이전 세션 쿠키가 실린 채 다시 로그인하는 요청이 막히지 않게 한다.
     */
    private static final Set<String> WAY_OUT = Set.of(
            "POST /api/v1/auth/login", "POST /api/v1/auth/reissue", "POST /api/v1/auth/logout", "GET /api/v1/auth/me",
            "POST /api/v1/auth/mfa/verify", "POST /api/v1/auth/mfa/enrollment/prepare",
            "POST /api/v1/auth/mfa/enrollment/confirm",
            "POST /api/v1/auth/login/sso/start", "POST /api/v1/auth/login/sso/complete",
            "GET /api/v1/users/me", "PUT /api/v1/users/me/password");

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (!SecurityUtil.isPasswordChangeRequired() || allowed(request.getMethod(), pathWithinApplication(request))) {
            return true;
        }
        throw new BusinessException(CommonErrorCode.PASSWORD_CHANGE_REQUIRED);
    }

    static boolean allowed(String method, String path) {
        return WAY_OUT.contains(method + " " + path);
    }

    private static String pathWithinApplication(HttpServletRequest request) {
        String uri = request.getRequestURI();
        String context = request.getContextPath();
        return context != null && !context.isEmpty() && uri.startsWith(context) ? uri.substring(context.length()) : uri;
    }
}
