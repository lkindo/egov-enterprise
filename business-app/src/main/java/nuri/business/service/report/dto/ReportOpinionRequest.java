package nuri.business.service.report.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

@Schema(description = "보고함의 의견(메모 보고면 지시) 저장 요청")
public record ReportOpinionRequest(
        @Schema(description = "의견") @NotBlank(message = "의견을 입력해 주세요.") @Size(max = 4000, message = "의견은 4,000자까지 입력할 수 있습니다.") String opinion,
        @Schema(description = "상세에서 받은 확인값") @NotNull @Pattern(regexp = "^[0-9a-f]{64}$", message = "확인값의 형식이 올바르지 않습니다.") String readToken) {
}
