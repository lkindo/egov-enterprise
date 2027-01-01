package nuri.business.service.help.chat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.LongSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.help.HelpChatLlmPort;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * OpenAI 호환 Chat Completions API({@code /chat/completions}) 어댑터.
 *
 * <p>NVIDIA NIM 무료 티어({@code integrate.api.nvidia.com})는 개발·시제품 전용이라
 * {@code allow-dev-endpoint-in-prod=true}를 명시하지 않으면 {@code prod} 프로필에서 자동 비활성화한다.
 */
@Slf4j
@Component
public class OpenAiCompatibleHelpChatLlmAdapter implements HelpChatLlmPort {

    static final String DEV_ONLY_NVIDIA_HOST = "integrate.api.nvidia.com";
    static final long MAX_RESPONSE_BYTES = 256 * 1024L;
    static final int MAX_CONCURRENT = 8;
    /** 시간 초과 뒤 외부 AI 를 부르지 않는 시간. 답이 없는 동안 질문마다 제한 시간을 다 기다리지 않게 한다. */
    static final Duration REST_AFTER_TIMEOUT = Duration.ofMinutes(5);
    private static final Pattern THINK_BLOCK = Pattern.compile("(?is)<think>.*?</think>");
    private static final Pattern THINK_OPEN = Pattern.compile("(?is)<think>");
    private static final Pattern THINK_CLOSE = Pattern.compile("(?is)</think>");
    /** 문장의 끝. 앞이 숫자면 목록 번호({@code 4.})로 보고 뺀다. */
    private static final Pattern SENTENCE_END = Pattern.compile("(?<=[^\\d\\s])[.!?][*)\"'”’]*(?=\\s|$)");

    private static final GeneratedAnswer NO_ANSWER = new GeneratedAnswer("", false);

    private final ObjectMapper mapper;
    private final HttpClient httpClient;
    private final URI endpoint;
    private final String apiKey;
    private final String model;
    private final Duration timeout;
    private final int maxTokens;
    private final double temperature;
    private final boolean thinkingOff;
    private final long maxResponseBytes;
    private final int maxConcurrent;
    private final Semaphore permits;
    private final String providerLabel;
    private final LongSupplier nanoClock;
    /** 마지막 시간 초과의 시각({@link #nanoClock}). */
    private volatile Long timedOutAt;

    @Autowired
    public OpenAiCompatibleHelpChatLlmAdapter(
            ObjectMapper mapper,
            Environment environment,
            @Value("${nuri.help.chat.llm.base-url:}") String baseUrl,
            @Value("${nuri.help.chat.llm.api-key:}") String apiKey,
            @Value("${nuri.help.chat.llm.model:}") String model,
            @Value("${nuri.help.chat.llm.timeout-ms:20000}") long timeoutMs,
            @Value("${nuri.help.chat.llm.max-tokens:1024}") int maxTokens,
            @Value("${nuri.help.chat.llm.temperature:0.2}") double temperature,
            @Value("${nuri.help.chat.llm.thinking:false}") boolean thinking,
            @Value("${nuri.help.chat.llm.allow-dev-endpoint-in-prod:false}") boolean allowDevEndpointInProd) {
        this(mapper,
                HttpClient.newBuilder()
                        .connectTimeout(Duration.ofMillis(Math.max(1000L, timeoutMs)))
                        .followRedirects(HttpClient.Redirect.NEVER)
                        .build(),
                isProdProfile(environment),
                baseUrl,
                apiKey,
                model,
                timeoutMs,
                maxTokens,
                temperature,
                thinking,
                allowDevEndpointInProd,
                MAX_RESPONSE_BYTES,
                MAX_CONCURRENT,
                System::nanoTime);
    }

    OpenAiCompatibleHelpChatLlmAdapter(
            ObjectMapper mapper,
            HttpClient httpClient,
            boolean prodProfile,
            String baseUrl,
            String apiKey,
            String model,
            long timeoutMs,
            int maxTokens,
            double temperature,
            boolean allowDevEndpointInProd) {
        this(mapper, httpClient, prodProfile, baseUrl, apiKey, model, timeoutMs, maxTokens, temperature,
                false, allowDevEndpointInProd, MAX_RESPONSE_BYTES, MAX_CONCURRENT, System::nanoTime);
    }

