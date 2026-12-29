package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/**
 * 매뉴얼 AI 채팅 답변의 근거 출처 항목.
 */
@Schema(description = "답변 근거 출처")
public record HelpChatCitation(
        @Schema(description = "출처 유형(MANUAL, HPCM, ONLINE_MANUAL, FAQ, POLICY)")
        String sourceType,

        @Schema(description = "문서 또는 항목 제목")
        String title,

        @Schema(description = "절 제목")
        String section,

        @Schema(description = "관련 내부 화면 경로(있을 때만)")
        String route,

        @Schema(description = "근거 본문을 읽는 내부 화면 경로. 매뉴얼은 근거로 쓴 절을 연다(있을 때만)")
        String documentPath,

        @Schema(description = "근거 발췌문")
        String excerpt) {
}
