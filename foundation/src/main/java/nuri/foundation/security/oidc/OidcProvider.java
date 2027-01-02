package nuri.foundation.security.oidc;

import com.nimbusds.jose.jwk.JWKSet;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;

/** 설정한 인증 서버 하나와의 OpenID Connect 인가 코드 흐름(ADR-0086). 돌려받은 토큰은 확인하고 버린다. */
@Slf4j
public class OidcProvider {

    private static final Duration FRESH = Duration.ofHours(1);
    /** 다시 읽지 못했거나 처음 보는 키 번호가 왔을 때 다음에 읽기까지. 틀린 키 번호를 계속 보내 인증 서버를 두드리게 하지 못한다. */
    private static final Duration RETRY = Duration.ofMinutes(1);

    /** 한 번도 읽지 못한 동안 앞의 실패를 함께 쓰는 시간. 기다리던 요청이 차례로 다시 통신해 저마다 오래 기다리는 일을 막는다. */
    private static final Duration SHARED_FAILURE = Duration.ofSeconds(5);

    record Metadata(URI authorization, URI token, URI keys, boolean secretInBody) {
    }

    private final OidcSettings settings;
    private final OidcHttp http;
    private final Clock clock;
    private final OidcTickets tickets;
    private final OidcIdTokenVerifier verifier;
    private final Cached<Metadata> metadata;
    private final Cached<JWKSet> keys;

    public OidcProvider(OidcSettings settings, Clock clock) {
        this(settings, new OidcHttp(), clock);
    }

    OidcProvider(OidcSettings settings, OidcHttp http, Clock clock) {
        this.settings = settings;
        this.http = http;
        this.clock = clock;
        this.tickets = new OidcTickets(settings.clientSecret(), clock);
        this.verifier = new OidcIdTokenVerifier(settings.issuer(), settings.clientId(), clock);
        this.metadata = new Cached<>("metadata", this::readMetadata);
        this.keys = new Cached<>("keys", this::readKeys);
    }

    public OidcTickets tickets() {
        return tickets;
    }

    public String issuer() {
        return settings.issuer();
    }

    /** 브라우저를 보낼 인증 서버의 주소. */
    public URI authorizationUri(OidcTicket ticket) {
        Map<String, String> query = new LinkedHashMap<>();
        query.put("response_type", "code");
        query.put("client_id", settings.clientId());
        query.put("redirect_uri", settings.redirectUri().toString());
        query.put("scope", "openid");
        query.put("state", tickets.state(ticket));
        query.put("nonce", tickets.nonce(ticket));
        query.put("code_challenge", tickets.challenge(ticket));
        query.put("code_challenge_method", "S256");
        String text = query.entrySet().stream().map(entry -> entry.getKey() + "=" + OidcHttp.encode(entry.getValue())).collect(Collectors.joining("&"));
        URI base = metadata.current().authorization();
        return URI.create(base + (base.getRawQuery() == null ? "?" : "&") + text);
    }

    /**
     * 돌아온 코드를 토큰으로 바꾸고 그 사람의 식별자({@code sub})를 돌려준다. DB 트랜잭션 밖에서 부른다.
     *
     * @throws OidcException 표·{@code state}·코드·토큰이 맞지 않거나 인증 서버가 답하지 않으면
     */
    public String subjectOf(OidcTicket ticket, String code, String state) {
        if (!OidcTickets.same(tickets.state(ticket), state)) throw OidcException.rejected("state mismatch");
        if (code == null || code.isBlank()) throw OidcException.rejected("code missing");
        Metadata endpoints = metadata.current();
        Map<String, String> form = new LinkedHashMap<>();
        form.put("grant_type", "authorization_code");
        form.put("code", code);
        form.put("redirect_uri", settings.redirectUri().toString());
        form.put("code_verifier", tickets.verifier(ticket));
        String authorization = null;
        if (endpoints.secretInBody()) {
            form.put("client_id", settings.clientId());
            form.put("client_secret", settings.clientSecret());
        } else {
            // RFC 6749 2.3.1: 두 값을 각각 폼 방식으로 옮긴 뒤 잇는다.
            authorization = "Basic " + Base64.getEncoder().encodeToString((OidcHttp.encode(settings.clientId()) + ":"
                    + OidcHttp.encode(settings.clientSecret())).getBytes(StandardCharsets.UTF_8));
        }
        Map<String, Object> answer = http.post(endpoints.token(), form, authorization);
        if (!(answer.get("id_token") instanceof String idToken)) throw OidcException.unavailable("token: no id_token", null);
        String nonce = tickets.nonce(ticket);
        JWKSet usedKeys = keys.current();
        try {
            return verifier.verify(idToken, nonce, usedKeys);
        } catch (OidcIdTokenVerifier.UnknownKeyException rotated) {
            return verifier.verify(idToken, nonce, keys.reread(usedKeys));
        }
    }

