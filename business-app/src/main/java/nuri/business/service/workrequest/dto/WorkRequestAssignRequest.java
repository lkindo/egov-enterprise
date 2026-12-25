package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

@Schema(description = "업무 요청의 담당자를 정하는 요청")
public record WorkRequestAssignRequest(
        @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
        @Schema(description = "맡을 담당자의 내부 번호") @NotBlank(message = "담당자를 선택해 주세요.") @Size(max = 20) String picId) {
}
