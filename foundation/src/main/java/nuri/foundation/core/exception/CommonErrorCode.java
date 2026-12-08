package nuri.foundation.core.exception;

import lombok.Getter;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;

/**
 * 프레임워크 공통 에러코드 정의
 */
@Getter
@RequiredArgsConstructor
public enum CommonErrorCode implements ErrorCode {

    INVALID_INPUT_VALUE(HttpStatus.BAD_REQUEST, "C001", "Invalid Input Value"),
    METHOD_NOT_ALLOWED(HttpStatus.METHOD_NOT_ALLOWED, "C002", "Method Not Allowed"),
    ENTITY_NOT_FOUND(HttpStatus.NOT_FOUND, "C003", "Entity Not Found"),
    INTERNAL_SERVER_ERROR(HttpStatus.INTERNAL_SERVER_ERROR, "C004", "Server Error"),
    INVALID_TYPE_VALUE(HttpStatus.BAD_REQUEST, "C005", "Invalid Type Value"),
    HANDLE_ACCESS_DENIED(HttpStatus.FORBIDDEN, "C006", "Access is Denied"),
    RESOURCE_NOT_FOUND(HttpStatus.NOT_FOUND, "C007", "Resource Not Found"),
    DUPLICATE_RESOURCE(HttpStatus.CONFLICT, "C008", "Duplicate Resource"),
    INVALID_INPUT(HttpStatus.BAD_REQUEST, "C009", "Invalid Input"),
    ACCESS_DENIED(HttpStatus.FORBIDDEN, "C010", "Access Denied"),
    UNSUPPORTED_MEDIA_TYPE(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "C011", "Unsupported Media Type"),
    INVALID_STATE(HttpStatus.BAD_REQUEST, "C012", "Invalid State Transition"),
    CONCURRENT_MODIFICATION(HttpStatus.CONFLICT, "C013", "Concurrent Modification Conflict"),
    /**
     * 요청은 올바르지만 자원의 현재 상태와 충돌해 처리할 수 없을 때 — 고칠 입력이 없어 400 이 아니다. 참조가 남은 삭제(소속 사용자나
     * 하위 부서가 남은 부서), 정원·마감·비활성으로 받지 않는 신청·가입, 보관 한도에 닿은 저장이 여기에 든다. 동시 수정 충돌은
     * {@link #CONCURRENT_MODIFICATION} 이다 — 화면은 둘을 코드로 가른다.
     */
    RESOURCE_IN_USE(HttpStatus.CONFLICT, "C014", "Resource In Use"),
    TOO_MANY_REQUESTS(HttpStatus.TOO_MANY_REQUESTS, "C015", "Too Many Requests"),

    UNAUTHORIZED(HttpStatus.UNAUTHORIZED, "A001", "Unauthorized Access"),
    INVALID_TOKEN(HttpStatus.UNAUTHORIZED, "A002", "Invalid JWT Token"),
    EXPIRED_TOKEN(HttpStatus.UNAUTHORIZED, "A003", "Expired JWT Token"),
    AUTH_ERROR(HttpStatus.UNAUTHORIZED, "A004", "Authentication Failed"),
    LOGIN_FAILED(HttpStatus.UNAUTHORIZED, "A005", "Login Failed"),
    LOGIN_POLICY_LIMITED(HttpStatus.FORBIDDEN, "A006", "Login Policy Restricted (Account Blocked)"),
    LOGIN_POLICY_IP_MISMATCH(HttpStatus.FORBIDDEN, "A007", "Login Policy Restricted (IP Mismatch)"),
    LOGIN_POLICY_TIME_RESTRICTED(HttpStatus.FORBIDDEN, "A008", "Login Policy Restricted (Time Out of Range)"),
    /** 관리자가 초기화한 임시 비밀번호로는 비밀번호 변경 밖의 기능을 쓸 수 없다(2026-10-01 결정 18). */
    PASSWORD_CHANGE_REQUIRED(HttpStatus.FORBIDDEN, "A009", "Password Change Required"),
    /** 단일 세션 정책에서 다른 기기·브라우저의 새 로그인으로 현재 리프레시 토큰이 대체됐을 때. */
    SESSION_REPLACED(HttpStatus.UNAUTHORIZED, "A010", "Session Replaced By Another Login"),

    INTERNAL_ERROR(HttpStatus.INTERNAL_SERVER_ERROR, "S001", "Internal Server Error"),
    SERVER_OVERLOAD(HttpStatus.SERVICE_UNAVAILABLE, "S002", "Server Overload"),
    /**
     * 경로는 존재하나 뒤에 구현이 없을 때. 저장하지 않고 200 을 돌려주는 '거짓 성공' 을 금지하기 위한 코드다.
     * 미구현을 200 으로 위장하면 운영자가 저장됐다고 믿고 판단하게 된다.
     */
    NOT_IMPLEMENTED(HttpStatus.NOT_IMPLEMENTED, "S003", "Not Implemented");

    private final HttpStatus status;
    private final String code;
    private final String message;
}
