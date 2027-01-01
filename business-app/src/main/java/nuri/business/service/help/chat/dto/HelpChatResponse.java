package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

/**
 * 매뉴얼 AI 채팅 응답.
 */
@Schema(description = "매뉴얼 AI 채팅 응답")
public record HelpChatResponse(
        @Schema(description = "답변 본문")
        String answer,

        @Schema(description = "응답 모드(LLM, RETRIEVAL_ONLY, OUT_OF_SCOPE)")
        String mode,

        @Schema(description = "응답에 사용한 LLM 제공자 표시명(LLM 모드일 때)")
        String provider,

        @Schema(description = "폴백·범위 외·잘린 답 안내 문구(선택)")
        String notice,

        @Schema(description = "참조 근거 출처 목록(최대 3건)")
        List<HelpChatCitation> citations) {

    public HelpChatResponse {
        citations = citations == null ? List.of() : List.copyOf(citations);
    }
}
