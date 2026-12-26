package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

@Schema(description = "업무 요청의 반려·완료·다시 열기 요청")
public record WorkRequestReasonRequest(
        @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
        @Schema(description = "반려나 다시 여는 사유, 완료하면 처리한 내용") @NotBlank(message = "내용을 입력해 주세요.")
        @Size(max = 4000, message = "4,000자까지 입력할 수 있습니다.") String prcsCn) {
}
