package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

@Schema(description = "업무 요청을 다른 창구로 넘기는 요청")
public record WorkRequestTransferRequest(
        @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
        @Schema(description = "넘겨받을 창구") @NotNull(message = "넘길 창구를 선택해 주세요.") Long dmndCnterSn,
        @Schema(description = "넘기는 사유. 요청자와 새 창구의 담당자가 본다") @NotBlank(message = "넘기는 사유를 입력해 주세요.")
        @Size(max = 4000, message = "사유는 4,000자까지 입력할 수 있습니다.") String prcsCn) {
}
