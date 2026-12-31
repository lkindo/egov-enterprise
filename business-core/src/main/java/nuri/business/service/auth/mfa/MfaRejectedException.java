package nuri.business.service.auth.mfa;

import org.springframework.security.authentication.BadCredentialsException;

/**
 * 실패 횟수는 noRollbackFor로 보존하고 응답은 기존 안전한 인증 실패 401로 통일한다.
 *
 * <p>인증앱 코드·복구 코드가 틀려 실패 횟수를 올린 거부는 그 계정의 로그인 ID 를 싣는다. 로그인 실패 기록(tb_login_log)에 남겨
 * 비밀번호를 아는 사람의 코드 대입이 감사·경보에 보이게 하려는 것이다. 응답에는 싣지 않는다.
 */
public final class MfaRejectedException extends BadCredentialsException {
    private static final long serialVersionUID = 1L;

    private final String loginId;
    private final boolean oidc;

    public MfaRejectedException() { this(null, false); }

    public MfaRejectedException(String loginId) { this(loginId, false); }

    public MfaRejectedException(String loginId, boolean oidc) {
        super("MFA verification rejected");
        this.loginId = loginId;
        this.oidc = oidc;
    }

    /** 코드가 틀려 실패 횟수를 올린 거부면 그 계정의 로그인 ID, 아니면 null. */
    public String getLoginId() { return loginId; }

    /** OIDC 통합로그인에서 시작한 MFA 도전의 거부인지 여부. */
    public boolean isOidc() { return oidc; }
}
