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
        List<HelpManualSectionDto> sections,

        @Schema(description = "본문이 부르는 화면 사진의 크기. 본문에는 ![사진 설명](shot:이름) 으로 들어 있다", requiredMode = Schema.RequiredMode.REQUIRED)
        List<HelpManualShotDto> shots) {

    public HelpManualDocumentDto {
        routes = List.copyOf(routes);
        sections = List.copyOf(sections);
        shots = List.copyOf(shots);
    }
}
