package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import nuri.foundation.core.validation.Ymd;

@Schema(description = "업무 요청 수정 요청. 창구는 바꾸지 못한다")
public record WorkRequestUpdateRequest(
        @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
        @Schema(description = "요청제목") @NotBlank(message = "제목을 입력해 주세요.")
        @Size(max = 256, message = "제목은 256자까지 입력할 수 있습니다.") String dmndTtl,
        @Schema(description = "요청내용") @NotBlank(message = "내용을 입력해 주세요.")
        @Size(max = 4000, message = "내용은 4,000자까지 입력할 수 있습니다.") String dmndCn,
        @Schema(description = "희망일자(yyyyMMdd)") @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "희망일을 확인해 주세요.") String hopeYmd,
        @Schema(description = "첨부파일일련번호. 바꿀 때는 새 묶음을 보낸다") Long atchFileSn) {
}
