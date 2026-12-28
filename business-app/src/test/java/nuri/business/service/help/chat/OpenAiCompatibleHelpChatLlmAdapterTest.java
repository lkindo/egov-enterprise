package nuri.business.service.help.chat;

import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import nuri.foundation.core.help.HelpChatLlmPort.ChatTurn;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("OpenAiCompatibleHelpChatLlmAdapter 테스트")
class OpenAiCompatibleHelpChatLlmAdapterTest {

    private final JsonMapper mapper = JsonMapper.builder().configureForJackson2().build();

    @Test
    @DisplayName("prod 프로필에서는 opt-in 없이 NVIDIA 무료 엔드포인트를 비활성화한다")
    void disablesDevNvidiaEndpointInProdUnlessOptIn() {
        HttpClient http = mock(HttpClient.class);
        OpenAiCompatibleHelpChatLlmAdapter blocked = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, true,
                "https://integrate.api.nvidia.com/v1", "test-key", "qwen/qwen4-35b-a3b",
                5000, 1024, 0.2, false);
        assertThat(blocked.isConfigured()).isFalse();
        assertThat(blocked.generateAnswer("sys", List.of(), "hi")).isEmpty();
        verifyNoInteractions(http);

        OpenAiCompatibleHelpChatLlmAdapter allowed = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, true,
                "https://integrate.api.nvidia.com/v1", "test-key", "qwen/qwen4-35b-a3b",
                5000, 1024, 0.2, true);
        assertThat(allowed.isConfigured()).isTrue();
    }

    @Test
    @DisplayName("비루프백 http 엔드포인트는 거부하고 루프백 http와 https는 허용한다")
    void enforcesHttpsOrLoopbackHttp() {
        HttpClient http = mock(HttpClient.class);
        OpenAiCompatibleHelpChatLlmAdapter insecure = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false,
                "http://example.com/v1", "test-key", "model-x", 5000, 512, 0.2, false);
        assertThat(insecure.isConfigured()).isFalse();

        OpenAiCompatibleHelpChatLlmAdapter loopback = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false,
                "http://127.0.0.1:8089/v1", "test-key", "model-x", 5000, 512, 0.2, false);
        assertThat(loopback.isConfigured()).isTrue();

        OpenAiCompatibleHelpChatLlmAdapter ipv6Loopback = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false,
                "http://[::1]:8089/v1", "test-key", "model-x", 5000, 512, 0.2, false);
        assertThat(ipv6Loopback.isConfigured()).isTrue();
    }

    @Test
    @DisplayName("닫히지 않은 <think>는 빈 응답으로 폴백하고 여는 태그 없는 </think> 앞부분은 버린다")
    void handlesTruncatedAndOrphanThinkTags() {
        HttpClient http = mock(HttpClient.class);
        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false,
                "https://integrate.api.nvidia.com/v1", "test-key", "qwen/qwen4-35b-a3b",
                5000, 1024, 0.2, false);

        String unclosed = "{\"choices\":[{\"finish_reason\":\"length\",\"message\":{\"content\":\"<think>잘린 추론\"}}]}";
        assertThat(adapter.extractContent(unclosed)).isEmpty();

        String orphanClose = "{\"choices\":[{\"message\":{\"content\":\"추론 잔여</think>최종 답변입니다.\"}}]}";
        assertThat(adapter.extractContent(orphanClose)).isEqualTo("최종 답변입니다.");
    }

    @Test
    @DisplayName("thinking 태그를 제거하고 정상 응답 본문만 반환하며 비정상 응답/예외는 Optional.empty()로 폴백한다")
    @SuppressWarnings("unchecked")
    void stripsThinkTagsAndFallsBackOnErrors() throws Exception {
        HttpClient http = mock(HttpClient.class);
        HttpResponse<byte[]> okResponse = mock(HttpResponse.class);
        when(okResponse.statusCode()).thenReturn(200);
        when(okResponse.body()).thenReturn(
                "{\"choices\":[{\"message\":{\"reasoning_content\":\"secret\",\"content\":\"<think>추론 중</think>내 정보에서 변경합니다.\"}}]}"
                        .getBytes(StandardCharsets.UTF_8));
        when(http.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenReturn(okResponse);

        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false,
                "https://integrate.api.nvidia.com/v1", "test-key", "qwen/qwen4-35b-a3b",
                5000, 1024, 0.2, false);

        assertThat(adapter.generateAnswer("sys", List.of(new ChatTurn("user", "질문")), "prompt"))
                .contains("내 정보에서 변경합니다.");

        when(okResponse.statusCode()).thenReturn(500);
        assertThat(adapter.generateAnswer("sys", List.of(), "prompt")).isEmpty();

        when(http.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenThrow(new java.io.IOException("boom"));
        assertThat(adapter.generateAnswer("sys", List.of(), "prompt")).isEmpty();
    }

    @Test
    @DisplayName("필수 설정 누락·잘못된 URL·비HTTPS 스킴·빈 호스트를 거부하고 providerLabel을 정확히 노출한다")
    void rejectsInvalidConfigAndExposesProviderLabel() {
        HttpClient http = mock(HttpClient.class);
        assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false, "", "k", "m", 5000, 512, 0.2, false).providerLabel()).isEmpty();
        assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false, "https://api.example.com/v1", " ", "m", 5000, 512, 0.2, false).isConfigured()).isFalse();
        assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false, "https://api.example.com/v1", "k", "", 5000, 512, 0.2, false).isConfigured()).isFalse();
        assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false, "http://[invalid", "k", "m", 5000, 512, 0.2, false).isConfigured()).isFalse();
        assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false, "ftp://example.com/v1", "k", "m", 5000, 512, 0.2, false).isConfigured()).isFalse();
        assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false, "https:///no-host", "k", "m", 5000, 512, 0.2, false).isConfigured()).isFalse();

        OpenAiCompatibleHelpChatLlmAdapter configured = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false, "https://API.Example.com/v1/", "k", "model-z", 5000, 512, 0.2, false);
        assertThat(configured.providerLabel()).isEqualTo("api.example.com/model-z");
    }

    @Test
    @DisplayName("빈 JSON·비문자열 content·length 종료와 무효 이력 필터링·인터럽트 플래그 복원을 검증한다")
    @SuppressWarnings("unchecked")
    void handlesMalformedJsonHistoryAndInterruptedException() throws Exception {
        HttpClient http = mock(HttpClient.class);
        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false, "https://api.example.com/v1", "k", "m", 5000, 512, 0.2, false);

        assertThat(adapter.extractContent(null)).isEmpty();
        assertThat(adapter.extractContent("   ")).isEmpty();
        assertThat(adapter.extractContent("{\"choices\":[{\"message\":{\"content\":123}}]}")).isEmpty();
        assertThat(adapter.extractContent("{\"choices\":[{\"finish_reason\":\"length\",\"message\":{\"content\":\"   \"}}]}")).isEmpty();
        assertThat(adapter.extractContent("{\"choices\":[{\"finish_reason\":\"length\",\"message\":{\"content\":\"부분 답변\"}}]}")).isEqualTo("부분 답변");

        HttpResponse<byte[]> okResponse = mock(HttpResponse.class);
        when(okResponse.statusCode()).thenReturn(200);
        when(okResponse.body()).thenReturn("{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}".getBytes(StandardCharsets.UTF_8));
        when(http.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenReturn(okResponse);

        List<ChatTurn> history = new java.util.ArrayList<>();
        history.add(null);
        history.add(new ChatTurn("system", "skip"));
        history.add(new ChatTurn("assistant", " "));
        history.add(new ChatTurn("assistant", "keep"));
        assertThat(adapter.generateAnswer("sys", history, "hi")).contains("ok");

        when(http.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenThrow(new InterruptedException("stop"));
        try {
            assertThat(adapter.generateAnswer("sys", List.of(), "hi")).isEmpty();
            assertThat(Thread.currentThread().isInterrupted()).isTrue();
        } finally {
            Thread.interrupted();
        }

        org.springframework.mock.env.MockEnvironment prodEnv = new org.springframework.mock.env.MockEnvironment();
        prodEnv.setActiveProfiles("prod");
        OpenAiCompatibleHelpChatLlmAdapter prodBlocked = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, prodEnv, "https://integrate.api.nvidia.com/v1", "k", "m", 5000, 512, 0.2, false);
        assertThat(prodBlocked.isConfigured()).isFalse();

        org.springframework.mock.env.MockEnvironment devEnv = new org.springframework.mock.env.MockEnvironment();
        devEnv.setActiveProfiles("local");
        OpenAiCompatibleHelpChatLlmAdapter devAllowed = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, devEnv, "https://integrate.api.nvidia.com/v1", "k", "m", 5000, 512, 0.2, false);
        assertThat(devAllowed.isConfigured()).isTrue();
    }
}
