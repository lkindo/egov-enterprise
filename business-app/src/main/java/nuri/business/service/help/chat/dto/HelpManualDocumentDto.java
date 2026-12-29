package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

/**
 * 사용자·관리자 매뉴얼 한 편.
 */
@Schema(description = "매뉴얼 본문")
public record HelpManualDocumentDto(
        @Schema(description = "매뉴얼 식별자", example = "docbox-user-document-boxes", requiredMode = Schema.RequiredMode.REQUIRED)
        String documentId,

        @Schema(description = "제목", requiredMode = Schema.RequiredMode.REQUIRED)
        String title,

        @Schema(description = "매뉴얼이 설명하는 화면 경로", requiredMode = Schema.RequiredMode.REQUIRED)
        List<String> routes,

        @Schema(description = "본문의 절", requiredMode = Schema.RequiredMode.REQUIRED)
        List<HelpManualSectionDto> sections) {

    public HelpManualDocumentDto {
        routes = List.copyOf(routes);
        sections = List.copyOf(sections);
    }
}
