package nuri.foundation.security.oidc;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.JWSVerifier;
import com.nimbusds.jose.crypto.ECDSAVerifier;
import com.nimbusds.jose.crypto.RSASSAVerifier;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.ECKey;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.KeyUse;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.text.ParseException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.Set;

/**
 * 인증 서버가 준 ID 토큰을 확인한다. 이 서버가 자기 토큰에 서명하는 키와 섞이지 않게 {@code JwtTokenProvider} 와 따로 둔다.
 *
 * <p>공개키 서명만 받는다. 대칭키(HS256)를 받으면 공개된 키를 비밀로 삼아 만든 토큰이 통과할 수 있다.</p>
 */
final class OidcIdTokenVerifier {

    private static final Set<JWSAlgorithm> ALGORITHMS = Set.of(JWSAlgorithm.RS256, JWSAlgorithm.PS256, JWSAlgorithm.ES256);
    private static final Duration SKEW = Duration.ofSeconds(60);
    private static final int MAX_SUBJECT_LENGTH = 255;
    private static final int MAX_TOKEN_LENGTH = 16 * 1024;
    private static final int MIN_RSA_BITS = 2048;

    /** 토큰이 가리키는 키를 모른다. 인증 서버가 키를 바꾼 직후일 수 있어 키를 다시 읽고 한 번 더 본다. */
    static final class UnknownKeyException extends OidcException {
        private static final long serialVersionUID = 1L;

        private UnknownKeyException() {
            super(Kind.REJECTED, "id_token: unknown key", null);
        }
    }

    private final String issuer;
    private final String clientId;
    private final Clock clock;

    OidcIdTokenVerifier(String issuer, String clientId, Clock clock) {
        this.issuer = issuer;
        this.clientId = clientId;
        this.clock = clock;
    }

    /** 확인한 사람의 식별자({@code sub}). */
    String verify(String idToken, String nonce, JWKSet keys) {
        if (idToken.length() > MAX_TOKEN_LENGTH) throw rejected("too long");
        try {
            // 서명하지 않았거나(alg none) 암호화한 토큰은 여기서 읽히지 않는다.
            SignedJWT token = SignedJWT.parse(idToken);
            JWSHeader header = token.getHeader();
            if (!ALGORITHMS.contains(header.getAlgorithm()) || header.getCriticalParams() != null) throw rejected("algorithm");
            if (!token.verify(verifierFor(header, keys))) throw rejected("signature");
            return subjectOf(token.getJWTClaimsSet(), nonce);
        } catch (ParseException | JOSEException malformed) {
            throw rejected("malformed");
        }
    }

    private static JWSVerifier verifierFor(JWSHeader header, JWKSet keys) throws JOSEException {
        List<JWK> usable = keys.getKeys().stream().filter(key -> usable(key, header.getAlgorithm()))
                .filter(key -> header.getKeyID() == null || header.getKeyID().equals(key.getKeyID())).toList();
        // 번호 없이 서명했으면 쓸 수 있는 키가 하나일 때만 받는다. 여럿이면 어느 키인지 알 수 없다.
        if (usable.size() != 1) throw new UnknownKeyException();
        return usable.getFirst() instanceof RSAKey rsa ? new RSASSAVerifier(rsa.toRSAPublicKey())
                : new ECDSAVerifier(usable.getFirst().toECKey().toECPublicKey());
    }

    private static boolean usable(JWK key, JWSAlgorithm algorithm) {
        if (key.getKeyUse() != null && !KeyUse.SIGNATURE.equals(key.getKeyUse())) return false;
        if (key.getAlgorithm() != null && !algorithm.getName().equals(key.getAlgorithm().getName())) return false;
        if (JWSAlgorithm.ES256.equals(algorithm)) return key instanceof ECKey ec && Curve.P_256.equals(ec.getCurve());
        return key instanceof RSAKey rsa && rsa.size() >= MIN_RSA_BITS;
    }

    private String subjectOf(JWTClaimsSet claims, String nonce) throws ParseException {
        if (!issuer.equals(claims.getIssuer())) throw rejected("issuer");
        String authorizedParty = claims.getStringClaim("azp");
        if (!claims.getAudience().contains(clientId) || (claims.getAudience().size() > 1 && authorizedParty == null)
                || (authorizedParty != null && !authorizedParty.equals(clientId))) throw rejected("audience");
        Instant now = clock.instant();
        if (claims.getExpirationTime() == null || !now.minus(SKEW).isBefore(claims.getExpirationTime().toInstant())) throw rejected("expired");
        if (claims.getIssueTime() == null || later(claims.getIssueTime(), now) || later(claims.getNotBeforeTime(), now)) throw rejected("not yet valid");
        if (!OidcTickets.same(nonce, claims.getStringClaim("nonce"))) throw rejected("nonce");
        String subject = claims.getSubject();
        if (subject == null || subject.isBlank() || subject.length() > MAX_SUBJECT_LENGTH) throw rejected("subject");
        return subject;
    }

    private static boolean later(Date time, Instant now) {
        return time != null && time.toInstant().isAfter(now.plus(SKEW));
    }

    private static OidcException rejected(String problem) {
        return OidcException.rejected("id_token: " + problem);
    }
}
