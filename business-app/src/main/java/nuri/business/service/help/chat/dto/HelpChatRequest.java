package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * 매뉴얼 AI 채팅 질문 요청.
 */
@Schema(description = "매뉴얼 AI 채팅 질문 요청")
public record HelpChatRequest(
        @Schema(description = "사용자 질문(최대 500자)", example = "비밀번호는 어떻게 변경하나요?")
        @NotBlank(message = "질문을 입력해 주세요.")
        @Size(max = 500, message = "질문은 500자 이하로 입력해 주세요.")
        String question,

        @Schema(description = "현재 보고 있는 내부 화면 경로(선택)", example = "/help")
        @Size(max = 200, message = "현재 경로는 200자 이하여야 합니다.")
        String currentRoute,

        @Schema(description = "최근 대화 이력(선택, 최대 6턴)")
        @Size(max = 6, message = "대화 이력은 최대 6개까지 보낼 수 있습니다.")
        List<@Valid HelpChatTurnRequest> history) {
}
