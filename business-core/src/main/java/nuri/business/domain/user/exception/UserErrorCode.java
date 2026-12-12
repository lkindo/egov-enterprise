package nuri.business.domain.user.exception;

import lombok.Getter;
import lombok.RequiredArgsConstructor;
import nuri.foundation.core.exception.ErrorCode;
import org.springframework.http.HttpStatus;

/**
 * User 도메인 전용 에러코드 정의
 */
@Getter
@RequiredArgsConstructor
public enum UserErrorCode implements ErrorCode {

    USER_NOT_FOUND(HttpStatus.NOT_FOUND, "U001", "User Not Found"),
    DUPLICATE_USER_ID(HttpStatus.CONFLICT, "U002", "Duplicate User ID"),
    // 로그인한 사용자가 낸 현재 비밀번호 오답은 인증 실패가 아니라 입력 거부다. 401 이면 화면 공통 재발급 재시도가 같은 요청을
    //   한 번 더 보내 오답 한 번이 실패 두 번으로 세어진다(UserService.applyCurrentPasswordFailure).
    INVALID_PASSWORD(HttpStatus.BAD_REQUEST, "U003", "Invalid Password"),
    AUTHENTICATION_ERROR(HttpStatus.UNAUTHORIZED, "U004", "Authentication Error"),
    USER_RESOURCE_NOT_FOUND(HttpStatus.NOT_FOUND, "U005", "Resource Not Found"),
    USER_INVALID_INPUT_VALUE(HttpStatus.BAD_REQUEST, "U006", "Invalid Input Value");

    private final HttpStatus status;
    private final String code;
    private final String message;
}
