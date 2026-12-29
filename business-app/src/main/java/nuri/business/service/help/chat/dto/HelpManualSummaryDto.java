package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/**
 * 매뉴얼 목록의 한 줄.
 */
@Schema(description = "매뉴얼 목록의 한 줄")
public record HelpManualSummaryDto(
        @Schema(description = "매뉴얼 식별자", example = "docbox-user-document-boxes", requiredMode = Schema.RequiredMode.REQUIRED)
        String documentId,

        @Schema(description = "제목", requiredMode = Schema.RequiredMode.REQUIRED)
        String title,

        @Schema(description = "관리자 매뉴얼인지", requiredMode = Schema.RequiredMode.REQUIRED)
        boolean adminOnly) {
}
