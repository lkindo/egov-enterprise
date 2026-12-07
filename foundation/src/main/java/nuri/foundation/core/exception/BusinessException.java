package nuri.foundation.core.exception;

import lombok.Getter;

/**
 * 비즈니스 로직 예외 처리를 위한 공통 예외 클래스
 */
@Getter
public class BusinessException extends RuntimeException {

    private final ErrorCode errorCode;

    // [정리] errorDetails/addDetail/getErrorDetails 는 어디서도 사용되지 않고 응답에도 실리지 않던 데드 기능이라 제거.
    //        상세 필드가 필요하면 ApiResponse에 details 필드를 추가하고 핸들러에서 함께 방출하는 방식으로 재도입할 것.

    // 생성자는 오류 코드를 먼저 받는 한 순서만 둔다 — (메시지, 오류 코드) 순서를 함께 두면 호출부마다 인자 순서가 달라지고,
    //   하위 예외가 그 순서를 흉내 내 (String, String) 같은 생성자를 더하면 뒤바뀐 인자가 컴파일된다.
    public BusinessException(ErrorCode errorCode) {
        super(errorCode.getMessage());
        this.errorCode = errorCode;
    }

    public BusinessException(ErrorCode errorCode, String message) {
        super(message);
        this.errorCode = errorCode;
    }
}
