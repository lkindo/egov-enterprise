package nuri.foundation.security.oidc;

import com.nimbusds.jose.util.JSONObjectUtils;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.stream.Collectors;

/**
 * 인증 서버와의 통신. 느리거나 이상한 인증 서버가 이 서버의 스레드와 메모리를 붙잡지 못하게 시간·크기·동시에 처리하는 수를 묶는다. 다른 주소로 옮겨
 * 가라는 응답은 따르지 않는다 — 설정한 발급자가 아닌 곳에 클라이언트 비밀을 보내게 된다.
 */
class OidcHttp {

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(2);
    private static final long MAX_BODY_BYTES = 256 * 1024L;
    private static final int MAX_CONCURRENT = 8;

    private final Semaphore permits = new Semaphore(MAX_CONCURRENT);
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).followRedirects(HttpClient.Redirect.NEVER).build();
    /** 응답의 머리부터 본문 끝까지. */
    private final Duration deadline;

    OidcHttp() {
        this(Duration.ofSeconds(5));
    }

    OidcHttp(Duration deadline) {
        this.deadline = deadline;
    }

    Map<String, Object> get(URI uri) {
        return send(HttpRequest.newBuilder(uri).header("Accept", "application/json").GET().build(), "metadata");
    }

    Map<String, Object> post(URI uri, Map<String, String> form, String authorization) {
        String body = form.entrySet().stream().map(entry -> encode(entry.getKey()) + "=" + encode(entry.getValue())).collect(Collectors.joining("&"));
        HttpRequest.Builder request = HttpRequest.newBuilder(uri).header("Accept", "application/json")
                .header("Content-Type", "application/x-www-form-urlencoded").POST(HttpRequest.BodyPublishers.ofString(body));
        if (authorization != null) request.header("Authorization", authorization);
        return send(request.build(), "token");
    }

    static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    private Map<String, Object> send(HttpRequest request, String use) {
        if (!permits.tryAcquire()) throw OidcException.unavailable(use + ": too many concurrent requests", null);
        try {
            var pending = client.sendAsync(request, BodyHandlers.limiting(BodyHandlers.ofString(StandardCharsets.UTF_8), MAX_BODY_BYTES));
            HttpResponse<String> response;
            try {
                response = pending.get(deadline.toMillis(), TimeUnit.MILLISECONDS);
            } catch (TimeoutException slow) {
                pending.cancel(true);
                throw OidcException.unavailable(use + ": timed out", null);
            } catch (InterruptedException interrupted) {
                pending.cancel(true);
                Thread.currentThread().interrupt();
                throw OidcException.unavailable(use + ": interrupted", null);
            } catch (ExecutionException failed) {
                throw OidcException.unavailable(use + ": " + failed.getCause().getClass().getSimpleName(), null);
            }
            // 코드가 틀렸거나 이미 쓴 것이면 400 이다. 인증 서버의 장애와 나눠 말한다. 본문은 기록하지 않는다.
            if (response.statusCode() == 400 && "token".equals(use)) throw OidcException.rejected("token: code refused");
            if (response.statusCode() != 200) throw OidcException.unavailable(use + ": status " + response.statusCode(), null);
            return JSONObjectUtils.parse(response.body());
        } catch (ParseException malformed) {
            throw OidcException.unavailable(use + ": not a JSON object", null);
        } finally {
            permits.release();
        }
    }
}
