package nuri.api.controller.business.help;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import nuri.business.service.help.chat.HelpChatService;
import nuri.business.service.help.chat.dto.HelpChatRequest;
import nuri.business.service.help.chat.dto.HelpChatResponse;
import nuri.foundation.core.response.ApiResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 매뉴얼 AI 채팅 API. 로그인한 사용자가 사이트 매뉴얼·도움말·공개 FAQ·시스템 정책 근거로 질문한다.
 */
@Tag(name = "Help", description = "도움말(안내문, 온라인 매뉴얼) API")
@RestController
@RequestMapping("/api/v1/help")
@RequiredArgsConstructor
public class HelpChatApiController {

    private final HelpChatService helpChatService;

    @Operation(summary = "매뉴얼 AI 채팅 질의", description = "매뉴얼·도움말·공개 FAQ·시스템 정책 근거로 질문에 답합니다.")
    @PostMapping("/chat")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.help.HelpChatApiController#askHelpChat')")
    public ResponseEntity<ApiResponse<HelpChatResponse>> askHelpChat(
            @Valid @RequestBody HelpChatRequest request) {
        return ResponseEntity.ok(ApiResponse.success(helpChatService.ask(request)));
    }
}
