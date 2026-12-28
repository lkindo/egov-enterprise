package nuri.business.service.help.chat;

import java.util.List;
import java.util.Optional;
import nuri.business.service.help.chat.dto.HelpChatRequest;
import nuri.business.service.help.chat.dto.HelpChatResponse;
import nuri.business.service.help.chat.dto.HelpChatTurnRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.help.HelpChatLlmPort;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import nuri.foundation.core.ratelimit.InMemoryUserRateLimitStore;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("HelpChatService 테스트")
class HelpChatServiceTest {

    private static final HelpKnowledgeEntry USER_DOC = new HelpKnowledgeEntry(
            "MANUAL", "u:1", "비밀번호 변경", "내 정보",
            "내 정보 화면에서 현재 비밀번호 확인 후 변경합니다.", "user",
            List.of("/help/policies/[type]", "/my-info"));
    private static final HelpKnowledgeEntry ADMIN_DOC = new HelpKnowledgeEntry(
            "MANUAL", "a:1", "비밀번호 잠금 관리", "운영",
            "관리자는 잠금 임계치를 설정합니다.", "admin",
            List.of("/admin/system/login-policy"));

    private HelpKnowledgeRetriever retriever;
    private HelpChatLlmPort llmPort;
    private HelpChatRateLimiter rateLimiter;
    private HelpChatService service;

    @BeforeEach
    void setUp() {
        SecurityContextHolder.clearContext();
        retriever = new HelpKnowledgeRetriever(List.of(() -> List.of(USER_DOC, ADMIN_DOC)));
        llmPort = mock(HelpChatLlmPort.class);
        rateLimiter = new HelpChatRateLimiter(2, new InMemoryUserRateLimitStore());
        service = new HelpChatService(retriever, llmPort, rateLimiter, true);
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static void authenticate(String esntlId, List<String> permissions, List<String> groups) {
        CustomUserDetails user = CustomUserDetails.builder()
                .userId(esntlId)
                .esntlId(esntlId)
                .enabled(true)
                .permissions(permissions)
                .groups(groups)
                .build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(
                        user, null, groups.isEmpty()
                                ? user.getAuthorities()
                                : groups.stream().map(SimpleGrantedAuthority::new).toList()));
    }

    @Test
    @DisplayName("LLM 모드: 민감정보를 가린 질문·이력을 전달하고 동적 경로를 제외한 구체 경로를 출처로 돌려준다")
    void returnsLlmAnswerWithScrubbedInputAndConcreteRoute() {
        authenticate("USR_1", List.of(), List.of("ROLE_USER"));
        when(llmPort.isConfigured()).thenReturn(true);
        when(llmPort.providerLabel()).thenReturn("integrate.api.nvidia.com/qwen/qwen4-35b-a3b");
        when(llmPort.generateAnswer(anyString(), anyList(), anyString())).thenReturn(Optional.of("내 정보에서 변경하세요."));

        HelpChatResponse response = service.ask(new HelpChatRequest(
                "비밀번호 변경 문의 user@example.com",
                "/my-info?tab=security",
                List.of(new HelpChatTurnRequest("user", "연락처 010-1234-5678"))));

        assertThat(response.mode()).isEqualTo("LLM");
        assertThat(response.provider()).isEqualTo("integrate.api.nvidia.com/qwen/qwen4-35b-a3b");
        assertThat(response.notice()).isNull();
        assertThat(response.citations()).hasSize(1);
        assertThat(response.citations().get(0).route()).isEqualTo("/my-info");

        ArgumentCaptor<String> promptCaptor = ArgumentCaptor.forClass(String.class);
        verify(llmPort).generateAnswer(anyString(), anyList(), promptCaptor.capture());
        assertThat(promptCaptor.getValue()).doesNotContain("user@example.com");
    }

    @Test
    @DisplayName("검색 결과가 없으면 LLM을 호출하지 않고 OUT_OF_SCOPE로 응답한다")
    void returnsOutOfScopeWithoutCallingLlm() {
        authenticate("USR_1", List.of(), List.of("ROLE_USER"));

        HelpChatResponse response = service.ask(new HelpChatRequest("우주선 발사 일정 알려줘", "//evil.com", null));

        assertThat(response.mode()).isEqualTo("OUT_OF_SCOPE");
        assertThat(response.citations()).isEmpty();
        verifyNoInteractions(llmPort);
    }

