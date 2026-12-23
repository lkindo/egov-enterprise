package nuri.business.service.reservation.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

@Schema(description = "예약 취소 요청")
public record ReservationCancelRequest(
        @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
        @Schema(description = "취소사유. 남의 예약을 취소할 때 필수") @Size(max = 500, message = "취소 사유는 500자까지 입력할 수 있습니다.") String rtrcnRsn) {
}
