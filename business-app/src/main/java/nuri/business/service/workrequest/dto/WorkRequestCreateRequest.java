package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import nuri.foundation.core.validation.Ymd;

/** 업무 요청. 요청자는 받지 않는다 — 로그인한 사람으로 고정한다. */
@Schema(description = "업무 요청 등록 요청")
public record WorkRequestCreateRequest(
        @Schema(description = "요청할 창구") @NotNull(message = "요청할 창구를 선택해 주세요.") Long dmndCnterSn,
        @Schema(description = "요청제목") @NotBlank(message = "제목을 입력해 주세요.")
        @Size(max = 256, message = "제목은 256자까지 입력할 수 있습니다.") String dmndTtl,
        @Schema(description = "요청내용") @NotBlank(message = "내용을 입력해 주세요.")
        @Size(max = 4000, message = "내용은 4,000자까지 입력할 수 있습니다.") String dmndCn,
        @Schema(description = "희망일자(yyyyMMdd)") @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "희망일을 확인해 주세요.") String hopeYmd,
        @Schema(description = "첨부파일일련번호. 다른 업무가 쓰지 않는 묶음이어야 한다") Long atchFileSn) {
}