    @Test
    @DisplayName("LLM 미설정·실패 시 RETRIEVAL_ONLY로 폴백한다")
    void fallsBackToRetrievalOnly() {
        authenticate("USR_1", List.of(), List.of("ROLE_USER"));
        when(llmPort.isConfigured()).thenReturn(false);
        HelpChatResponse unconfigured = service.ask(new HelpChatRequest("비밀번호 변경", null, null));
        assertThat(unconfigured.mode()).isEqualTo("RETRIEVAL_ONLY");
        assertThat(unconfigured.notice()).isNotBlank();

        when(llmPort.isConfigured()).thenReturn(true);
        when(llmPort.generateAnswer(anyString(), anyList(), anyString())).thenReturn(Optional.empty());
        HelpChatResponse failed = service.ask(new HelpChatRequest("비밀번호 변경", null, null));
        assertThat(failed.mode()).isEqualTo("RETRIEVAL_ONLY");
        assertThat(failed.notice()).isNotBlank();
    }

    @Test
    @DisplayName("역할 문자열만 있고 명시 권한이 없으면 관리자 매뉴얼을 제외하며, 명시 권한이 있으면 포함한다")
    void allowAdminUsesExplicitPermissionsOnly() {
        when(llmPort.isConfigured()).thenReturn(false);
        authenticate("FAKE_ADMIN", List.of(), List.of("ROLE_ADMIN", "ROLE_SYSTEM"));
        HelpChatResponse roleOnly = service.ask(new HelpChatRequest("비밀번호 잠금 관리", "/admin/system/login-policy", null));
        assertThat(roleOnly.citations()).noneMatch(c -> c.title().equals("비밀번호 잠금 관리"));

        authenticate("REAL_ADMIN", List.of("POLICY_READ"), List.of());
        HelpChatResponse explicit = service.ask(new HelpChatRequest("비밀번호 잠금 관리", "/admin/system/login-policy", null));
        assertThat(explicit.citations()).anyMatch(c -> c.title().equals("비밀번호 잠금 관리"));
    }

    @Test
    @DisplayName("시간당 한도 초과 시 TOO_MANY_REQUESTS(429)를 던지고 비활성화 플래그는 OUT_OF_SCOPE로 안내한다")
    void enforcesRateLimitAndDisabledFlag() {
        authenticate("USR_RL", List.of(), List.of("ROLE_USER"));
        when(llmPort.isConfigured()).thenReturn(false);
        service.ask(new HelpChatRequest("비밀번호 변경", null, null));
        service.ask(new HelpChatRequest("비밀번호 변경", null, null));

        assertThatThrownBy(() -> service.ask(new HelpChatRequest("비밀번호 변경", null, null)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.TOO_MANY_REQUESTS);

        HelpChatService disabled = new HelpChatService(retriever, llmPort, rateLimiter, false);
        HelpChatResponse resp = disabled.ask(new HelpChatRequest("비밀번호 변경", null, null));
        assertThat(resp.mode()).isEqualTo("OUT_OF_SCOPE");
        assertThat(resp.notice()).isEqualTo("기능 비활성화");
    }

    @Test
    @DisplayName("ask()는 LLM 대기 중 DB 커넥션을 쥐거나 DB 한도 저장소 쓰기를 막지 않도록 NOT_SUPPORTED로 오버라이드된다")
    void askRunsWithoutTransaction() throws Exception {
        var classTx = HelpChatService.class.getAnnotation(org.springframework.transaction.annotation.Transactional.class);
        assertThat(classTx).isNotNull();
        assertThat(classTx.readOnly()).isTrue();
        var tx = HelpChatService.class.getMethod("ask", HelpChatRequest.class)
                .getAnnotation(org.springframework.transaction.annotation.Transactional.class);
        assertThat(tx).isNotNull();
        assertThat(tx.propagation()).isEqualTo(org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED);
    }

    @Test
    @DisplayName("LLM 프롬프트로 전달되는 출처 제목·절·현재 경로에도 민감정보 가림을 적용한다")
    void scrubsTitleSectionAndCurrentRouteInPrompt() {
        HelpKnowledgeEntry entryWithPii = new HelpKnowledgeEntry(
                "FAQ", "faq:pii", "문의 010.1234.5678", "외국인 900101-5234567",
                "비밀번호 안내 본문입니다.", "user", List.of("/help"));
        HelpChatService piiService = new HelpChatService(
                new HelpKnowledgeRetriever(List.of(() -> List.of(entryWithPii))), llmPort, rateLimiter, true);
        authenticate("USR_PII", List.of(), List.of("ROLE_USER"));
        when(llmPort.isConfigured()).thenReturn(true);
        when(llmPort.providerLabel()).thenReturn("stub");
        when(llmPort.generateAnswer(anyString(), anyList(), anyString())).thenReturn(Optional.of("안내입니다."));

        piiService.ask(new HelpChatRequest("비밀번호 문의", "/users/user@example.com", null));

        ArgumentCaptor<String> promptCaptor = ArgumentCaptor.forClass(String.class);
        verify(llmPort).generateAnswer(anyString(), anyList(), promptCaptor.capture());
        assertThat(promptCaptor.getValue())
                .doesNotContain("010.1234.5678")
                .doesNotContain("900101-5234567")
                .doesNotContain("user@example.com");
    }
}
