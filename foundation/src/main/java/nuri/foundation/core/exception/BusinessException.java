package nuri.foundation.core.exception;

import lombok.Getter;

/**
 * 비즈니스 로직 예외 처리를 위한 공통 예외 클래스
 */
@Getter
public class BusinessException extends RuntimeException {

    private final ErrorCode errorCode;

    /**
     * 이 사유가 가리키는 요청 필드 이름. 없으면 null 이다. 응답의 {@code errors[].field} 로 실려, 화면이 문구를 해석하지 않고 그 칸에
     * 사유를 붙인다.
     */
    private final String field;

    // 생성자는 오류 코드를 먼저 받는 한 순서만 둔다 — (메시지, 오류 코드) 순서를 함께 두면 호출부마다 인자 순서가 달라지고,
    //   하위 예외가 그 순서를 흉내 내 (String, String) 같은 생성자를 더하면 뒤바뀐 인자가 컴파일된다.
    public BusinessException(ErrorCode errorCode) {
        this(errorCode, errorCode.getMessage());
    }

    public BusinessException(ErrorCode errorCode, String message) {
        this(errorCode, message, null);
    }

    private BusinessException(ErrorCode errorCode, String message, String field) {
        super(message);
        this.errorCode = errorCode;
        this.field = field;
    }

    /**
     * 같은 코드·사유에 요청 필드를 붙인 예외를 만든다. 문자열 둘을 받는 생성자를 공개하면 문구와 필드가 뒤바뀐 인자도 컴파일되므로
     * 필드는 이 메서드로만 붙인다. 하위 예외의 형은 이어지지 않는다 — 필드가 필요한 하위 예외에는 쓰지 않는다.
     */
    public BusinessException forField(String requestField) {
        return new BusinessException(errorCode, getMessage(), requestField);
    }
}
