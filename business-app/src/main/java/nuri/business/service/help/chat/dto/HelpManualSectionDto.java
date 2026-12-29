package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/**
 * 매뉴얼의 제목 하나와 그 아래 본문.
 */
@Schema(description = "매뉴얼의 절")
public record HelpManualSectionDto(
        @Schema(description = "화면 안의 위치 이름. 챗봇 근거 링크의 # 뒤와 같다", example = "section-5", requiredMode = Schema.RequiredMode.REQUIRED)
        String anchor,

        @Schema(description = "제목 수준(2 또는 3)", example = "2", requiredMode = Schema.RequiredMode.REQUIRED)
        int level,

        @Schema(description = "제목(인라인 Markdown)", requiredMode = Schema.RequiredMode.REQUIRED)
        String heading,

        @Schema(description = "본문(Markdown). 제목만 있는 절은 비어 있다", requiredMode = Schema.RequiredMode.REQUIRED)
        String body) {
}
