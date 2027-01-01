package nuri.business.service.help.chat;

import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import nuri.foundation.core.help.HelpChatLlmPort.ChatTurn;
import nuri.foundation.core.help.HelpChatLlmPort.GeneratedAnswer;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("OpenAiCompatibleHelpChatLlmAdapter 테스트")
class OpenAiCompatibleHelpChatLlmAdapterTest {

    private static final GeneratedAnswer OK = new GeneratedAnswer("ok", false);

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
        assertThat(adapter.extractAnswer(unclosed).text()).isEmpty();

        String orphanClose = "{\"choices\":[{\"message\":{\"content\":\"추론 잔여</think>최종 답변입니다.\"}}]}";
        assertThat(adapter.extractAnswer(orphanClose)).isEqualTo(new GeneratedAnswer("최종 답변입니다.", false));
    }

    @Test
    @DisplayName("길이 제한에 걸린 답은 끝난 줄이나 문장까지만 남기고, 그런 곳이 없으면 빈 응답으로 폴백한다")
    void keepsOnlyFinishedPartOfTruncatedAnswer() {
        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, mock(HttpClient.class), false, "https://api.example.com/v1", "k", "m", 5000, 512, 0.2, false);

        for (String lost : List.of("", "\n4. 시작 시각을 정하고 **예약", " 1~10단계는 전원 승인 또는")) {
            assertThat(adapter.extractAnswer(answerJson("length", "1. **예약**을 누릅니다.\n2. 날짜를 고릅니다(오늘이 기본입니다)." + lost)))
                    .as(lost).isEqualTo(new GeneratedAnswer("1. **예약**을 누릅니다.\n2. 날짜를 고릅니다(오늘이 기본입니다).", true));
        }
        assertThat(adapter.extractAnswer(answerJson("length", "순서는 다음과 같습니다.\n1. 날짜 고르기\n2. **예약** 누르기\n3. 시작 시각을")).text())
                .as("마침표 없이 쓴 목록").isEqualTo("순서는 다음과 같습니다.\n1. 날짜 고르기\n2. **예약** 누르기");
        assertThat(adapter.extractAnswer(answerJson("length", "1. 시작 시각을 정하고")).text()).isEmpty();
        assertThat(adapter.extractAnswer(answerJson("stop", "끝까지 쓴 답 - 마침표 없음")))
                .isEqualTo(new GeneratedAnswer("끝까지 쓴 답 - 마침표 없음", false));
    }

    private String answerJson(String finishReason, String content) {
        return mapper.writeValueAsString(Map.of("choices",
                List.of(Map.of("finish_reason", finishReason, "message", Map.of("content", content)))));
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
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(CompletableFuture.completedFuture(okResponse));

        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false,
                "https://integrate.api.nvidia.com/v1", "test-key", "qwen/qwen4-35b-a3b",
                5000, 1024, 0.2, false);

        assertThat(adapter.generateAnswer("sys", List.of(new ChatTurn("user", "질문")), "prompt"))
                .contains(new GeneratedAnswer("내 정보에서 변경합니다.", false));
        ArgumentCaptor<HttpRequest> requestCaptor = ArgumentCaptor.forClass(HttpRequest.class);
        verify(http).sendAsync(requestCaptor.capture(), any(HttpResponse.BodyHandler.class));
        assertThat(requestCaptor.getValue().timeout()).contains(Duration.ofMillis(5000));
        assertThat(requestCaptor.getValue().headers().firstValue("Authorization")).contains("Bearer test-key");

        when(okResponse.statusCode()).thenReturn(500);
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(CompletableFuture.completedFuture(okResponse));
        assertThat(adapter.generateAnswer("sys", List.of(), "prompt")).isEmpty();

        CompletableFuture<HttpResponse<byte[]>> failedFuture = new CompletableFuture<>();
        failedFuture.completeExceptionally(new java.io.IOException("boom"));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(failedFuture);
        assertThat(adapter.generateAnswer("sys", List.of(), "prompt")).isEmpty();

        CompletableFuture<HttpResponse<byte[]>> nullCauseFuture = mock(CompletableFuture.class);
        when(nullCauseFuture.get(eq(5000L), eq(TimeUnit.MILLISECONDS))).thenThrow(new ExecutionException((Throwable) null));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(nullCauseFuture);
        assertThat(adapter.generateAnswer("sys", List.of(), "prompt")).isEmpty();

        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenThrow(new IllegalStateException("dispatch failed"));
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

        assertThat(adapter.extractAnswer(null).text()).isEmpty();
        assertThat(adapter.extractAnswer("   ").text()).isEmpty();
        assertThat(adapter.extractAnswer("{\"choices\":[{\"message\":{\"content\":123}}]}").text()).isEmpty();
        assertThat(adapter.extractAnswer("{\"choices\":[{\"finish_reason\":\"length\",\"message\":{\"content\":\"   \"}}]}").text()).isEmpty();

        HttpResponse<byte[]> okResponse = mock(HttpResponse.class);
        when(okResponse.statusCode()).thenReturn(200);
        when(okResponse.body()).thenReturn("{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}".getBytes(StandardCharsets.UTF_8));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(CompletableFuture.completedFuture(okResponse));

        List<ChatTurn> history = new java.util.ArrayList<>();
        history.add(null);
        history.add(new ChatTurn("system", "skip"));
        history.add(new ChatTurn("assistant", " "));
        history.add(new ChatTurn("assistant", "keep"));
        assertThat(adapter.generateAnswer("sys", history, "hi")).contains(OK);

        CompletableFuture<HttpResponse<byte[]>> interruptedFuture = mock(CompletableFuture.class);
        when(interruptedFuture.get(eq(5000L), eq(TimeUnit.MILLISECONDS))).thenThrow(new InterruptedException("stop"));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenReturn(interruptedFuture);
        try {
            assertThat(adapter.generateAnswer("sys", List.of(), "hi")).isEmpty();
            assertThat(Thread.currentThread().isInterrupted()).isTrue();
            verify(interruptedFuture).cancel(true);
        } finally {
            Thread.interrupted();
        }

        CompletableFuture<HttpResponse<byte[]>> timedOutFuture = mock(CompletableFuture.class);
        when(timedOutFuture.get(eq(5000L), eq(TimeUnit.MILLISECONDS))).thenThrow(new TimeoutException("body stalled"));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenReturn(timedOutFuture);
        assertThat(adapter.generateAnswer("sys", List.of(), "hi")).isEmpty();
        verify(timedOutFuture).cancel(true);

        org.springframework.mock.env.MockEnvironment prodEnv = new org.springframework.mock.env.MockEnvironment();
        prodEnv.setActiveProfiles("prod");
        OpenAiCompatibleHelpChatLlmAdapter prodBlocked = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, prodEnv, "https://integrate.api.nvidia.com/v1", "k", "m", 5000, 512, 0.2, false, false);
        assertThat(prodBlocked.isConfigured()).isFalse();
        OpenAiCompatibleHelpChatLlmAdapter prodOptIn = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, prodEnv, "https://integrate.api.nvidia.com/v1", "k", "m", 5000, 512, 0.2, false, true);
        assertThat(prodOptIn.isConfigured()).isTrue();

        org.springframework.mock.env.MockEnvironment devEnv = new org.springframework.mock.env.MockEnvironment();
        devEnv.setActiveProfiles("local");
        OpenAiCompatibleHelpChatLlmAdapter devAllowed = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, devEnv, "https://integrate.api.nvidia.com/v1", "k", "m", 5000, 512, 0.2, false, false);
        assertThat(devAllowed.isConfigured()).isTrue();
    }

    @Test
    @DisplayName("헤더와 일부 본문만 보내고 멈춘 loopback 서버에서도 전체 기한(timeout) 안에 Optional.empty()로 폴백한다")
    void enforcesFullBodyReadDeadlineAgainstStalledLoopbackServer() throws Exception {
        java.util.concurrent.CountDownLatch releaseBody = new java.util.concurrent.CountDownLatch(1);
        com.sun.net.httpserver.HttpServer server =
                com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/chat/completions", exchange -> {
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, 0);
            try (java.io.OutputStream out = exchange.getResponseBody()) {
                out.write("{\"choices\":[{\"message\":{\"content\":\"part".getBytes(StandardCharsets.UTF_8));
                out.flush();
                try {
                    releaseBody.await(6, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            } catch (java.io.IOException ignored) {
                // 클라이언트가 timeout으로 연결을 먼저 끊은 경우를 무시한다.
            }
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            org.springframework.mock.env.MockEnvironment env = new org.springframework.mock.env.MockEnvironment();
            OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                    mapper, env, "http://127.0.0.1:" + port + "/v1", "test-key", "local-model", 1000, 256, 0.2, false, false);
            long startMs = System.currentTimeMillis();
            assertThat(adapter.generateAnswer("sys", List.of(), "hi")).isEmpty();
            long elapsedMs = System.currentTimeMillis() - startMs;
            assertThat(elapsedMs).isLessThan(2500L);
        } finally {
            releaseBody.countDown();
            server.stop(0);
        }
    }

    @Test
    @DisplayName("Qwen 모델에는 생각하기를 끄는 값을 보내고, 설정으로 켰거나 다른 모델이면 보내지 않는다")
    void turnsThinkingOffOnlyForQwen() throws Exception {
        java.util.concurrent.atomic.AtomicReference<String> sent = new java.util.concurrent.atomic.AtomicReference<>();
        com.sun.net.httpserver.HttpServer server =
                com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/chat/completions", exchange -> {
            sent.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] payload = "{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, payload.length);
            try (java.io.OutputStream out = exchange.getResponseBody()) {
                out.write(payload);
            }
        });
        server.start();
        try {
            String baseUrl = "http://127.0.0.1:" + server.getAddress().getPort() + "/v1";
            assertThat(sentBody(baseUrl, "qwen/qwen4-35b-a3b", false, sent).path("chat_template_kwargs").path("enable_thinking"))
                    .isEqualTo(mapper.getNodeFactory().booleanNode(false));
            assertThat(sentBody(baseUrl, "qwen/qwen4-35b-a3b", true, sent).has("chat_template_kwargs")).isFalse();
            assertThat(sentBody(baseUrl, "gpt-x", false, sent).has("chat_template_kwargs")).isFalse();
        } finally {
            server.stop(0);
        }
    }

    private JsonNode sentBody(
            String baseUrl, String model, boolean thinking, java.util.concurrent.atomic.AtomicReference<String> sent) {
        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, HttpClient.newHttpClient(), false, baseUrl, "test-key", model,
                5000, 256, 0.2, thinking, false, 4096L, 2, System::nanoTime);
        assertThat(adapter.generateAnswer("sys", List.of(), "hi")).contains(OK);
        return mapper.readTree(sent.get());
    }

    @Test
    @DisplayName("응답 크기 상한을 넘는 본문은 Optional.empty()로 폴백하고 상한 이내는 정상 파싱한다")
    void enforcesMaxResponseBytesAgainstLoopbackServer() throws Exception {
        byte[] okBody = "{\"choices\":[{\"message\":{\"content\":\"정상\"}}]}".getBytes(StandardCharsets.UTF_8);
        byte[] oversizedBody = ("{\"choices\":[{\"message\":{\"content\":\"" + "x".repeat(400) + "\"}}]}")
                .getBytes(StandardCharsets.UTF_8);
        java.util.concurrent.atomic.AtomicReference<byte[]> responsePayload =
                new java.util.concurrent.atomic.AtomicReference<>(okBody);
        com.sun.net.httpserver.HttpServer server =
                com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/chat/completions", exchange -> {
            byte[] payload = responsePayload.get();
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, payload.length);
            try (java.io.OutputStream out = exchange.getResponseBody()) {
                out.write(payload);
            }
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                    mapper, HttpClient.newHttpClient(), false,
                    "http://127.0.0.1:" + port + "/v1", "test-key", "local-model",
                    5000, 256, 0.2, false, false, 256L, 2, System::nanoTime);

            assertThat(adapter.generateAnswer("sys", List.of(), "hi")).contains(new GeneratedAnswer("정상", false));
            responsePayload.set(oversizedBody);
            assertThat(adapter.generateAnswer("sys", List.of(), "hi")).isEmpty();
        } finally {
            server.stop(0);
        }
    }

    @Test
    @DisplayName("동시 호출 상한을 넘으면 sendAsync를 호출하지 않고 즉시 폴백하며 정상·타임아웃 종료 후 허가권을 반납한다")
    @SuppressWarnings("unchecked")
    void enforcesConcurrencyLimitAndReleasesPermits() throws Exception {
        HttpClient http = mock(HttpClient.class);
        java.util.concurrent.CountDownLatch entered = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        HttpResponse<byte[]> okResponse = mock(HttpResponse.class);
        when(okResponse.statusCode()).thenReturn(200);
        when(okResponse.body()).thenReturn("{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}".getBytes(StandardCharsets.UTF_8));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenAnswer(invocation ->
                CompletableFuture.supplyAsync(() -> {
                    entered.countDown();
                    try {
                        release.await(5, TimeUnit.SECONDS);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    }
                    return okResponse;
                }));

        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong();
        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false, "https://api.example.com/v1", "k", "m",
                5000, 512, 0.2, false, false, 4096L, 1, now::get);

        CompletableFuture<java.util.Optional<GeneratedAnswer>> first =
                CompletableFuture.supplyAsync(() -> adapter.generateAnswer("sys", List.of(), "q1"));
        assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();
        assertThat(adapter.generateAnswer("sys", List.of(), "q2")).isEmpty();
        verify(http, org.mockito.Mockito.times(1)).sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class));

        release.countDown();
        assertThat(first.get(5, TimeUnit.SECONDS)).contains(OK);

        CompletableFuture<HttpResponse<byte[]>> timedOutFuture = mock(CompletableFuture.class);
        when(timedOutFuture.get(eq(5000L), eq(TimeUnit.MILLISECONDS))).thenThrow(new TimeoutException("slow"));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenReturn(timedOutFuture);
        assertThat(adapter.generateAnswer("sys", List.of(), "q3")).isEmpty();

        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(CompletableFuture.completedFuture(okResponse));
        assertThat(adapter.generateAnswer("sys", List.of(), "시간 초과 직후")).isEmpty();
        now.addAndGet(OpenAiCompatibleHelpChatLlmAdapter.REST_AFTER_TIMEOUT.toNanos());
        assertThat(adapter.generateAnswer("sys", List.of(), "q4")).contains(OK);
    }

    @Test
    @DisplayName("시간 초과 뒤 5분 동안은 부르지 않고 바로 비우며, 5분이 지나 응답을 받으면 다시 계속 부른다")
    @SuppressWarnings("unchecked")
    void restsAfterTimeoutAndResumes() {
        HttpClient http = mock(HttpClient.class);
        HttpResponse<byte[]> ok = mock(HttpResponse.class);
        when(ok.statusCode()).thenReturn(200);
        when(ok.body()).thenReturn("{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}".getBytes(StandardCharsets.UTF_8));
        when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(CompletableFuture.failedFuture(new java.io.IOException("끊김")))
                .thenReturn(CompletableFuture.failedFuture(new java.net.http.HttpTimeoutException("늦음")))
                .thenReturn(CompletableFuture.completedFuture(ok));
        // System.nanoTime 은 음수에서도 시작한다.
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(-1L);
        OpenAiCompatibleHelpChatLlmAdapter adapter = new OpenAiCompatibleHelpChatLlmAdapter(
                mapper, http, false, "https://api.example.com/v1", "k", "m", 5000, 512, 0.2, false, false, 4096L, 2, now::get);

        assertThat(adapter.generateAnswer("sys", List.of(), "바로 끊긴 호출")).isEmpty();
        assertThat(adapter.generateAnswer("sys", List.of(), "늦은 호출")).isEmpty();
        verify(http, org.mockito.Mockito.times(2)).sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class));

        now.addAndGet(Duration.ofMinutes(5).toNanos() - 1);
        assertThat(adapter.generateAnswer("sys", List.of(), "쉬는 동안")).isEmpty();
        verify(http, org.mockito.Mockito.times(2)).sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class));

        now.addAndGet(1);
        assertThat(adapter.generateAnswer("sys", List.of(), "다시")).contains(OK);
        assertThat(adapter.generateAnswer("sys", List.of(), "이어서")).contains(OK);
        assertThat(adapter.isConfigured()).isTrue();
    }

    @Test
    @DisplayName("전면 미설정은 무로그, API 키 공백은 INFO, API 키 설정 상태에서 일부 누락은 비밀값 없이 WARN 로그를 남긴다")
    void warnsOnlyOnPartialConfigurationWithoutLeakingSecret() {
        HttpClient http = mock(HttpClient.class);
        String secretValue = "super-secret-api-key-999";
        ch.qos.logback.classic.Logger logger =
                (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(OpenAiCompatibleHelpChatLlmAdapter.class);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
                new ch.qos.logback.core.read.ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false, "", "", "", 5000, 512, 0.2, false)
                    .isConfigured()).isFalse();
            assertThat(appender.list).isEmpty();

            assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false,
                    "https://api.example.com/v1", "", "model-z", 5000, 512, 0.2, false)
                    .isConfigured()).isFalse();
            assertThat(appender.list).hasSize(1);
            assertThat(appender.list.getFirst().getLevel()).isEqualTo(ch.qos.logback.classic.Level.INFO);
            assertThat(appender.list.getFirst().getFormattedMessage())
                    .contains("API key is blank")
                    .contains("baseUrl=true, model=true");

            appender.list.clear();
            assertThat(new OpenAiCompatibleHelpChatLlmAdapter(mapper, http, false,
                    "https://api.example.com/v1", secretValue, "", 5000, 512, 0.2, false)
                    .isConfigured()).isFalse();
            assertThat(appender.list).hasSize(1);
            assertThat(appender.list.getFirst().getLevel()).isEqualTo(ch.qos.logback.classic.Level.WARN);
            String message = appender.list.getFirst().getFormattedMessage();
            assertThat(message)
                    .contains("partial LLM configuration")
                    .contains("baseUrl=true, apiKey=true, model=false")
                    .doesNotContain(secretValue);
        } finally {
            logger.detachAppender(appender);
        }
    }
}
