package nuri.api.controller.business.help;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.service.help.chat.HelpChatService;
import nuri.business.service.help.chat.HelpManualService;
import nuri.business.service.help.chat.dto.HelpChatRequest;
import nuri.business.service.help.chat.dto.HelpChatResponse;
import nuri.business.service.help.chat.dto.HelpManualDocumentDto;
import nuri.business.service.help.chat.dto.HelpManualSummaryDto;
import nuri.foundation.core.response.ApiResponse;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 매뉴얼 AI 채팅 API. 로그인한 사용자가 사이트 매뉴얼·도움말·공개 FAQ·시스템 정책 근거로 질문하고, 근거가 된 매뉴얼을 읽는다.
 */
@Tag(name = "Help", description = "도움말(안내문, 온라인 매뉴얼) API")
@RestController
@RequestMapping("/api/v1/help")
@RequiredArgsConstructor
public class HelpChatApiController {

    private final HelpChatService helpChatService;
    private final HelpManualService helpManualService;

    @Operation(summary = "매뉴얼 AI 채팅 질의", description = "매뉴얼·도움말·공개 FAQ·시스템 정책 근거로 질문에 답합니다.")
    @PostMapping("/chat")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.help.HelpChatApiController#askHelpChat')")
    public ResponseEntity<ApiResponse<HelpChatResponse>> askHelpChat(
            @Valid @RequestBody HelpChatRequest request) {
        return ResponseEntity.ok(ApiResponse.success(helpChatService.ask(request)));
    }

    @Operation(summary = "매뉴얼 목록 조회", description = "지금 사용자가 읽을 수 있는 매뉴얼의 목록입니다. 관리자 매뉴얼은 관리 권한이 있을 때만 들어 있습니다.")
    @GetMapping("/manual-documents")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.help.HelpChatApiController#getManualDocuments')")
    public ResponseEntity<ApiResponse<List<HelpManualSummaryDto>>> getManualDocuments() {
        return ResponseEntity.ok(ApiResponse.success(helpManualService.getManualDocuments()));
    }

    @Operation(summary = "매뉴얼 본문 조회", description = "챗봇이 근거로 쓰는 매뉴얼 한 편을 절마다 나누어 돌려줍니다. 관리자 매뉴얼은 관리 권한이 없으면 404입니다.")
    @GetMapping("/manual-documents/{documentId}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.help.HelpChatApiController#getManualDocument')")
    public ResponseEntity<ApiResponse<HelpManualDocumentDto>> getManualDocument(@PathVariable String documentId) {
        return ResponseEntity.ok(ApiResponse.success(helpManualService.getManualDocument(documentId)));
    }

    @Operation(summary = "매뉴얼 사진 조회", description = "매뉴얼 본문이 부르는 화면 사진 한 장입니다. 본문과 같은 권한으로 읽습니다.")
    @GetMapping(value = "/manual-documents/{documentId}/shots/{shotId}", produces = MediaType.IMAGE_PNG_VALUE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.help.HelpChatApiController#getManualShot')")
    public ResponseEntity<Resource> getManualShot(@PathVariable String documentId, @PathVariable String shotId) {
        return ResponseEntity.ok()
                .contentType(MediaType.IMAGE_PNG)
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment().filename(shotId + ".png").build().toString())
                .body(helpManualService.getManualShot(documentId, shotId));
    }
}