    private Metadata readMetadata() {
        String issuer = settings.issuer();
        URI location = URI.create((issuer.endsWith("/") ? issuer.substring(0, issuer.length() - 1) : issuer) + "/.well-known/openid-configuration");
        Map<String, Object> document = http.get(location);
        if (!issuer.equals(document.get("issuer"))) throw OidcException.unavailable("metadata: another issuer", null);
        boolean bodyOnly = document.get("token_endpoint_auth_methods_supported") instanceof List<?> methods
                && !methods.contains("client_secret_basic") && methods.contains("client_secret_post");
        return new Metadata(endpoint(document, "authorization_endpoint"), endpoint(document, "token_endpoint"), endpoint(document, "jwks_uri"), bodyOnly);
    }

    private URI endpoint(Map<String, Object> document, String name) {
        try {
            URI uri = URI.create(String.valueOf(document.get(name)));
            OidcSettings.requireSecure(name, uri, settings.loopbackAllowed());
            return uri;
        } catch (IllegalArgumentException unusable) {
            throw OidcException.unavailable("metadata: unusable " + name, null);
        }
    }

    private JWKSet readKeys() {
        try {
            return JWKSet.parse(http.get(metadata.current().keys()));
        } catch (ParseException malformed) {
            throw OidcException.unavailable("keys: malformed", null);
        }
    }

    /**
     * 정한 시간마다 다시 읽는 값. 다시 읽지 못하면 앞서 읽은 값을 쓰고 잠시 뒤에 다시 읽는다. 읽는 동안에는 한 사람만 읽고, 앞서 읽은 값이 있으면
     * 나머지는 기다리지 않는다.
     */
    private final class Cached<T> {
        private final String name;
        private final Supplier<T> reader;
        private final ReentrantLock lock = new ReentrantLock();
        private volatile T value;
        private volatile Instant nextRead = Instant.MIN;
        private volatile Instant nextForced = Instant.MIN;
        private OidcException lastFailure;
        private Instant failureShared = Instant.MIN;

        private Cached(String name, Supplier<T> reader) {
            this.name = name;
            this.reader = reader;
        }

        private T current() {
            T known = value;
            if (known != null && clock.instant().isBefore(nextRead)) return known;
            if (known != null) {
                if (!lock.tryLock()) return known;
                try {
                    return refreshLocked();
                } finally {
                    lock.unlock();
                }
            }
            lock.lock();
            try {
                return refreshLocked();
            } finally {
                lock.unlock();
            }
        }

        /** 처음 보는 키 번호가 왔다. 이미 다른 요청이 갱신했으면 그 값을 쓰고, 아니면 1분에 한 번까지만 바로 다시 읽는다. */
        private T reread(T seen) {
            lock.lock();
            try {
                if (value != seen) return value;
                Instant now = clock.instant();
                if (now.isBefore(nextForced)) return value;
                nextForced = now.plus(RETRY);
                nextRead = Instant.MIN;
                return refreshLocked();
            } finally {
                lock.unlock();
            }
        }

        private T refreshLocked() {
            Instant now = clock.instant();
            if (value != null && now.isBefore(nextRead)) return value;
            if (value == null && now.isBefore(failureShared)) throw lastFailure;
            try {
                value = reader.get();
                nextRead = now.plus(FRESH);
            } catch (OidcException failed) {
                if (value == null) {
                    lastFailure = failed;
                    failureShared = clock.instant().plus(SHARED_FAILURE);
                    throw failed;
                }
                nextRead = now.plus(RETRY);
                log.warn("[OIDC] {} could not be refreshed: {}", name, failed.getMessage());
            }
            return value;
        }
    }
}
