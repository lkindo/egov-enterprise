package nuri.foundation.security.oidc;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import nuri.foundation.security.oidc.OidcTicket.Purpose;

/**
 * 표를 만들고 확인한다. 묶는 열쇠는 클라이언트 비밀에서 이 용도로만 뽑아 쓴다 — 비밀을 나눠 가진 서버끼리는 어느 쪽이 시작했든 끝낼 수 있다.
 *
 * <p>{@code state} 와 {@code nonce} 는 주소에 실려 인증 서버까지 가지만, 무작위 값에서 용도별 HMAC 으로 계산한 것이라 그것만으로 표나 PKCE
 * 검증값을 만들 수 없다.</p>
 */
public final class OidcTickets {

    static final Duration LIFETIME = Duration.ofMinutes(10);
    private static final String VERSION = "v1";
    private static final String NONE = "-";
    private static final Base64.Encoder ENCODER = Base64.getUrlEncoder().withoutPadding();

    private final SecureRandom random = new SecureRandom();
    private final byte[] key;
    private final Clock clock;

    public OidcTickets(String clientSecret, Clock clock) {
        this.key = hmac(clientSecret.getBytes(StandardCharsets.UTF_8), "nuri.oidc.ticket.v1");
        this.clock = clock;
    }

    public OidcTicket issue(Purpose purpose, String subject, Integer sessionCycle) {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return new OidcTicket(purpose, ENCODER.encodeToString(bytes), Instant.ofEpochSecond(clock.instant().plus(LIFETIME).getEpochSecond()),
                subject, sessionCycle);
    }

    /** 쿠키에 넣을 글. */
    public String seal(OidcTicket ticket) {
        String payload = String.join(".", VERSION, ticket.purpose().name(), ticket.random(), Long.toString(ticket.expiresAt().getEpochSecond()),
                ticket.subject() == null ? NONE : ENCODER.encodeToString(ticket.subject().getBytes(StandardCharsets.UTF_8)),
                ticket.sessionCycle() == null ? NONE : ticket.sessionCycle().toString());
        return payload + "." + derive("ticket", payload);
    }

    /** 쿠키의 글을 확인해 표로 되돌린다. 고쳐졌거나 지났거나 목적이 다르면 거절한다. */
    public OidcTicket open(String sealed, Purpose purpose) {
        if (sealed == null || sealed.length() > 512) throw OidcException.rejected("ticket missing");
        int split = sealed.lastIndexOf('.');
        String[] parts = split < 0 ? new String[0] : sealed.substring(0, split).split("\\.", -1);
        if (parts.length != 6 || !same(derive("ticket", sealed.substring(0, split)), sealed.substring(split + 1))) {
            throw OidcException.rejected("ticket altered");
        }
        // 여기부터는 이 서버가 만든 값이라 형식이 맞다.
        Instant expiresAt = Instant.ofEpochSecond(Long.parseLong(parts[3]));
        if (!VERSION.equals(parts[0]) || !purpose.name().equals(parts[1])) throw OidcException.rejected("ticket for another purpose");
        if (!clock.instant().isBefore(expiresAt)) throw OidcException.rejected("ticket expired");
        return new OidcTicket(purpose, parts[2], expiresAt,
                NONE.equals(parts[4]) ? null : new String(Base64.getUrlDecoder().decode(parts[4]), StandardCharsets.UTF_8),
                NONE.equals(parts[5]) ? null : Integer.valueOf(parts[5]));
    }

    String state(OidcTicket ticket) {
        return derive("state", ticket.random());
    }

    String nonce(OidcTicket ticket) {
        return derive("nonce", ticket.random());
    }

    String verifier(OidcTicket ticket) {
        return derive("pkce", ticket.random());
    }

    /** PKCE S256. */
    String challenge(OidcTicket ticket) {
        try {
            return ENCODER.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier(ticket).getBytes(StandardCharsets.US_ASCII)));
        } catch (GeneralSecurityException impossible) {
            throw new IllegalStateException("SHA-256 is required by the Java platform", impossible);
        }
    }

    private String derive(String use, String value) {
        return ENCODER.encodeToString(hmac(key, use + "\n" + value));
    }

    static boolean same(String expected, String actual) {
        return actual != null && MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8), actual.getBytes(StandardCharsets.UTF_8));
    }

    private static byte[] hmac(byte[] key, String value) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(value.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException impossible) {
            throw new IllegalStateException("HmacSHA256 is required by the Java platform", impossible);
        }
    }
}
