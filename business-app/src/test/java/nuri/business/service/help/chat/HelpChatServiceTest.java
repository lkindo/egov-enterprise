package nuri.business.service.help.chat;

import java.util.List;
import java.util.Optional;
import nuri.business.service.help.chat.dto.HelpChatCitation;
import nuri.business.service.help.chat.dto.HelpChatRequest;
import nuri.business.service.help.chat.dto.HelpChatResponse;
import nuri.business.service.help.chat.dto.HelpChatTurnRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.help.HelpChatLlmPort;
import nuri.foundation.core.help.HelpChatLlmPort.GeneratedAnswer;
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
            List.of("/help/policies/[type]", "/my-info"), "/help/manuals/core-user-login#section-5");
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
        when(llmPort.generateAnswer(anyString(), anyList(), anyString())).thenReturn(Optional.of(new GeneratedAnswer("내 정보에서 변경하세요.", false)));

        HelpChatResponse response = service.ask(new HelpChatRequest(
                "비밀번호 변경 문의 user@example.com",
                "/my-info?tab=security",
                List.of(new HelpChatTurnRequest("user", "연락처 010-1234-5678"))));

        assertThat(response.mode()).isEqualTo("LLM");
        assertThat(response.provider()).isEqualTo("integrate.api.nvidia.com/qwen/qwen4-35b-a3b");
        assertThat(response.notice()).isNull();
        assertThat(response.citations()).hasSize(1);
        assertThat(response.citations().get(0).route()).isEqualTo("/my-info");
        assertThat(response.citations().get(0).documentPath()).isEqualTo("/help/manuals/core-user-login#section-5");

        ArgumentCaptor<String> promptCaptor = ArgumentCaptor.forClass(String.class);
        verify(llmPort).generateAnswer(anyString(), anyList(), promptCaptor.capture());
        assertThat(promptCaptor.getValue()).doesNotContain("user@example.com");
    }

    @Test
    @DisplayName("검색 결과가 없으면 LLM을 호출하지 않고 OUT_OF_SCOPE로 응답하며, 대상이 맞는 매뉴얼이 있으면 함께 권한다")
    void returnsOutOfScopeWithoutCallingLlm() {
        authenticate("USR_1", List.of(), List.of("ROLE_USER"));

        HelpChatResponse response = service.ask(new HelpChatRequest("우주선 발사 일정 알려줘", "//evil.com", null));

        assertThat(response.mode()).isEqualTo("OUT_OF_SCOPE");
        assertThat(response.citations()).isEmpty();

        HelpChatResponse nearest = service.ask(new HelpChatRequest("비밀번호 영수증 재발급", null, null));
        assertThat(nearest.mode()).isEqualTo("OUT_OF_SCOPE");
        assertThat(nearest.answer()).startsWith("질문에 바로 답하는 내용은 찾지 못했습니다.");
        assertThat(nearest.citations()).as("관리자 매뉴얼은 권하지 않는다").extracting(HelpChatCitation::title).containsExactly("비밀번호 변경");
        verifyNoInteractions(llmPort);
    }

    @Test
    @DisplayName("길이 제한에 걸린 AI 답은 일부만 안내한다고 알린다")
    void tellsWhenLlmAnswerIsTruncated() {
        authenticate("USR_1", List.of(), List.of("ROLE_USER"));
        when(llmPort.isConfigured()).thenReturn(true);
        when(llmPort.generateAnswer(anyString(), anyList(), anyString()))
                .thenReturn(Optional.of(new GeneratedAnswer("내 정보를 엽니다.", true)));

        HelpChatResponse response = service.ask(new HelpChatRequest("비밀번호 변경", null, null));

        assertThat(response.mode()).isEqualTo("LLM");
        assertThat(response.answer()).isEqualTo("내 정보를 엽니다.");
        assertThat(response.notice()).contains("일부만 안내합니다");
        assertThat(response.citations()).isNotEmpty();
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
    @DisplayName("AI 없이 답할 때는 질문과 맞는 절차만 골라 보이고, 근거 링크도 그 절을 연다")
    void answersFromTheMatchingStepWithoutLlm() {
        authenticate("USR_1", List.of(), List.of("ROLE_USER"));
        HelpKnowledgeEntry overview = new HelpKnowledgeEntry("MANUAL", "m:1", "계정과 비밀번호", "1. 업무 개요 및 적용 범위",
                "비밀번호를 바꾸는 절차를 설명합니다.", "user", List.of("/my-info"), "/help/manuals/account#section-1");
        HelpKnowledgeEntry steps = new HelpKnowledgeEntry("MANUAL", "m:2", "계정과 비밀번호", "5. 단계별 업무 수행",
                "1. **아이디**를 적습니다.\n2. **비밀번호 변경**에서 `새 비밀번호`를 적습니다.", "user", List.of("/my-info"), "/help/manuals/account#section-5");
        HelpChatService manualService = new HelpChatService(
                new HelpKnowledgeRetriever(List.of(() -> List.of(overview, steps))), llmPort, rateLimiter, true);

        when(llmPort.isConfigured()).thenReturn(true);
        when(llmPort.generateAnswer(anyString(), anyList(), anyString())).thenReturn(Optional.of(new GeneratedAnswer("답", false)));
        assertThat(manualService.ask(new HelpChatRequest("비밀번호 바꾸는 법", null, null)).citations())
                .as("검색 점수는 개요가 높다").extracting(HelpChatCitation::documentPath).containsExactly("/help/manuals/account#section-1");

        when(llmPort.isConfigured()).thenReturn(false);
        HelpChatResponse response = manualService.ask(new HelpChatRequest("비밀번호 바꾸는 법", null, null));

        assertThat(response.answer()).isEqualTo("""
                **계정과 비밀번호** 매뉴얼에서 찾은 내용입니다.

                **비밀번호 변경**에서 `새 비밀번호`를 적습니다.

                전체 내용은 아래 근거 문서의 제목을 눌러 볼 수 있습니다.""");
        assertThat(response.citations()).singleElement().satisfies(citation -> {
            assertThat(citation.documentPath()).isEqualTo("/help/manuals/account#section-5");
            assertThat(citation.excerpt()).isEqualTo("아이디를 적습니다. 비밀번호 변경에서 새 비밀번호를 적습니다.");
        });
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
        when(llmPort.generateAnswer(anyString(), anyList(), anyString())).thenReturn(Optional.of(new GeneratedAnswer("안내입니다.", false)));

        piiService.ask(new HelpChatRequest("비밀번호 문의", "/users/user@example.com", null));

        ArgumentCaptor<String> promptCaptor = ArgumentCaptor.forClass(String.class);
        verify(llmPort).generateAnswer(anyString(), anyList(), promptCaptor.capture());
        assertThat(promptCaptor.getValue())
                .doesNotContain("010.1234.5678")
                .doesNotContain("900101-5234567")
                .doesNotContain("user@example.com");
    }

    @Test
    @DisplayName("normalizeCurrentRoute 경계값(쿼리·해시·길이·특수문자·제어문자)을 검증한다")
    void validatesCurrentRouteBoundaries() {
        assertThat(HelpChatService.normalizeCurrentRoute(null)).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("   ")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("relative/path")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("//evil.com")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("/a\\b")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("/a:b")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("/a b")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("/a\tb")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("?only=query")).isNull();
        assertThat(HelpChatService.normalizeCurrentRoute("/help?tab=faq#top")).isEqualTo("/help");
        assertThat(HelpChatService.normalizeCurrentRoute("/help#top")).isEqualTo("/help");

        String exact200 = "/" + "a".repeat(199);
        assertThat(HelpChatService.normalizeCurrentRoute(exact200)).isEqualTo(exact200);
        assertThat(HelpChatService.normalizeCurrentRoute(exact200 + "b")).isNull();
    }

    @Test
    @DisplayName("출처 중복 제거·최대 3건 제한·발췌 윈도잉·전체 컨텍스트 상한·이력 필터링을 수행한다")
    @SuppressWarnings("unchecked")
    void enforcesCitationLimitsExcerptsContextBudgetAndHistoryScrub() {
        String longBody = "앞부분 공통 설명 ".repeat(15) + "핵심검색어 안내 절차입니다. " + "뒷부분 상세 절차 ".repeat(20);
        String noMatchLong = "일치하지 않는 본문 텍스트 ".repeat(25);
        List<HelpKnowledgeEntry> docs = List.of(
                new HelpKnowledgeEntry("MANUAL", "m:1", "공통 제목", "첫째 절", longBody, "user", List.of("/help")),
                new HelpKnowledgeEntry("MANUAL", "m:2", "공통 제목", "중복 절", "핵심검색어 중복 문서", "user", List.of("/help")),
                new HelpKnowledgeEntry("HPCM", "h:1", "도움말 문서", "", noMatchLong, "user", List.of("/help")),
                new HelpKnowledgeEntry("ONLINE_MANUAL", "o:1", "온라인 문서", "설치", "핵심검색어 온라인 " + "가".repeat(1500), "user", List.of("/guide/[id]")),
                new HelpKnowledgeEntry("FAQ", "f:1", "FAQ 문서", "질문", "핵심검색어 FAQ " + "라".repeat(1500), "user", List.of("/faq")),
                new HelpKnowledgeEntry("POLICY", "p:1", "정책 문서", "보안", "핵심검색어 정책 " + "나".repeat(1500), "user", List.of("/policy")),
                new HelpKnowledgeEntry("UNKNOWN", "u:1", "기타 문서", "안내", "핵심검색어 기타 " + "다".repeat(1500), "user", List.of("/etc")));

        HelpChatService bigService = new HelpChatService(
                new HelpKnowledgeRetriever(List.of(() -> docs)), llmPort, new HelpChatRateLimiter(10, new InMemoryUserRateLimitStore()), true);
        authenticate("USR_BIG", List.of(), List.of("ROLE_USER"));
        when(llmPort.isConfigured()).thenReturn(true);
        when(llmPort.providerLabel()).thenReturn("stub");
        when(llmPort.generateAnswer(anyString(), anyList(), anyString())).thenReturn(Optional.of(new GeneratedAnswer("ok", false)));

        List<HelpChatTurnRequest> history = new java.util.ArrayList<>();
        history.add(null);
        history.add(new HelpChatTurnRequest("user", "   "));
        history.add(new HelpChatTurnRequest("system", "ignore me"));
        history.add(new HelpChatTurnRequest("ASSISTANT", "이전 답변 010-9999-8888"));
        history.add(new HelpChatTurnRequest(null, "no role"));

        HelpChatResponse llmResp = bigService.ask(new HelpChatRequest("핵심검색어", "/help", history));
        assertThat(llmResp.citations()).hasSize(3);
        assertThat(llmResp.citations().get(0).excerpt()).startsWith("…").endsWith("…");
        assertThat(llmResp.citations().get(1).title()).isEqualTo("온라인 문서");
        assertThat(llmResp.citations().get(1).route()).as("번호 자리가 있는 경로").isNull();
        assertThat(llmResp.citations().get(2).route()).isEqualTo("/faq");
        assertThat(llmResp.citations().get(1).documentPath()).isNull();

        ArgumentCaptor<List<nuri.foundation.core.help.HelpChatLlmPort.ChatTurn>> historyCaptor = ArgumentCaptor.forClass(List.class);
        ArgumentCaptor<String> promptCaptor = ArgumentCaptor.forClass(String.class);
        verify(llmPort).generateAnswer(anyString(), historyCaptor.capture(), promptCaptor.capture());
        assertThat(historyCaptor.getValue()).singleElement().satisfies(turn -> {
            assertThat(turn.role()).isEqualTo("assistant");
            assertThat(turn.content()).doesNotContain("010-9999-8888");
        });
        assertThat(promptCaptor.getValue())
                .contains("[매뉴얼]")
                .contains("[FAQ]")
                .contains("[온라인 매뉴얼]")
                .contains("[현재 화면 경로] /help")
                .contains("…");

        when(llmPort.isConfigured()).thenReturn(false);
        HelpChatResponse fallbackResp = bigService.ask(new HelpChatRequest("핵심검색어", null, null));
        assertThat(fallbackResp.mode()).isEqualTo("RETRIEVAL_ONLY");
        assertThat(fallbackResp.answer())
                .startsWith("**공통 제목** 매뉴얼에서 찾은 내용입니다.")
                .contains("핵심검색어 안내 절차입니다.")
                .doesNotContain("중복 문서")
                .doesNotContain("FAQ 문서");
        assertThat(fallbackResp.citations()).extracting(HelpChatCitation::title)
                .as("다른 문서는 근거 링크로만 보인다").containsExactly("공통 제목", "온라인 문서", "FAQ 문서");

        // 본문 미일치 장문 발췌(0부터 절단) 및 빈 section·동적 경로([id]) 제외 검증
        HelpChatResponse noMatchResp = bigService.ask(new HelpChatRequest("도움말 문서", null, null));
        assertThat(noMatchResp.citations()).anySatisfy(c -> {
            assertThat(c.sourceType()).isEqualTo("HPCM");
            assertThat(c.excerpt()).doesNotStartWith("…").endsWith("…");
        });
        assertThat(noMatchResp.answer()).startsWith("**도움말 문서** 도움말에서 찾은 내용입니다.");

        HelpChatResponse dynamicRouteResp = bigService.ask(new HelpChatRequest("온라인 문서", null, null));
        assertThat(dynamicRouteResp.citations()).anySatisfy(c -> {
            assertThat(c.sourceType()).isEqualTo("ONLINE_MANUAL");
            assertThat(c.route()).isNull();
        });
    }
}
