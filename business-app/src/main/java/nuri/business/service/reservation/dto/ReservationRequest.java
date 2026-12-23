package nuri.business.service.reservation.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.LocalDateTime;

/** 예약과 예약 변경의 요청. 예약자는 받지 않는다 — 로그인한 사람으로 고정한다. */
@Schema(description = "예약·예약 변경 요청")
public record ReservationRequest(
        @Schema(description = "자원일련번호") @NotNull(message = "예약할 자원을 선택해 주세요.") Long rsrcSn,
        @Schema(description = "예약명(사용 목적). 예약자와 관리자에게만 보인다")
        @NotBlank(message = "사용 목적을 입력해 주세요.") @Size(max = 100, message = "사용 목적은 100자까지 입력할 수 있습니다.") String rsvtNm,
        @Schema(description = "예약시작일시(한국 시각, 분 단위)") @NotNull(message = "시작 일시를 입력해 주세요.") LocalDateTime rsvtBgngDt,
        @Schema(description = "예약종료일시(한국 시각, 분 단위). 이 시각은 예약에 들어가지 않는다")
        @NotNull(message = "종료 일시를 입력해 주세요.") LocalDateTime rsvtEndDt,
        @Schema(description = "화면이 읽은 버전. 변경할 때 필수") @Min(0) Integer version) {
}
