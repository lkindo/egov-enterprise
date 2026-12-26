package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

@Schema(description = "업무 요청에 말을 남기는 요청")
public record WorkRequestTalkRequest(
        @Schema(description = "쓰기 시작할 때 보던 창구. 그 사이 창구가 바뀌었으면 저장하지 않는다") @NotNull Long dmndCnterSn,
        @Schema(description = "남길 말") @NotBlank(message = "내용을 입력해 주세요.")
        @Size(max = 4000, message = "4,000자까지 입력할 수 있습니다.") String prcsCn) {
}
