package nuri.api.controller.business.help;

import java.util.List;
import nuri.api.support.ApiHttpIntegrationTest;
import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.help.chat.HelpChatService;
import nuri.business.service.help.chat.dto.HelpChatCitation;
import nuri.business.service.help.chat.dto.HelpChatResponse;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@ApiHttpIntegrationTest
@DisplayName("HelpChatApiController 통합 테스트")
class HelpChatApiControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private HelpChatService helpChatService;

    @Test
    @WithMockCustomUser(role = "USER")
    @DisplayName("인증된 사용자의 유효한 질문은 200과 답변·출처를 반환한다")
    void authenticatedValidRequestReturns200() throws Exception {
        when(helpChatService.ask(any())).thenReturn(new HelpChatResponse(
                "내 정보 화면에서 변경합니다.",
                "LLM",
                "integrate.api.nvidia.com/qwen/qwen4-35b-a3b",
                null,
                List.of(new HelpChatCitation("MANUAL", "비밀번호 변경", "내 정보", "/my-info", "/help/manuals/core-user-login#section-5", "발췌"))));

        mockMvc.perform(post("/api/v1/help/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"비밀번호는 어떻게 변경하나요?\",\"currentRoute\":\"/help\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.mode").value("LLM"))
                .andExpect(jsonPath("$.data.citations[0].route").value("/my-info"))
                .andExpect(jsonPath("$.data.citations[0].documentPath").value("/help/manuals/core-user-login#section-5"));
    }

    @Test
    @WithMockCustomUser(role = "USER")
    @DisplayName("일반 사용자는 사용자 매뉴얼을 읽고, 관리자 매뉴얼과 없는 매뉴얼은 똑같이 404를 받는다")
    void readsUserManualAndHidesAdminManual() throws Exception {
        mockMvc.perform(get("/api/v1/help/manual-documents/help-user-help-center"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").isNotEmpty())
                .andExpect(jsonPath("$.data.sections[0].anchor").value("section-1"));

        for (String hidden : List.of("help-admin-help-manual-manage", "help-nothing")) {
            mockMvc.perform(get("/api/v1/help/manual-documents/" + hidden))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.message").value("매뉴얼을 찾을 수 없습니다."));
        }
    }

    @Test
    @WithMockCustomUser(role = "USER")
    @DisplayName("일반 사용자의 매뉴얼 목록에는 관리자 매뉴얼이 없다")
    void listsOnlyUserManualsForUsers() throws Exception {
        mockMvc.perform(get("/api/v1/help/manual-documents"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[?(@.documentId == 'help-user-help-center')].title").isNotEmpty())
                .andExpect(jsonPath("$.data[?(@.documentId == 'help-admin-help-manual-manage')]").isEmpty())
                .andExpect(jsonPath("$.data[?(@.adminOnly == true)]").isEmpty());
    }

    @Test
    @WithMockCustomUser(role = "USER")
    @DisplayName("사진은 파일로 내려주고, 관리자 매뉴얼의 사진은 일반 사용자에게 404다")
    void servesPicturesWithTheSameGuard() throws Exception {
        mockMvc.perform(get("/api/v1/help/manual-documents/help-user-help-center/shots/help-user-faq"))
                .andExpect(status().isOk())
                .andExpect(content().contentType(MediaType.IMAGE_PNG))
                .andExpect(header().string(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"help-user-faq.png\""));

        mockMvc.perform(get("/api/v1/help/manual-documents/help-admin-help-manual-manage/shots/help-admin-hpcm-list"))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("로그인하지 않으면 매뉴얼 목록도 본문도 사진도 401이다")
    void unauthenticatedManualReturns401() throws Exception {
        mockMvc.perform(get("/api/v1/help/manual-documents")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/help/manual-documents/help-user-help-center")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/help/manual-documents/help-user-help-center/shots/help-user-faq")).andExpect(status().isUnauthorized());
    }

    @Test
    @WithMockCustomUser(role = "USER")
    @DisplayName("공백 또는 500자 초과 질문은 400(C001)을 반환한다")
    void blankOrOversizedQuestionReturns400() throws Exception {
        mockMvc.perform(post("/api/v1/help/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"   \"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("C001"));

        String oversized = "가".repeat(501);
        mockMvc.perform(post("/api/v1/help/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"" + oversized + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("C001"));
    }

    @Test
    @DisplayName("미인증 요청은 401을 반환한다")
    void unauthenticatedRequestReturns401() throws Exception {
        mockMvc.perform(post("/api/v1/help/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"비밀번호 변경 방법\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    @WithMockCustomUser(role = "USER")
    @DisplayName("시간당 한도 초과 시 429를 반환한다")
    void rateLimitedReturns429() throws Exception {
        when(helpChatService.ask(any()))
                .thenThrow(new BusinessException(CommonErrorCode.TOO_MANY_REQUESTS, "한도 초과"));

        mockMvc.perform(post("/api/v1/help/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"비밀번호 변경 방법\"}"))
                .andExpect(status().isTooManyRequests());
    }
}
