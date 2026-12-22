package nuri.foundation.core.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Builder;
import nuri.foundation.core.exception.ErrorCode;
import org.springframework.http.HttpStatus;
import java.time.LocalDateTime;
import java.util.List;

/**
 * 공통 API 응답 규격 (Java 21 Record)
 */
@Builder
public record ApiResponse<T>(
        boolean success,
        int status,
        String code,
        String message,
        T data,
        @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = "yyyy-MM-dd'T'HH:mm:ss")
        LocalDateTime timestamp,
        /**
         * 필드 단위 오류. 입력 검증 실패와 요청 필드를 가리킨 업무 거부({@code BusinessException.forField})에만 있고, 그 밖의
         * 응답에서는 {@code null} 이며 {@code NON_NULL} 이라 직렬화에서 빠진다.
         * {@code message} 에는 오류들을 이어 붙인 문장을 함께 두어 그것을 읽는 클라이언트를 깨지 않는다.
         */
        @JsonInclude(JsonInclude.Include.NON_NULL)
        List<FieldErrorItem> errors) {

    public static <T> ApiResponse<T> success(T data) {
        return ApiResponse.<T>builder()
                .success(true)
                .status(200)
                .code("COMMON_001")
                .message("Success")
                .data(data)
                .timestamp(LocalDateTime.now())
                .build();
    }

    /**
     * [ADR-0036] 자원을 만든 POST 의 성공 응답 — 본문 {@code status} 는 201 이고 {@code data} 는 새 자원의 식별자
     * (식별자를 담은 DTO 포함)다. 핸들러는 {@code @ResponseStatus(HttpStatus.CREATED)} 를 함께 달고, {@code ResponseEntity}
     * 를 돌려주면 {@code ResponseEntity.status(HttpStatus.CREATED)} 로 HTTP 상태를 같게 둔다(가이드 §2 "HTTP 상태와 본문
     * status 는 같다"). 어느 핸들러가 201 인지는 {@code ResponseContractLinterTest} 의 생성 census 가 정한다.
     */
    public static <T> ApiResponse<T> created(T data) {
        return ApiResponse.<T>builder()
                .success(true)
                .status(201)
                .code("COMMON_001")
                .message("Created")
                .data(data)
                .timestamp(LocalDateTime.now())
                .build();
    }

    public static <T> ApiResponse<T> error(ErrorCode errorCode) {
        return ApiResponse.<T>builder()
                .success(false)
                .status(errorCode.getStatus().value())
                .code(errorCode.getCode())
                .message(errorCode.getMessage())
                .data(null)
                .timestamp(LocalDateTime.now())
                .build();
    }

    public static <T> ApiResponse<T> error(ErrorCode errorCode, String message) {
        return ApiResponse.<T>builder()
                .success(false)
                .status(errorCode.getStatus().value())
                .code(errorCode.getCode())
                .message(message)
                .data(null)
                .timestamp(LocalDateTime.now())
                .build();
    }

    /** 필드 단위 검증 오류를 함께 싣는 에러 팩토리. 다른 팩토리는 {@code errors} 를 채우지 않아 null 이다. */
    public static <T> ApiResponse<T> error(ErrorCode errorCode, String message,
            List<FieldErrorItem> errors) {
        return ApiResponse.<T>builder()
                .success(false)
                .status(errorCode.getStatus().value())
                .code(errorCode.getCode())
                .message(message)
                .data(null)
                .errors(errors)
                .timestamp(LocalDateTime.now())
                .build();
    }

    /**
     * HTTP 전송 상태를 명시적으로 지정하는 에러 팩토리.
     * envelope의 {@code status} 필드가 ResponseEntity의 실제 HTTP status와 어긋나는 것을 방지하기 위해,
     * ErrorCode의 기본 status와 다른 상태로 응답해야 하는 핸들러는 이 팩토리로 권위 상태를 명시한다.
     */
    public static <T> ApiResponse<T> error(HttpStatus httpStatus, ErrorCode errorCode, String message) {
        return ApiResponse.<T>builder()
                .success(false)
                .status(httpStatus.value())
                .code(errorCode.getCode())
                .message(message)
                .data(null)
                .timestamp(LocalDateTime.now())
                .build();
    }
}
