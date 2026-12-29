package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/**
 * 매뉴얼에 싣는 화면 사진 한 장의 이름과 크기.
 */
@Schema(description = "매뉴얼의 화면 사진")
public record HelpManualShotDto(
        @Schema(description = "사진 이름", example = "docbox-list", requiredMode = Schema.RequiredMode.REQUIRED)
        String shotId,

        @Schema(description = "폭(픽셀)", example = "1280", requiredMode = Schema.RequiredMode.REQUIRED)
        int width,

        @Schema(description = "높이(픽셀)", example = "800", requiredMode = Schema.RequiredMode.REQUIRED)
        int height) {
}