    OpenAiCompatibleHelpChatLlmAdapter(
            ObjectMapper mapper,
            HttpClient httpClient,
            boolean prodProfile,
            String baseUrl,
            String apiKey,
            String model,
            long timeoutMs,
            int maxTokens,
            double temperature,
            boolean thinking,
            boolean allowDevEndpointInProd,
            long maxResponseBytes,
            int maxConcurrent,
            LongSupplier nanoClock) {
        this.mapper = mapper;
        this.httpClient = httpClient;
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.model = model == null ? "" : model.trim();
        this.timeout = Duration.ofMillis(Math.max(1000L, timeoutMs));
        this.maxTokens = Math.max(64, maxTokens);
        this.temperature = temperature;
        this.thinkingOff = !thinking && this.model.toLowerCase(Locale.ROOT).contains("qwen");
        this.maxResponseBytes = Math.max(64L, maxResponseBytes);
        this.maxConcurrent = Math.max(1, maxConcurrent);
        this.permits = new Semaphore(this.maxConcurrent);
        this.endpoint = resolveEndpoint(baseUrl, this.apiKey, this.model, prodProfile, allowDevEndpointInProd);
        this.providerLabel = this.endpoint == null
                ? ""
                : this.endpoint.getHost().toLowerCase(Locale.ROOT) + "/" + this.model;
        this.nanoClock = nanoClock;
    }

    @Override
    public boolean isConfigured() {
        return endpoint != null;
    }

    @Override
    public String providerLabel() {
        return providerLabel;
    }

