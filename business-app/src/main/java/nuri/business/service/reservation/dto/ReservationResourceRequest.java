package nuri.business.service.reservation.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

@Schema(description = "예약 자원 등록·수정 요청")
public record ReservationResourceRequest(
        @Schema(description = "자원구분코드", allowableValues = {"ROOM", "VHCL"})
        @NotNull(message = "구분을 선택해 주세요.") @Pattern(regexp = "^(?:ROOM|VHCL)$", message = "구분은 회의실이나 차량이어야 합니다.") String rsrcSeCd,
        @Schema(description = "자원명") @NotBlank(message = "이름을 입력해 주세요.") @Size(max = 300, message = "이름은 300자까지 입력할 수 있습니다.") String rsrcNm,
        @Schema(description = "자원위치명") @Size(max = 300, message = "위치는 300자까지 입력할 수 있습니다.") String rsrcPstnNm,
        @Schema(description = "수용인원수") @Min(value = 1, message = "수용 인원은 1명 이상이어야 합니다.")
        @Max(value = 9999, message = "수용 인원은 9,999명까지 입력할 수 있습니다.") Integer actcNope,
        @Schema(description = "자원설명") @Size(max = 4000, message = "설명은 4,000자까지 입력할 수 있습니다.") String rsrcExpln,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"})
        @NotNull(message = "사용 여부를 선택해 주세요.") @Pattern(regexp = "^(?:Y|N)$") String useYn,
        @Schema(description = "화면이 읽은 버전. 수정할 때 필수") @Min(0) Integer version) {
}
