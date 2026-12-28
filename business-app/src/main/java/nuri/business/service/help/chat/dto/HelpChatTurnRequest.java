package nuri.business.service.help.chat.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * 매뉴얼 AI 채팅의 이전 대화 한 턴.
 */
@Schema(description = "매뉴얼 AI 채팅 이전 대화 항목")
public record HelpChatTurnRequest(
        @Schema(description = "발화 주체(user 또는 assistant)", example = "user")
        @NotBlank(message = "대화 역할은 필수입니다.")
        @Pattern(regexp = "user|assistant", message = "대화 역할은 user 또는 assistant여야 합니다.")
        String role,

        @Schema(description = "대화 내용(최대 1000자)")
        @NotBlank(message = "대화 내용은 필수입니다.")
        @Size(max = 1000, message = "대화 내용은 1000자 이하여야 합니다.")
        String content) {
}