    @Override
    public Optional<GeneratedAnswer> generateAnswer(String systemPrompt, List<ChatTurn> history, String userPrompt) {
        if (!isConfigured() || isResting()) {
            return Optional.empty();
        }
        if (!permits.tryAcquire()) {
            log.warn("[HelpChatLlm] concurrency limit reached; falling back: maxConcurrent={} provider={}",
                    maxConcurrent, providerLabel);
            return Optional.empty();
        }
        try {
            List<Map<String, String>> messages = new ArrayList<>();
            messages.add(Map.of("role", "system", "content", systemPrompt));
            if (history != null) {
                for (ChatTurn turn : history) {
                    if (turn != null && ("user".equals(turn.role()) || "assistant".equals(turn.role()))
                            && turn.content() != null && !turn.content().isBlank()) {
                        messages.add(Map.of("role", turn.role(), "content", turn.content()));
                    }
                }
            }
            messages.add(Map.of("role", "user", "content", userPrompt));

            Map<String, Object> body = new LinkedHashMap<>();
            body.put("model", model);
            body.put("messages", messages);
            body.put("max_tokens", maxTokens);
            body.put("temperature", temperature);
            if (thinkingOff) {
                // 보이지 않는 생각도 max_tokens 를 써서, 켜 두면 답이 첫 단계에서 잘린다.
                // Qwen 이 읽는 값이라 다른 모델에는 보내지 않는다. 모르는 값이 든 요청을 거절하는 곳이 있다.
                body.put("chat_template_kwargs", Map.of("enable_thinking", false));
            }
            byte[] payload = mapper.writeValueAsBytes(body);

            HttpRequest request = HttpRequest.newBuilder(endpoint)
                    .timeout(timeout)
                    .header("Content-Type", "application/json")
                    .header("Authorization", "Bearer " + apiKey)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(payload))
                    .build();
            CompletableFuture<HttpResponse<byte[]>> responseFuture = httpClient.sendAsync(
                    request,
                    HttpResponse.BodyHandlers.limiting(HttpResponse.BodyHandlers.ofByteArray(), maxResponseBytes));
            HttpResponse<byte[]> response;
            try {
                response = responseFuture.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
            } catch (TimeoutException timedOut) {
                responseFuture.cancel(true);
                restAfterTimeout();
                return Optional.empty();
            } catch (InterruptedException interrupted) {
                responseFuture.cancel(true);
                Thread.currentThread().interrupt();
                log.warn("[HelpChatLlm] call interrupted: provider={}", providerLabel);
                return Optional.empty();
            } catch (ExecutionException execution) {
                Throwable cause = execution.getCause() != null ? execution.getCause() : execution;
                if (cause instanceof HttpTimeoutException) {
                    restAfterTimeout();
                    return Optional.empty();
                }
                log.warn("[HelpChatLlm] call failed: type={} provider={}",
                        cause.getClass().getSimpleName(), providerLabel);
                return Optional.empty();
            }
            if (response.statusCode() / 100 != 2) {
                log.warn("[HelpChatLlm] provider returned non-2xx: status={} provider={}",
                        response.statusCode(), providerLabel);
                return Optional.empty();
            }
            GeneratedAnswer answer = extractAnswer(new String(response.body(), StandardCharsets.UTF_8));
            return answer.text().isBlank() ? Optional.empty() : Optional.of(answer);
        } catch (Exception failure) {
            log.warn("[HelpChatLlm] call failed: type={} provider={}",
                    failure.getClass().getSimpleName(), providerLabel);
            return Optional.empty();
        } finally {
            permits.release();
        }
    }

    private boolean isResting() {
        Long since = timedOutAt;
        return since != null && nanoClock.getAsLong() - since < REST_AFTER_TIMEOUT.toNanos();
    }

    private void restAfterTimeout() {
        timedOutAt = nanoClock.getAsLong();
        log.warn("[HelpChatLlm] call timed out after {}ms; not calling for {}s: provider={}",
                timeout.toMillis(), REST_AFTER_TIMEOUT.toSeconds(), providerLabel);
    }

    GeneratedAnswer extractAnswer(String responseJson) {
        if (responseJson == null || responseJson.isBlank()) {
            return NO_ANSWER;
        }
        JsonNode root = mapper.readTree(responseJson);
        JsonNode choice = root.path("choices").path(0);
        JsonNode contentNode = choice.path("message").path("content");
        if (!contentNode.isString()) {
            return NO_ANSWER;
        }
        String text = THINK_BLOCK.matcher(contentNode.asString()).replaceAll("");
        String[] closeParts = THINK_CLOSE.split(text, -1);
        if (closeParts.length > 1) {
            // 여는 태그 없이 닫는 태그만 남은 경우 그 앞은 추론 내용으로 간주해 버린다.
            text = closeParts[closeParts.length - 1];
        }
        if (THINK_OPEN.matcher(text).find()) {
            // 토큰 한도 등으로 <think>가 닫히지 않으면 추론 원문 노출을 막기 위해 폴백한다.
            return NO_ANSWER;
        }
        boolean truncated = "length".equalsIgnoreCase(choice.path("finish_reason").asString(""));
        return new GeneratedAnswer(truncated ? finishedPart(text).trim() : text.trim(), truncated);
    }

    /** 끝난 줄은 마침표가 없어도 남긴다. 목록을 마침표 없이 쓴 답에서 서론만 남지 않게 한다. */
    private static String finishedPart(String text) {
        int end = text.lastIndexOf('\n') + 1;
        Matcher sentence = SENTENCE_END.matcher(text).region(end, text.length());
        while (sentence.find()) {
            end = sentence.end();
        }
        return text.substring(0, end);
    }

    private static URI resolveEndpoint(
            String baseUrl,
            String apiKey,
            String model,
            boolean prodProfile,
            boolean allowDevEndpointInProd) {
        boolean hasBaseUrl = baseUrl != null && !baseUrl.isBlank();
        boolean hasApiKey = !apiKey.isBlank();
        boolean hasModel = !model.isBlank();
        if (!hasBaseUrl && !hasApiKey && !hasModel) {
            return null;
        }
        if (!hasApiKey) {
            log.info("[HelpChatLlm] API key is blank; running in RETRIEVAL_ONLY mode (baseUrl={}, model={})",
                    hasBaseUrl, hasModel);
            return null;
        }
        if (!hasBaseUrl || !hasModel) {
            log.warn("[HelpChatLlm] partial LLM configuration detected (baseUrl={}, apiKey=true, model={}); disabling LLM mode",
                    hasBaseUrl, hasModel);
            return null;
        }
        URI base;
        try {
            String trimmed = baseUrl.trim();
            if (!trimmed.endsWith("/")) {
                trimmed = trimmed + "/";
            }
            base = URI.create(trimmed + "chat/completions");
        } catch (IllegalArgumentException invalid) {
            log.warn("[HelpChatLlm] invalid base-url; disabling LLM mode");
            return null;
        }
        String scheme = base.getScheme() == null ? "" : base.getScheme().toLowerCase(Locale.ROOT);
        String host = base.getHost() == null ? "" : base.getHost().toLowerCase(Locale.ROOT);
        boolean https = "https".equals(scheme);
        boolean loopbackHttp = "http".equals(scheme)
                && ("127.0.0.1".equals(host) || "localhost".equals(host) || "::1".equals(host) || "[::1]".equals(host));
        if (host.isEmpty() || (!https && !loopbackHttp)) {
            log.warn("[HelpChatLlm] endpoint must use https (or loopback http); disabling LLM mode");
            return null;
        }
        if (prodProfile && DEV_ONLY_NVIDIA_HOST.equals(host) && !allowDevEndpointInProd) {
            log.warn("[HelpChatLlm] {} is restricted to dev/prototype; disabling LLM mode in prod",
                    DEV_ONLY_NVIDIA_HOST);
            return null;
        }
        return base;
    }

    private static boolean isProdProfile(Environment environment) {
        return environment != null && Arrays.asList(environment.getActiveProfiles()).contains("prod");
    }
}
