package nuri.foundation.security.oidc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jose.util.JSONObjectUtils;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.PlainJWT;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.Base64;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import nuri.foundation.security.oidc.OidcException.Kind;
import nuri.foundation.security.oidc.OidcTicket.Purpose;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("통합로그인 — 인증 서버와의 인가 코드 흐름")
class OidcProviderTest {

    private static final String CLIENT = "nuri-sdlc";
    private static final String SECRET = "client-secret-for-test-only";
    private static RSAKey firstKey;
    private static RSAKey secondKey;

    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-28T03:00:00Z"));
    private final Map<String, Object> metadata = new HashMap<>();
    private final AtomicInteger keyReads = new AtomicInteger();
    private HttpServer server;
    private String issuer;
    private volatile List<com.nimbusds.jose.jwk.JWK> published;
    private volatile String idToken;
    private volatile int tokenStatus;
    private volatile long tokenDelayMillis;
    private volatile Map<String, String> tokenForm;
    private volatile String tokenAuthorization;
    private OidcProvider provider;

    @BeforeAll
    static void keys() throws Exception {
        firstKey = new RSAKeyGenerator(2048).keyID("first").generate();
        secondKey = new RSAKeyGenerator(2048).keyID("second").generate();
    }

    @BeforeEach
    void startIssuer() throws IOException {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());
        issuer = "http://127.0.0.1:" + server.getAddress().getPort();
        published = List.of(firstKey);
        tokenStatus = 200;
        metadata.putAll(Map.of("issuer", issuer, "authorization_endpoint", issuer + "/authorize?tenant=a", "token_endpoint", issuer + "/token", "jwks_uri", issuer + "/keys"));
        answer("/.well-known/openid-configuration", () -> JSONObjectUtils.toJSONString(metadata));
        answer("/keys", () -> {
            keyReads.incrementAndGet();
            return new JWKSet(published.stream().map(com.nimbusds.jose.jwk.JWK::toPublicJWK).toList()).toString();
        });
        server.createContext("/token", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            tokenForm = Arrays.stream(body.split("&")).map(pair -> pair.split("=", 2))
                    .collect(Collectors.toMap(pair -> pair[0], pair -> URLDecoder.decode(pair[1], StandardCharsets.UTF_8)));
            tokenAuthorization = exchange.getRequestHeaders().getFirst("Authorization");
            pause(tokenDelayMillis);
            byte[] answer = JSONObjectUtils.toJSONString(Map.of("access_token", "unused", "id_token", idToken)).getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(tokenStatus, answer.length);
            exchange.getResponseBody().write(answer);
            exchange.close();
        });
        server.start();
        provider = provider(Duration.ofSeconds(5));
    }

    @AfterEach
    void stopIssuer() {
        server.stop(0);
    }

    private OidcProvider provider(Duration deadline) {
        return new OidcProvider(new OidcSettings(true, issuer, CLIENT, SECRET, URI.create("http://127.0.0.1:3000/login"), true),
                new OidcHttp(deadline), clock);
    }

    private interface Body {
        String get();
    }

    private void answer(String path, Body body) {
        server.createContext(path, exchange -> {
            byte[] answer = body.get().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, answer.length);
            exchange.getResponseBody().write(answer);
            exchange.close();
        });
    }

    private static void pause(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    /** 인증 서버에 다녀온 브라우저. 주소에 실린 값만 안다. */
    private Map<String, String> authorize(OidcTicket ticket) {
        String query = provider.authorizationUri(ticket).getRawQuery();
        return Arrays.stream(query.split("&")).map(pair -> pair.split("=", 2))
                .collect(Collectors.toMap(pair -> pair[0], pair -> URLDecoder.decode(pair[1], StandardCharsets.UTF_8)));
    }

    private JWTClaimsSet.Builder claims(String nonce) {
        return new JWTClaimsSet.Builder().issuer(issuer).audience(CLIENT).subject("person-1").claim("nonce", nonce)
                .issueTime(Date.from(clock.instant())).expirationTime(Date.from(clock.instant().plusSeconds(300)));
    }

    private static String signed(RSAKey key, JWTClaimsSet claims) {
        try {
            SignedJWT token = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.RS256).keyID(key.getKeyID()).type(JOSEObjectType.JWT).build(), claims);
            token.sign(new RSASSASigner(key));
            return token.serialize();
        } catch (com.nimbusds.jose.JOSEException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** RS256 이 아닌 서명으로 돌아온 로그인. */
    private String loginSignedWith(JWSAlgorithm algorithm, com.nimbusds.jose.jwk.JWK key, com.nimbusds.jose.JWSSigner signer) throws com.nimbusds.jose.JOSEException {
        published = List.of(key);
        provider = provider(Duration.ofSeconds(5));
        OidcTicket ticket = provider.tickets().issue(Purpose.LOGIN, null, null);
        Map<String, String> query = authorize(ticket);
        SignedJWT token = new SignedJWT(new JWSHeader.Builder(algorithm).keyID(key.getKeyID()).build(), claims(query.get("nonce")).build());
        token.sign(signer);
        idToken = token.serialize();
        return provider.subjectOf(ticket, "code-1", query.get("state"));
    }

    private String login(Consumer<JWTClaimsSet.Builder> change) {
        OidcTicket ticket = provider.tickets().issue(Purpose.LOGIN, null, null);
        Map<String, String> query = authorize(ticket);
        JWTClaimsSet.Builder claims = claims(query.get("nonce"));
        change.accept(claims);
        idToken = signed(firstKey, claims.build());
        return provider.subjectOf(ticket, "code-1", query.get("state"));
    }

    private static void rejected(Kind kind, Runnable action) {
        assertThatThrownBy(action::run).isInstanceOfSatisfying(OidcException.class, failed -> assertThat(failed.kind()).isEqualTo(kind));
    }

    @Test
    @DisplayName("주소에는 되돌릴 수 없는 값만 싣고, 코드를 PKCE 검증값과 바꿔 사람을 정한다")
    void exchangesTheCodeForAVerifiedSubject() throws Exception {
        OidcTicket ticket = provider.tickets().issue(Purpose.LOGIN, null, null);
        URI address = provider.authorizationUri(ticket);
        Map<String, String> query = authorize(ticket);
        assertThat(address.toString()).startsWith(issuer + "/authorize?tenant=a&response_type=code&").doesNotContain(ticket.random()).doesNotContain(SECRET);
        assertThat(query).containsEntry("client_id", CLIENT).containsEntry("scope", "openid").containsEntry("code_challenge_method", "S256")
                .containsEntry("redirect_uri", "http://127.0.0.1:3000/login");
        assertThat(query.get("state")).isNotEqualTo(query.get("nonce"));

        idToken = signed(firstKey, claims(query.get("nonce")).build());
        assertThat(provider.subjectOf(ticket, "code-1", query.get("state"))).isEqualTo("person-1");
        assertThat(tokenForm).containsEntry("grant_type", "authorization_code").containsEntry("code", "code-1").doesNotContainKey("client_secret");
        assertThat(tokenAuthorization).isEqualTo("Basic " + Base64.getEncoder().encodeToString((CLIENT + ":" + SECRET).getBytes(StandardCharsets.UTF_8)));
        assertThat(Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256")
                .digest(tokenForm.get("code_verifier").getBytes(StandardCharsets.US_ASCII)))).isEqualTo(query.get("code_challenge"));
    }

    @Test
    @DisplayName("머리글로 비밀을 받지 않는 인증 서버에는 본문으로 보낸다")
    void sendsTheSecretInTheBodyOnlyWhenRequired() {
        metadata.put("token_endpoint_auth_methods_supported", List.of("client_secret_post"));
        assertThat(login(claims -> { })).isEqualTo("person-1");
        assertThat(tokenForm).containsEntry("client_secret", SECRET);
        assertThat(tokenAuthorization).isNull();
    }

    @Test
    @DisplayName("발급자·대상·시간·nonce·sub 가운데 하나라도 다르면 거절한다")
    void rejectsTokensThatAreNotForThisLogin() {
        assertThat(login(claims -> claims.expirationTime(Date.from(clock.instant().minusSeconds(59))))).as("시계 오차 60초까지는 받는다").isEqualTo("person-1");
        for (Consumer<JWTClaimsSet.Builder> change : List.<Consumer<JWTClaimsSet.Builder>>of(
                claims -> claims.issuer(issuer + "/"),
                claims -> claims.audience("another"),
                claims -> claims.audience(List.of(CLIENT, "another")),
                claims -> claims.claim("azp", "another"),
                claims -> claims.expirationTime(Date.from(clock.instant().minusSeconds(60))),
                claims -> claims.expirationTime(null),
                claims -> claims.issueTime(Date.from(clock.instant().plusSeconds(61))),
                claims -> claims.issueTime(null),
                claims -> claims.notBeforeTime(Date.from(clock.instant().plusSeconds(61))),
                claims -> claims.claim("nonce", "another"),
                claims -> claims.claim("nonce", null),
                claims -> claims.subject(null),
                claims -> claims.subject("x".repeat(256)))) {
            rejected(Kind.REJECTED, () -> login(change));
        }
    }

    @Test
    @DisplayName("서명하지 않았거나, 공개키를 비밀로 삼아 서명했거나, 다른 키로 서명한 토큰을 거절한다")
    void rejectsForgedSignatures() throws Exception {
        OidcTicket ticket = provider.tickets().issue(Purpose.LOGIN, null, null);
        Map<String, String> query = authorize(ticket);
        JWTClaimsSet claims = claims(query.get("nonce")).build();
        SignedJWT symmetric = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.HS256).keyID("first").build(), claims);
        symmetric.sign(new MACSigner(firstKey.toRSAPublicKey().getEncoded()));
        RSAKey imposter = new RSAKeyGenerator(2048).keyID("first").generate();
        for (String forged : List.of(new PlainJWT(claims).serialize(), symmetric.serialize(), signed(imposter, claims), "not-a-token", "x".repeat(17 * 1024))) {
            idToken = forged;
            rejected(Kind.REJECTED, () -> provider.subjectOf(ticket, "code-1", query.get("state")));
        }
    }

    @Test
    @DisplayName("state 가 다르거나 표가 고쳐졌거나 지났거나 목적이 다르면 인증 서버에 묻지 않고 거절한다")
    void rejectsTicketsThatDidNotStartHere() {
        OidcTickets tickets = provider.tickets();
        OidcTicket ticket = tickets.issue(Purpose.LINK, "USER_1", 3);
        String sealed = tickets.seal(ticket);
        assertThat(tickets.open(sealed, Purpose.LINK)).isEqualTo(ticket);
        rejected(Kind.REJECTED, () -> tickets.open(sealed, Purpose.LOGIN));
        rejected(Kind.REJECTED, () -> tickets.open(sealed.replace("LINK", "LOGIN"), Purpose.LOGIN));
        rejected(Kind.REJECTED, () -> tickets.open(sealed.substring(0, sealed.length() - 1), Purpose.LINK));
        rejected(Kind.REJECTED, () -> tickets.open(null, Purpose.LINK));
        rejected(Kind.REJECTED, () -> new OidcTickets("another-secret", clock).open(sealed, Purpose.LINK));
        rejected(Kind.REJECTED, () -> provider.subjectOf(ticket, "code-1", authorize(tickets.issue(Purpose.LINK, "USER_1", 3)).get("state")));
        rejected(Kind.REJECTED, () -> provider.subjectOf(ticket, " ", authorize(ticket).get("state")));
        assertThat(tokenForm).as("코드를 보내지 않았다").isNull();
        clock.advance(OidcTickets.LIFETIME);
        rejected(Kind.REJECTED, () -> tickets.open(sealed, Purpose.LINK));
    }

    @Test
    @DisplayName("인증 서버가 서명 키를 바꾸면 바로 다시 읽고, 모르는 키가 계속 와도 1분에 한 번만 읽는다")
    void rereadsRotatedKeysAtMostOnceAMinute() {
        assertThat(login(claims -> { })).isEqualTo("person-1");
        assertThat(keyReads).hasValue(1);
        published = List.of(secondKey);
        OidcTicket ticket = provider.tickets().issue(Purpose.LOGIN, null, null);
        Map<String, String> query = authorize(ticket);
        idToken = signed(secondKey, claims(query.get("nonce")).build());
        assertThat(provider.subjectOf(ticket, "code-2", query.get("state"))).isEqualTo("person-1");
        assertThat(keyReads).hasValue(2);
        for (int attempt = 0; attempt < 3; attempt++) rejected(Kind.REJECTED, () -> login(claims -> { }));
        assertThat(keyReads).as("같은 1분 안에는 다시 읽지 않는다").hasValue(2);
        clock.advance(Duration.ofMinutes(1));
        rejected(Kind.REJECTED, () -> login(claims -> { }));
        assertThat(keyReads).hasValue(3);
    }

    @Test
    @DisplayName("운영 안내에 적은 다른 두 서명도 받는다")
    void acceptsTheOtherDocumentedSignatures() throws Exception {
        assertThat(loginSignedWith(JWSAlgorithm.PS256, secondKey, new RSASSASigner(secondKey))).isEqualTo("person-1");
        var curve = new com.nimbusds.jose.jwk.gen.ECKeyGenerator(com.nimbusds.jose.jwk.Curve.P_256).keyID("curve").generate();
        assertThat(loginSignedWith(JWSAlgorithm.ES256, curve, new com.nimbusds.jose.crypto.ECDSASigner(curve))).isEqualTo("person-1");
    }

    @Test
    @DisplayName("한 번도 읽지 못한 동안 함께 온 요청은 차례로 다시 기다리지 않고 앞의 실패를 함께 쓴다")
    void sharesTheFirstFailure() throws Exception {
        AtomicInteger reads = new AtomicInteger();
        server.removeContext("/.well-known/openid-configuration");
        answer("/.well-known/openid-configuration", () -> {
            reads.incrementAndGet();
            pause(2_000);
            return JSONObjectUtils.toJSONString(metadata);
        });
        OidcProvider slow = provider(Duration.ofMillis(400));
        long started = System.nanoTime();
        try (var callers = Executors.newVirtualThreadPerTaskExecutor()) {
            var waiting = java.util.stream.IntStream.range(0, 6).mapToObj(ignored -> callers.submit(() -> slow.authorizationUri(slow.tickets().issue(Purpose.LOGIN, null, null)))).toList();
            for (var one : waiting) assertThatThrownBy(one::get).hasCauseInstanceOf(OidcException.class);
        }
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofMillis(1_500));
        assertThat(reads).hasValue(1);

        server.removeContext("/.well-known/openid-configuration");
        answer("/.well-known/openid-configuration", () -> JSONObjectUtils.toJSONString(metadata));
        clock.advance(Duration.ofSeconds(5));
        assertThat(slow.authorizationUri(slow.tickets().issue(Purpose.LOGIN, null, null))).hasPath("/authorize");
    }

    @Test
    @DisplayName("만료 후 한 요청이 갱신하는 동안 동시 요청은 이전 값을 기다리지 않고 바로 돌려받는다")
    void servesStaleValueWithoutBlockingConcurrentCallersDuringRefresh() throws Exception {
        OidcProvider longTimeoutProvider = provider(Duration.ofSeconds(30));
        AtomicInteger reads = new AtomicInteger();
        var refreshEntered = new java.util.concurrent.CountDownLatch(1);
        var allowRefreshFinish = new java.util.concurrent.CountDownLatch(1);
        server.removeContext("/.well-known/openid-configuration");
        answer("/.well-known/openid-configuration", () -> {
            if (reads.incrementAndGet() >= 2) {
                refreshEntered.countDown();
                try {
                    allowRefreshFinish.await(30, java.util.concurrent.TimeUnit.SECONDS);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
            }
            return JSONObjectUtils.toJSONString(metadata);
        });

        assertThat(longTimeoutProvider.authorizationUri(longTimeoutProvider.tickets().issue(Purpose.LOGIN, null, null))).hasPath("/authorize");
        assertThat(reads).hasValue(1);

        clock.advance(Duration.ofHours(1));
        try (var callers = Executors.newVirtualThreadPerTaskExecutor()) {
            var refresher = callers.submit(() -> longTimeoutProvider.authorizationUri(longTimeoutProvider.tickets().issue(Purpose.LOGIN, null, null)));
            assertThat(refreshEntered.await(5, java.util.concurrent.TimeUnit.SECONDS)).isTrue();

            var concurrent = java.util.stream.IntStream.range(0, 4)
                    .mapToObj(ignored -> callers.submit(() -> longTimeoutProvider.authorizationUri(longTimeoutProvider.tickets().issue(Purpose.LOGIN, null, null))))
                    .toList();
            for (var one : concurrent) {
                assertThat(one.get(2, java.util.concurrent.TimeUnit.SECONDS)).hasPath("/authorize");
            }
            allowRefreshFinish.countDown();
            assertThat(refresher.get(5, java.util.concurrent.TimeUnit.SECONDS)).hasPath("/authorize");
        } finally {
            allowRefreshFinish.countDown();
        }
        assertThat(reads).hasValue(2);
    }

    @Test
    @DisplayName("인증 서버가 느리거나 멈추면 정한 시간 안에 포기한다")
    void givesUpOnASlowIssuer() {
        provider = provider(Duration.ofMillis(300));
        tokenDelayMillis = 2_000;
        long started = System.nanoTime();
        rejected(Kind.UNAVAILABLE, () -> login(claims -> { }));
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofMillis(1_800));
        tokenDelayMillis = 0;
        // 느린 기계에서 짧은 제한을 넘기면 답의 내용과 상관없이 실패한다. 답을 가르는 확인은 넉넉한 제한으로 한다.
        provider = provider(Duration.ofSeconds(5));
        tokenStatus = 400;
        rejected(Kind.REJECTED, () -> login(claims -> { }));
        tokenStatus = 500;
        rejected(Kind.UNAVAILABLE, () -> login(claims -> { }));
        server.stop(0);
        rejected(Kind.UNAVAILABLE, () -> login(claims -> { }));
    }

    @Test
    @DisplayName("설정과 다른 발급자의 문서나 https 가 아닌 주소가 든 문서는 쓰지 않는다")
    void rejectsUnusableMetadata() {
        for (Map<String, Object> change : List.<Map<String, Object>>of(Map.of("issuer", issuer + "/other"), Map.of("token_endpoint", "http://sso.example/token"),
                Map.of("jwks_uri", "file:///keys"))) {
            Map<String, Object> original = new HashMap<>(metadata);
            metadata.putAll(change);
            OidcProvider fresh = provider(Duration.ofSeconds(5));
            rejected(Kind.UNAVAILABLE, () -> login(fresh));
            metadata.clear();
            metadata.putAll(original);
        }
    }

    private void login(OidcProvider fresh) {
        provider = fresh;
        login(claims -> { });
    }

    @Test
    @DisplayName("켰는데 값이 빠졌거나 https 가 아니면 만들어지지 않고, 비밀은 문구에 나오지 않는다")
    void refusesIncompleteSettings() {
        URI callback = URI.create("https://work.example/login");
        assertThat(OidcSettings.disabled().enabled()).isFalse();
        assertThat(new OidcSettings(true, "https://sso.example", CLIENT, SECRET, callback, false).toString()).doesNotContain(SECRET);
        List<org.assertj.core.api.ThrowableAssert.ThrowingCallable> refused = List.of(
                () -> new OidcSettings(true, "", CLIENT, SECRET, callback, false),
                () -> new OidcSettings(true, "https://sso.example", " ", SECRET, callback, false),
                () -> new OidcSettings(true, "https://sso.example", CLIENT, null, callback, false),
                () -> new OidcSettings(true, "https://sso.example", CLIENT, SECRET, null, false),
                () -> new OidcSettings(true, "http://127.0.0.1:9000", CLIENT, SECRET, callback, false),
                () -> new OidcSettings(true, "http://sso.example", CLIENT, SECRET, callback, true),
                () -> new OidcSettings(true, "https://sso.example/" + "a".repeat(100), CLIENT, SECRET, callback, false),
                () -> new OidcSettings(true, "https://sso.example", CLIENT, SECRET, URI.create("https://work.example/"), false));
        for (var refusal : refused) assertThatThrownBy(refusal).isInstanceOf(IllegalArgumentException.class).hasMessageStartingWith("nuri.security.oidc.").message().doesNotContain(SECRET);
    }

    private static final class MutableClock extends Clock {
        private volatile Instant now;

        private MutableClock(Instant now) {
            this.now = now;
        }

        private void advance(Duration amount) {
            now = now.plus(amount);
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
