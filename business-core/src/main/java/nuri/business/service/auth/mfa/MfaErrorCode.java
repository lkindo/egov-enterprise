package nuri.business.service.auth.mfa;

import lombok.Getter;
import lombok.RequiredArgsConstructor;
import nuri.foundation.core.exception.ErrorCode;
import org.springframework.http.HttpStatus;

@Getter
@RequiredArgsConstructor
public enum MfaErrorCode implements ErrorCode {
    UNAVAILABLE(HttpStatus.SERVICE_UNAVAILABLE, "MFA503", "2단계 인증을 준비 중입니다. 관리자에게 문의해 주세요."),
    SITE_DISABLED(HttpStatus.CONFLICT, "MFA409", "관리자가 2단계 인증을 꺼 두었습니다. 다시 켜질 때까지 인증앱 등록·해제와 복구 코드 재발급을 할 수 없습니다.");
    private final HttpStatus status;
    private final String code;
    private final String message;
}
