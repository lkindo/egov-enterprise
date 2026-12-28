package nuri.foundation.security.jwt;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jose.crypto.ECDSAVerifier;
import com.nimbusds.jose.util.Base64URL;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import jakarta.annotation.PostConstruct;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.security.constants.SecurityConstants;
import nuri.foundation.security.mfa.MfaSessionEvidence;
import nuri.foundation.security.service.CustomUserDetails;
import nuri.foundation.security.util.CookieUtil;
import nuri.foundation.security.util.SafeLog;
import org.jspecify.annotations.NonNull;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.server.context.WebServerInitializedEvent;
import org.springframework.context.annotation.Lazy;
import org.springframework.context.event.EventListener;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.security.authentication.AccountStatusUserDetailsChecker;
import org.springframework.security.authentication.CredentialsExpiredException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;
import java.math.BigInteger;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.security.AlgorithmParameters;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.interfaces.ECPrivateKey;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECFieldFp;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.text.ParseException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Arrays;
import java.util.Base64;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

@Slf4j
@Component
public class JwtTokenProvider {
    @Value("${jwt.signing.active-kid:}")
    private String signingActiveKid;

    @Value("${jwt.signing.keys-json:}")
    private String signingKeysJson;

    /**
     * 저장소에 커밋된 개발용 서명키를 루프백이 아닌 주소에 바인딩한 서버에서도 쓰도록 허용한다(기본 false).
     *
     * <p>개발용 키쌍은 공개 저장소에 있으므로, 그 키로 서명하는 서버에 네트워크로 닿는 사람은 누구나 임의 사용자의
     * 토큰을 만들 수 있다. 그래서 그 키는 {@code server.address} 가 루프백일 때만 쓰고, 컨테이너 안에서 모든 주소에
     * 바인딩해야 하는 개발 스택(docker-compose.yml)만 이 값을 명시해 켠다 — 그 스택은 호스트의 루프백에만 포트를 연다.
     */
    @Value("${jwt.signing.allow-dev-key-on-network:false}")
    private boolean allowDevKeyOnNetwork;

    @Value("${server.address:}")
    private String serverAddress;

    /**
     * 외부 서블릿 컨테이너에 WAR 로 배포됐는가 — {@code ApiServerApplication.configure()} 가 표지로 준다.
     * 그때는 내장 서버가 없어 {@code WebServerInitializedEvent} 가 오지 않고, 커넥터 바인딩도 이 앱의 {@code server.address} 가
     * 아니라 컨테이너가 정한다. 그래서 루프백 예외 없이 기동 시점에 판정한다.
     */
    @Value("${nuri.deployment.external-servlet-container:false}")
    private boolean externalServletContainer;

    @Value("${jwt.cookie.secure:false}")
    private boolean cookieSecure;

    /**
     * 액세스 토큰 수명(ms). 운영 기본값은 1시간이다. E2E 전체 실행이 이 수명을 넘기면 저장해 둔 로그인 상태(storageState)가
     * 만료되고 프런트 프록시가 재발급 없이 /login 으로 돌려, 그 뒤의 시험이 대상 화면 대신 로그인 폼을 보고 실패한다(러너가
     * 느릴수록 더 많이). 시험을 개별로 고쳐서는 막을 수 없어 E2E 환경에서만 수명을 늘릴 수 있도록 주입 지점을 둔다.
     *
     * ⚠ **필드 초기화값을 반드시 함께 유지한다.** `@Value` 는 Spring 이 주입할 때만 채워지므로, 컨텍스트 없이
     * `new JwtTokenProvider()` 로 만드는 경로(단위 테스트 등)에서는 0 이 되어 {@code init()} 의 수명 검사에 걸린다.
     * 컴파일은 통과하므로 `compileTestJava` 만으로는 잡히지 않는다.
     */
    @Value("${jwt.access-token-validity-ms:3600000}")
    private long accessTokenValidityInMilliseconds = 3600000L; // 1 hour

    /** 리프레시 토큰 수명(ms). 기본 7일. 위와 같은 이유로 초기화값을 유지한다. */
    @Value("${jwt.refresh-token-validity-ms:604800000}")
    private long refreshTokenValidityInMilliseconds = 604800000L; // 7 days

    private String activeSigningKid;
    private ECPrivateKey activeSigningKey;
    private Map<String, ECPublicKey> ecVerifyKeys = Map.of();
    private Map<String, String> ecPublicKeyFingerprints = Map.of();
    private volatile ECDSASigner activeSigner;
    private volatile Map<String, ECDSAVerifier> ecVerifiers = Map.of();
    /** 저장소에 커밋된 개발용 키쌍으로 서명하는가(키링을 주지 않은 비운영 기동). */
    private boolean usingCommittedDevKey;

    /** 활성 프로파일. 단위 테스트처럼 Environment 빈이 없을 때도 prod 프로파일을 판정한다. */
    @Value("${spring.profiles.active:}")
    private String activeProfiles;

    @Autowired(required = false)
    private Environment environment;

    private static final String DEV_ES256_KID = "dev-es256-1";
    /** ADR-0060: 로컬/개발 전용 ES256(P-256) 키쌍. prod 프로파일에서는 기동을 차단한다. */
    private static final String DEV_ES256_PKCS8_B64 =
            "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgTnpdEj1q4iQ2/WkcXWQKoNX1oKrCfYXvtd4zn0Fz8aShRANCAAQUKQual8uBBSoNZbPMEB1Xugo7se+2W2K+Tg+Uagxr52f7qbK5aPoRzJF0UW+bQKBaEiKqm6MxjuUFTkuakoaz";
    private static final String DEV_ES256_SPKI_SHA256 =
            "3989a5f13aecbbfa7f7d7156774046dcb86d27b4815459e6555c207e421b35d4";
    private static final int MAX_SIGNING_KEYS = 16;
    private static final String KID_PATTERN = "^[A-Za-z0-9._-]{1,64}$";

    @Autowired
    @Lazy
    private UserDetailsService userDetailsService;

    @PostConstruct
    protected void init() {
        // 수명이 0 이하면 토큰이 발급 즉시 만료돼 "로그인은 되는데 곧바로 /login" 이라는
        //   원인을 알 수 없는 증상이 된다. 조용히 통과시키지 않고 기동 시점에 즉시 실패시킨다.
        if (accessTokenValidityInMilliseconds <= 0 || refreshTokenValidityInMilliseconds <= 0) {
            throw new IllegalStateException("JWT token validity must be positive (access="
                    + accessTokenValidityInMilliseconds + "ms, refresh="
                    + refreshTokenValidityInMilliseconds + "ms)");
        }
        configureAsymmetricKeyring();
        log.info("JWT ES256 activeKid={}, verifyKeyFingerprints={} (spki sha256[:8], 값 아님)",
                activeSigningKid, ecPublicKeyFingerprints);
        if (externalServletContainer) {
            rejectCommittedDevKeyInExternalContainer();
        }
    }

    /**
     * WAR 배포에서는 커넥터 주소를 이 앱이 알 수 없으므로, 저장소에 커밋된 개발용 서명키는 명시 허용
     * ({@code jwt.signing.allow-dev-key-on-network=true})일 때만 쓴다 — {@code server.address} 루프백 예외가 없다.
     */
    void rejectCommittedDevKeyInExternalContainer() {
        if (!usingCommittedDevKey) {
            return;
        }
        if (allowDevKeyOnNetwork) {
            log.warn("[SECURITY] 외부 서블릿 컨테이너(WAR)에서 저장소에 커밋된 개발용 JWT 서명키를 씁니다 "
                    + "(jwt.signing.allow-dev-key-on-network=true). 이 서버에 닿는 사람은 누구나 토큰을 만들 수 있습니다.");
            return;
        }
        throw new IllegalStateException(
                "[SECURITY] JWT 서명 키링(JWT_SIGNING_ACTIVE_KID·JWT_SIGNING_KEYS_JSON)이 없어 저장소에 커밋된 개발용 서명키를 쓰려 했지만 "
                + "외부 서블릿 컨테이너(WAR)에 배포됐습니다 — 커넥터 바인딩을 이 앱이 정하지 않으므로 server.address 루프백 예외가 없습니다. "
                + "키링을 주거나, 개발 서버면 jwt.signing.allow-dev-key-on-network=true 를 명시하십시오.");
    }

    /**
     * 기본 웹 서버가 바인딩된 직후 개발용 서명키의 노출을 판정한다. 관리 포트 같은 보조 서버(이름공간이 있는 서버)는 보지 않고,
     * 웹 서버를 띄우지 않는 맥락(단위 시험·MOCK 웹 환경)은 이 이벤트가 없어 판정하지 않는다 — 네트워크로 닿을 서버가 없다.
     * 여기서 던지면 컨텍스트 새로 고침이 실패해 기동이 멈춘다.
     */
    @EventListener
    public void onWebServerInitialized(WebServerInitializedEvent event) {
        if (event.getApplicationContext().getServerNamespace() != null) {
            return;
        }
        rejectCommittedDevKeyOnNetwork();
    }

    /**
     * 저장소에 커밋된 개발용 서명키는 루프백에 바인딩한 서버에서만 쓴다(ADR-0060).
     *
     * <p>Spring 의 기본 바인딩은 모든 주소(0.0.0.0)다. 키링 없이 dev·local·기본 프로파일로 띄운 서버가 네트워크에 열려
     * 있으면, 그 서버에 닿는 사람은 공개 저장소의 개인키로 임의 사용자(고정 관리자 ID 포함)의 토큰을 만들 수 있다.
     * {@code server.address} 를 정하지 않았거나 루프백이 아니면 기동을 멈춘다 — 개발 스택처럼 컨테이너 안에서 모든 주소에
     * 바인딩해야 하는 경우만 {@code jwt.signing.allow-dev-key-on-network=true} 로 명시하고, 그때는 경고를 남긴다.
     */
    void rejectCommittedDevKeyOnNetwork() {
        if (!usingCommittedDevKey) {
            return;
        }
        if (isLoopbackAddress(serverAddress)) {
            return;
        }
        if (allowDevKeyOnNetwork) {
            log.warn("[SECURITY] 저장소에 커밋된 개발용 JWT 서명키를 루프백이 아닌 주소(server.address='{}')에서 씁니다 "
                    + "(jwt.signing.allow-dev-key-on-network=true). 이 서버에 닿는 사람은 누구나 토큰을 만들 수 있습니다.",
                    serverAddress == null ? "" : serverAddress);
            return;
        }
        throw new IllegalStateException(
                "[SECURITY] JWT 서명 키링(JWT_SIGNING_ACTIVE_KID·JWT_SIGNING_KEYS_JSON)이 없어 저장소에 커밋된 개발용 서명키를 쓰려 했지만 "
                + "server.address 가 루프백이 아닙니다(현재 '" + (serverAddress == null ? "" : serverAddress) + "'). "
                + "키링을 주거나, server.address=127.0.0.1 로 루프백에만 바인딩하거나, 개발 스택이면 "
                + "jwt.signing.allow-dev-key-on-network=true 를 명시하십시오.");
    }

    static boolean isLoopbackAddress(String address) {
        if (address == null || address.isBlank()) {
            return false;
        }
        String trimmed = address.trim();
        if ("localhost".equalsIgnoreCase(trimmed)) {
            return true;
        }
        try {
            // 숫자 주소만 판정한다 — 호스트 이름을 DNS 로 풀어 판정하지 않는다(localhost 는 위에서 다뤘다).
            if (!trimmed.matches("[0-9.]+|\\[?[0-9a-fA-F:]+]?")) {
                return false;
            }
            return InetAddress.getByName(trimmed.replace("[", "").replace("]", "")).isLoopbackAddress();
        } catch (UnknownHostException ex) {
            return false;
        }
    }

    private boolean isProdProfile() {
        if (environment != null && environment.acceptsProfiles(Profiles.of("prod"))) {
            return true;
        }
        return activeProfiles != null
                && Arrays.stream(activeProfiles.split(","))
                        .map(String::trim)
                        .anyMatch("prod"::equalsIgnoreCase);
    }

    private void configureAsymmetricKeyring() {
        boolean noKid = signingActiveKid == null || signingActiveKid.isBlank();
        boolean noKeys = signingKeysJson == null || signingKeysJson.isBlank();
        if (noKid != noKeys) {
            throw new IllegalStateException(
                    "JWT signing active-kid and keys-json must both be set or both omitted");
        }
        boolean prod = isProdProfile();
        String resolvedKid;
        Map<String, String> encodedKeys;
        if (noKid) {
            if (prod) {
                throw new IllegalStateException(
                        "[SECURITY] 운영(prod) 프로파일에는 JWT_SIGNING_ACTIVE_KID 와 JWT_SIGNING_KEYS_JSON 을 설정해야 합니다.");
            }
            resolvedKid = DEV_ES256_KID;
            encodedKeys = Map.of(DEV_ES256_KID, DEV_ES256_PKCS8_B64);
            usingCommittedDevKey = true;
        } else {
            usingCommittedDevKey = false;
            resolvedKid = signingActiveKid;
            encodedKeys = parseSigningKeysJson(signingKeysJson);
            if (!resolvedKid.matches(KID_PATTERN) || !encodedKeys.containsKey(resolvedKid)) {
                throw new IllegalStateException("Invalid JWT signing keyring: active-kid missing or malformed");
            }
        }
        ECParameterSpec p256Spec = canonicalP256Spec();
        Map<String, ECPrivateKey> privMap = new LinkedHashMap<>();
        Map<String, ECPublicKey> pubMap = new LinkedHashMap<>();
        Map<String, String> fpMap = new LinkedHashMap<>();
        for (Map.Entry<String, String> entry : encodedKeys.entrySet()) {
            String kid = entry.getKey();
            if (!kid.matches(KID_PATTERN) || entry.getValue() == null || entry.getValue().isBlank()) {
                throw new IllegalStateException("Invalid JWT signing key entry");
            }
            ECPrivateKey ecPriv = decodeP256PrivateKey(entry.getValue(), p256Spec);
            ECPublicKey ecPub = deriveP256PublicKey(ecPriv, p256Spec);
            String spkiHash = sha256Hex(ecPub.getEncoded());
            String fp = spkiHash.substring(0, 8);
            if (DEV_ES256_SPKI_SHA256.equals(spkiHash)) {
                if (prod) {
                    throw new IllegalStateException(
                            "[SECURITY] 운영(prod) 프로파일에 저장소에 커밋된 개발용 JWT 서명키를 사용할 수 없습니다. fingerprint=" + fp);
                }
                // 키링에 개발용 키를 명시해 넣어도 그 개인키는 공개돼 있다 — 기본 키와 같은 바인딩 규칙을 적용한다.
                usingCommittedDevKey = true;
            }
            privMap.put(kid, ecPriv);
            pubMap.put(kid, ecPub);
            fpMap.put(kid, fp);
        }
        this.activeSigningKid = resolvedKid;
        this.activeSigningKey = Objects.requireNonNull(privMap.get(resolvedKid));
        this.ecVerifyKeys = Map.copyOf(pubMap);
        this.ecPublicKeyFingerprints = Map.copyOf(fpMap);
        this.activeSigner = createSigner(this.activeSigningKey);
        Map<String, ECDSAVerifier> verifierMap = new LinkedHashMap<>();
        for (Map.Entry<String, ECPublicKey> entry : pubMap.entrySet()) {
            verifierMap.put(entry.getKey(), createVerifier(entry.getValue()));
        }
        this.ecVerifiers = Map.copyOf(verifierMap);
    }

    private static ECDSASigner createSigner(ECPrivateKey privateKey) {
        try {
            return new ECDSASigner(privateKey);
        } catch (JOSEException ex) {
            throw new IllegalStateException("Unable to initialize ES256 signer", ex);
        }
    }

    private static ECDSAVerifier createVerifier(ECPublicKey publicKey) {
        try {
            return new ECDSAVerifier(publicKey);
        } catch (JOSEException ex) {
            throw new IllegalStateException("Unable to initialize ES256 verifier", ex);
        }
    }

    private static Map<String, String> parseSigningKeysJson(String rawJson) {
        try {
            var node = JsonMapper.builder().build().readTree(rawJson);
            if (!node.isObject() || node.size() < 1 || node.size() > MAX_SIGNING_KEYS) {
                throw new IllegalStateException("Invalid JWT signing keyring JSON");
            }
            Map<String, String> keys = new LinkedHashMap<>();
            for (var entry : node.properties()) {
                if (!entry.getValue().isString()) {
                    throw new IllegalStateException("Invalid JWT signing keyring value");
                }
                keys.put(entry.getKey(), entry.getValue().asString());
            }
            return keys;
        } catch (RuntimeException ex) {
            throw new IllegalStateException("Invalid JWT signing keyring JSON", ex);
        }
    }

    private static ECParameterSpec canonicalP256Spec() {
        try {
            AlgorithmParameters params = AlgorithmParameters.getInstance("EC");
            params.init(new ECGenParameterSpec("secp256r1"));
            return params.getParameterSpec(ECParameterSpec.class);
        } catch (Exception ex) {
            throw new IllegalStateException("P-256 curve parameters unavailable", ex);
        }
    }

    private static ECPrivateKey decodeP256PrivateKey(String pkcs8Base64, ECParameterSpec p256) {
        byte[] der;
        try {
            der = Base64.getDecoder().decode(pkcs8Base64.trim());
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException("Invalid base64 in JWT signing key", ex);
        }
        try {
            PrivateKey priv = KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(der));
            if (!(priv instanceof ECPrivateKey ecPriv)) {
                throw new IllegalStateException("JWT signing key is not EC");
            }
            ECParameterSpec spec = ecPriv.getParams();
            if (!(spec.getCurve().getField() instanceof ECFieldFp fp) || fp.getFieldSize() != 256
                    || !p256.getOrder().equals(spec.getOrder())
                    || !p256.getGenerator().equals(spec.getGenerator())
                    || p256.getCofactor() != spec.getCofactor()) {
                throw new IllegalStateException("JWT signing key must use NIST P-256");
            }
            BigInteger s = ecPriv.getS();
            if (s.signum() <= 0 || s.compareTo(p256.getOrder()) >= 0) {
                throw new IllegalStateException("JWT signing key scalar out of range");
            }
            return ecPriv;
        } catch (IllegalStateException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new IllegalStateException("Invalid PKCS#8 EC private key for JWT signing", ex);
        } finally {
            Arrays.fill(der, (byte) 0);
        }
    }

    private static ECPublicKey deriveP256PublicKey(ECPrivateKey ecPriv, ECParameterSpec p256) {
        try {
            BigInteger prime = ((ECFieldFp) p256.getCurve().getField()).getP();
            BigInteger a = p256.getCurve().getA();
            ECPoint w = ecMultiply(p256.getGenerator(), ecPriv.getS(), prime, a);
            PublicKey pub = KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(w, p256));
            return (ECPublicKey) pub;
        } catch (Exception ex) {
            throw new IllegalStateException("Unable to derive EC public key from private key", ex);
        }
    }

    private static ECPoint ecMultiply(ECPoint g, BigInteger k, BigInteger p, BigInteger a) {
        ECPoint result = ECPoint.POINT_INFINITY;
        ECPoint addend = g;
        for (int i = 0; i < k.bitLength(); i++) {
            if (k.testBit(i)) {
                result = ecAdd(result, addend, p, a);
            }
            addend = ecAdd(addend, addend, p, a);
        }
        return result;
    }

    private static ECPoint ecAdd(ECPoint p1, ECPoint p2, BigInteger p, BigInteger a) {
        if (ECPoint.POINT_INFINITY.equals(p1)) return p2;
        if (ECPoint.POINT_INFINITY.equals(p2)) return p1;
        BigInteger x1 = p1.getAffineX();
        BigInteger y1 = p1.getAffineY();
        BigInteger x2 = p2.getAffineX();
        BigInteger y2 = p2.getAffineY();
        BigInteger lambda;
        if (x1.equals(x2)) {
            if (!y1.equals(y2) || y1.signum() == 0) {
                return ECPoint.POINT_INFINITY;
            }
            lambda = x1.multiply(x1).multiply(BigInteger.valueOf(3)).add(a)
                    .multiply(y1.shiftLeft(1).modInverse(p)).mod(p);
        } else {
            lambda = y2.subtract(y1).multiply(x2.subtract(x1).modInverse(p)).mod(p);
        }
        BigInteger x3 = lambda.multiply(lambda).subtract(x1).subtract(x2).mod(p);
        BigInteger y3 = lambda.multiply(x1.subtract(x3)).subtract(y1).mod(p);
        return new ECPoint(x3, y3);
    }

    private static String sha256Hex(byte[] input) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(input);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 을 사용할 수 없어 키 해시를 계산할 수 없습니다.", e);
        }
    }

    /**
     * 토큰 종류 클레임. 두 토큰은 같은 키로 서명돼 서명 검증만으로는 용도를 가를 수 없으므로, 요청 인증은 {@code typ=access},
     * 재발급은 {@code typ=refresh} 인 토큰만 받는다 — <b>7일짜리 리프레시 토큰을 {@code Authorization: Bearer} 로 쓰지 못하게 한다.</b>
     */
    private static final String CLAIM_TOKEN_TYPE = "typ";
    /** 세션차수 클레임(V2_153). 이 값이 사용자의 현재 차수와 다르면 토큰을 거부한다. 없는 토큰(이전 발급분)은 0 으로 읽는다. */
    private static final String CLAIM_SESSION_CYCLE = "ssn";
    private static final String TYPE_ACCESS = "access";
    private static final String TYPE_REFRESH = "refresh";

    /**
     * 토큰의 {@code typ} 클레임이 기대하는 용도({@code access} 또는 {@code refresh})와 정확히 일치하는지 검사한다.
     * {@code typ} 이 없거나 다른 토큰은 어느 자리에서도 허용하지 않는다.
     */
    private static boolean isType(JWTClaimsSet claims, String expected) {
        Object raw = claims.getClaim(CLAIM_TOKEN_TYPE);
        return raw instanceof String type && expected.equals(type);
    }

    public String createAccessToken(String userId, String role) {
        return createAccessToken(userId, role, null, null);
    }

    public String createAccessToken(String userId, String role, String mfaVersion, Instant verifiedAt) {
        return createAccessToken(userId, role, mfaVersion, verifiedAt, null);
    }

    /** 세션차수를 담아 발급한다(V2_153). {@code sessionCycle} 이 null 이면 클레임을 싣지 않는다(0 으로 읽힌다). */
    public String createAccessToken(String userId, String role, String mfaVersion, Instant verifiedAt,
            Integer sessionCycle) {
        Date now = new Date();
        Date validity = new Date(now.getTime() + accessTokenValidityInMilliseconds);
        JWTClaimsSet.Builder claims = new JWTClaimsSet.Builder()
                .subject(userId)
                .claim(CLAIM_TOKEN_TYPE, TYPE_ACCESS)
                .issueTime(now)
                .expirationTime(validity);
        if (role != null) {
            claims.claim("role", role);
        }
        addOptionalSessionClaims(claims, mfaVersion, verifiedAt, sessionCycle);
        return signEs256(claims.build());
    }

    public String createRefreshToken(@NonNull String userId) {
        return createRefreshToken(userId, new Date(System.currentTimeMillis() + refreshTokenValidityInMilliseconds));
    }

    /**
     * 만료 시각을 명시해 리프레시 토큰을 발급한다.
     *
     * <p>회전 시 <b>절대 만료를 유지</b>하기 위해 존재한다. 회전할 때마다 수명을 새로 7일 주면
     * 탈취된 토큰이 무기한 연장되어(슬라이딩 세션) 회전의 목적이 사라진다.
     * 최초 로그인 시점에 정해진 만료를 그대로 물려준다.
     */
    public String createRefreshToken(@NonNull String userId, Date expiresAt) {
        return createRefreshToken(userId, expiresAt, null, null);
    }

    public String createRefreshToken(@NonNull String userId,
            String mfaVersion, Instant verifiedAt) {
        return createRefreshToken(userId, new Date(System.currentTimeMillis() + refreshTokenValidityInMilliseconds),
                mfaVersion, verifiedAt);
    }

    public String createRefreshToken(@NonNull String userId, Date expiresAt,
            String mfaVersion, Instant verifiedAt) {
        return createRefreshToken(userId, expiresAt, mfaVersion, verifiedAt, null);
    }

    /** 세션차수를 담아 새 수명으로 발급한다(V2_153, 로그인). */
    public String createRefreshToken(@NonNull String userId,
            String mfaVersion, Instant verifiedAt, Integer sessionCycle) {
        return createRefreshToken(userId, new Date(System.currentTimeMillis() + refreshTokenValidityInMilliseconds),
                mfaVersion, verifiedAt, sessionCycle);
    }

    /** 세션차수를 담아 발급한다(V2_153). 재발급은 저장된 refresh token 의 절대 만료를 물려준다. */
    public String createRefreshToken(@NonNull String userId, Date expiresAt,
            String mfaVersion, Instant verifiedAt, Integer sessionCycle) {
        JWTClaimsSet.Builder claims = new JWTClaimsSet.Builder()
                .subject(userId)
                .claim(CLAIM_TOKEN_TYPE, TYPE_REFRESH)
                .issueTime(new Date())
                .expirationTime(expiresAt);
        addOptionalSessionClaims(claims, mfaVersion, verifiedAt, sessionCycle);
        return signEs256(claims.build());
    }

    private static void addOptionalSessionClaims(JWTClaimsSet.Builder claims,
            String mfaVersion, Instant verifiedAt, Integer sessionCycle) {
        if (mfaVersion != null) {
            claims.claim("mfa_v", mfaVersion);
        }
        if (verifiedAt != null) {
            claims.claim("mfa_at", verifiedAt.getEpochSecond());
        }
        if (sessionCycle != null) {
            claims.claim(CLAIM_SESSION_CYCLE, sessionCycle);
        }
    }

    private String signEs256(JWTClaimsSet claims) {
        JWSHeader header = new JWSHeader.Builder(JWSAlgorithm.ES256)
                .keyID(activeSigningKid)
                .build();
        SignedJWT signedJwt = new SignedJWT(header, claims);
        try {
            signedJwt.sign(activeSigner);
        } catch (JOSEException ex) {
            throw new IllegalStateException("Failed to sign ES256 JWT", ex);
        }
        return signedJwt.serialize();
    }

    ECDSAVerifier verifierFor(String kid) {
        ECDSAVerifier cached = ecVerifiers.get(kid);
        if (cached != null) {
            return cached;
        }
        ECPublicKey fallbackKey = ecVerifyKeys.get(kid);
        if (fallbackKey == null) {
            throw new InvalidKeyJwtTokenException("Unknown ES256 kid: " + kid);
        }
        return createVerifier(fallbackKey);
    }

    JWTClaimsSet parseClaims(String token) {
        if (token == null || token.isBlank()) {
            throw new MalformedJwtTokenException("JWT string cannot be null or blank");
        }
        // Compact JWE(점 4개)는 Base64 디코딩·복호화·압축 해제에 닿기 전에 거절한다.
        // Nimbus의 앞뒤 공백 제거·비Base64URL 문자 건너뜀을 막기 위해 허용 문자([A-Za-z0-9_.-])도 먼저 검사한다.
        int dotCount = countDotsAndValidateCompactChars(token);
        if (dotCount == 4) {
            throw new UnsupportedJwtTokenException("Signed JWS header is required");
        }
        if (dotCount != 2) {
            throw new MalformedJwtTokenException("JWT must contain exactly 3 dot-separated parts");
        }
        SignedJWT signedJwt;
        try {
            signedJwt = SignedJWT.parse(token);
        } catch (ParseException | RuntimeException ex) {
            throw new MalformedJwtTokenException("Malformed JWT", ex);
        }
        JWSHeader header = signedJwt.getHeader();
        if (header.getCriticalParams() != null && !header.getCriticalParams().isEmpty()) {
            throw new UnsupportedJwtTokenException("Critical JWT header parameters are not supported");
        }
        if (header.getCustomParam("zip") != null) {
            throw new UnsupportedJwtTokenException("Compressed JWT headers are not supported");
        }
        JWSAlgorithm alg = header.getAlgorithm();
        // HMAC(HS256/384/512) 등 ES256 밖의 알고리즘은 받지 않는다(ADR-0060).
        if (!JWSAlgorithm.ES256.equals(alg)) {
            throw new UnsupportedJwtTokenException("Unsupported JWT algorithm: " + (alg == null ? "null" : alg.getName()));
        }
        String kid = header.getKeyID();
        if (kid == null || kid.isBlank()) {
            throw new InvalidKeyJwtTokenException("Missing ES256 kid header");
        }
        ECDSAVerifier verifier = verifierFor(kid);
        Base64URL signature = signedJwt.getSignature();
        if (signature == null || signature.decode().length != 64) {
            throw new InvalidSignatureJwtTokenException("Invalid ES256 signature length");
        }
        boolean verified;
        try {
            verified = signedJwt.verify(verifier);
        } catch (JOSEException ex) {
            throw new InvalidSignatureJwtTokenException("JWT signature verification failed", ex);
        }
        if (!verified) {
            throw new InvalidSignatureJwtTokenException("JWT signature does not match locally computed signature");
        }
        JWTClaimsSet claims;
        try {
            claims = signedJwt.getJWTClaimsSet();
        } catch (ParseException | RuntimeException ex) {
            throw new MalformedJwtTokenException("Malformed JWT claims", ex);
        }
        Date exp = claims.getExpirationTime();
        if (exp == null) {
            throw new MalformedJwtTokenException("JWT exp claim is required");
        }
        Date now = new Date();
        if (!now.before(exp)) {
            throw new ExpiredJwtTokenException("JWT expired at " + exp.toInstant());
        }
        Date nbf = claims.getNotBeforeTime();
        if (nbf != null && now.before(nbf)) {
            throw new JwtTokenException("JWT is not valid before " + nbf.toInstant());
        }
        return claims;
    }

    private static int countDotsAndValidateCompactChars(String token) {
        int dots = 0;
        for (int i = 0; i < token.length(); i++) {
            char c = token.charAt(i);
            if (c == '.') {
                dots++;
            } else if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
                    || (c >= '0' && c <= '9') || c == '-' || c == '_')) {
                throw new MalformedJwtTokenException("JWT contains invalid characters");
            }
        }
        return dots;
    }

    /**
     * 액세스 토큰으로 인증 객체를 만든다. 잘못된 토큰은 예외로 알린다(실패를 null 로 받으려면
     * {@link #authenticateAccessToken(String)}). 리프레시 토큰은 7일 동안 유효해 요청 인증에 쓰이면 안 되므로 거부한다.
     */
    public Authentication getAuthentication(String token) {
        JWTClaimsSet claims = parseClaims(token);
        if (!isType(claims, TYPE_ACCESS)) {
            throw new UnsupportedJwtTokenException("Only an access token can authenticate a request");
        }
        return buildAuthentication(claims);
    }

    /**
     * 액세스 토큰을 한 번만 파싱·서명 검증한 뒤 유효한 액세스 토큰이면 인증 객체를 만든다.
     *
     * <p>요청·WebSocket 필터가 {@link #validateToken(String)} 와 {@link #getAuthentication(String)} 을
     * 연달아 불러 ES256 검증을 두 번 수행하지 않도록 단일 경로를 제공한다. 리프레시 토큰·만료·변조·형식 오류는
     * {@code null} 을 반환하고, 저장소 일시 장애({@code DataAccessException} 등)는 호출자에게 전파해 503 으로 응답한다.
     */
    public Authentication authenticateAccessToken(String token) {
        JWTClaimsSet claims = parseAccessClaims(token);
        return claims == null ? null : buildAuthentication(claims);
    }

    private Authentication buildAuthentication(JWTClaimsSet claims) {
        UserDetails userDetails = userDetailsService.loadUserByUsername(
                Objects.requireNonNull(claims.getSubject(), "Subject in JWT token cannot be null"));
        new AccountStatusUserDetailsChecker().check(userDetails);
        rejectIfIssuedBeforeCredentialChange(claims.getIssueTime(), userDetails);
        rejectIfIssuedBeforeLogout(claims.getIssueTime(), userDetails);
        assertSessionCycle(userDetails, sessionCycle(claims));
        var evidence = mfaEvidence(claims);
        assertMfaSession(userDetails, evidence);
        var authentication = new UsernamePasswordAuthenticationToken(userDetails, "", userDetails.getAuthorities());
        authentication.setDetails(evidence);
        return authentication;
    }

    /** 토큰이 담은 세션차수(V2_153). 클레임이 없는 토큰(이전 발급분)은 0 이다. */
    public int getSessionCycle(String token) {
        return sessionCycle(parseClaims(token));
    }

    private static int sessionCycle(JWTClaimsSet claims) {
        Object raw = claims.getClaim(CLAIM_SESSION_CYCLE);
        if (raw == null) {
            return 0;
        }
        if (!(raw instanceof Number cycle)) {
            throw new MalformedJwtTokenException("Invalid session cycle claim");
        }
        return cycle.intValue();
    }

    /**
     * 토큰의 세션차수가 사용자의 현재 차수와 같아야 한다(V2_153). 일반·관리자 로그아웃과 비밀번호 변경·상태 변경·잠금·권한 그룹 회수가
     * 차수를 올리면 그 전에 발급된 access·refresh token 이 모두 여기서 거부된다 — 시각 비교(로그아웃·비밀번호 변경)와 달리 같은 초의
     * 창도, 노드 시계 차이도 없다. 현재 차수를 모르는 주체(차수를 읽지 않는 어댑터)는 이 기준으로 거부하지 않는다.
     */
    public static void assertSessionCycle(UserDetails principal, int tokenCycle) {
        if (principal instanceof CustomUserDetails current
                && current.getSessionCycle() != null && current.getSessionCycle() != tokenCycle) {
            throw new CredentialsExpiredException(
                    "Token was issued before the session was revoked");
        }
    }

    public MfaSessionEvidence getMfaEvidence(String token) {
        return mfaEvidence(parseClaims(token));
    }

    private static MfaSessionEvidence mfaEvidence(JWTClaimsSet claims) {
        Object rawVersion = claims.getClaim("mfa_v");
        if (rawVersion != null && !(rawVersion instanceof String)) {
            throw new MalformedJwtTokenException("Invalid mfa_v claim");
        }
        Object rawSeconds = claims.getClaim("mfa_at");
        if (rawSeconds != null && !(rawSeconds instanceof Number)) {
            throw new MalformedJwtTokenException("Invalid mfa_at claim");
        }
        Number seconds = (Number) rawSeconds;
        return new MfaSessionEvidence((String) rawVersion,
                seconds == null ? null : Instant.ofEpochSecond(seconds.longValue()));
    }

    /** Refresh도 이 검사를 사용하고 원래 MFA 시각을 보존한다. 비밀번호 전용 세션의 상향 인증은 금지한다. */
    public static void assertMfaSession(UserDetails principal,
            MfaSessionEvidence evidence) {
        if (!(principal instanceof CustomUserDetails current)) return;
        String version = evidence == null ? null : evidence.credentialVersion();
        Instant verifiedAt = evidence == null ? null : evidence.verifiedAt();
        if (!Objects.equals(current.getMfaCredentialVersion(), version)
                || (current.isMfaRequired() && (version == null || verifiedAt == null))
                || (verifiedAt != null && verifiedAt.isAfter(Instant.now().plusSeconds(30)))) {
            throw new CredentialsExpiredException("MFA session is no longer valid");
        }
    }

    /**
     * 비밀번호가 바뀌기 전에 발급된 access token 을 거부한다.
     *
     * <p>비밀번호 변경으로 refresh token 을 폐기해도 이미 발급된 access token 은 서명이 유효해 자기 만료(기본 1시간)까지
     * 남으므로, 탈취된 토큰이 비밀번호를 바꾼 뒤에 쓰이지 않게 발급 시각을 마지막 변경 시각과 비교한다. 사용자 정보는 요청마다
     * 저장소에서 다시 읽으므로 추가 조회 없이 비교할 수 있다.
     *
     * <p>JWT 의 발급 시각은 초 단위로 내림 저장되므로 변경 시각도 초로 내려 비교한다. 같은 초에 발급된 토큰은
     * 통과시킨다 — 변경 직후 다시 로그인한 토큰을 잘못 거부하지 않는 쪽을 택한 경계다. 변경 시각이 있는데 발급
     * 시각이 없는 토큰은 판정할 수 없으므로 거부한다.
     */
    private static void rejectIfIssuedBeforeCredentialChange(Date issuedAt, UserDetails userDetails) {
        if (userDetails instanceof CustomUserDetails details) {
            rejectIfIssuedBefore(issuedAt, details.getCredentialsChangedAt(),
                    "Access token was issued before the last credential change");
        }
    }

    /**
     * 로그아웃 전에 발급된 access token 을 거부한다.
     *
     * <p>로그아웃으로 refresh token 행을 지워도 이미 발급된 access token 은 서명이 유효해 자기 만료(기본 1시간)까지 남으므로,
     * 로그아웃한 브라우저나 그 토큰을 가로챈 사람이 남은 시간 동안 API 를 쓰지 못하게 발급 시각을 로그아웃 시각과 비교한다.
     * 비밀번호 변경 검사와 같은 비교를 쓴다:
     * 로그아웃 시각을 초로 내려 발급 시각(초 내림)과 비교하므로 이 시각 검사만으로는 같은 초 토큰을 구별하지 못한다.
     * 온라인 로그아웃은 세션차수도 올리므로 이전 차수 토큰은 위의 assertSessionCycle 에서 거부한다.
     * 차수를 제공하지 않는 어댑터는 이 시각 비교의 같은 초 경계를 유지한다.
     *
     * <p>로그아웃 시각은 DB 시계(CURRENT_TIMESTAMP)가 아니라 토큰을 서명하는 애플리케이션 시계로 기록한다
     * ({@code AuthServiceImpl.logout}) — DB 와 앱의 시계 차이 때문에 로그아웃 직후 재로그인 토큰이 거부되지 않게 한다.
     * 여러 앱 노드가 있으면 노드 시계 동기화(NTP)를 전제한다. 시계가 늦은 노드가 발급한 재로그인 토큰은 그 차이만큼
     * 거부될 수 있으며(안전한 쪽 실패), 차이가 지나면 재발급으로 회복된다.
     */
    private static void rejectIfIssuedBeforeLogout(Date issuedAt, UserDetails userDetails) {
        if (userDetails instanceof CustomUserDetails details) {
            rejectIfIssuedBefore(issuedAt, details.getLastLogoutAt(), "Access token was issued before the last logout");
        }
    }

    private static void rejectIfIssuedBefore(Date issuedAt, Instant cutoff, String reason) {
        if (cutoff == null) {
            return;
        }
        Instant flooredCutoff = cutoff.truncatedTo(ChronoUnit.SECONDS);
        if (issuedAt == null || issuedAt.toInstant().isBefore(flooredCutoff)) {
            throw new CredentialsExpiredException(reason);
        }
    }

    public String getUserId(String token) {
        return Objects.requireNonNull(parseClaims(token).getSubject(), "Subject in JWT token cannot be null");
    }

    public String resolveToken(HttpServletRequest request) {
        String bearerToken = request.getHeader(SecurityConstants.HEADER_AUTHORIZATION);
        if (bearerToken != null && bearerToken.startsWith(SecurityConstants.TOKEN_PREFIX)) {
            return bearerToken.substring(7);
        }
        return null;
    }

    /**
     * 액세스 토큰으로서 유효한지 검증한다.
     * {@code typ} 클레임이 정확히 {@code access} 인 토큰만 허용하며, 리프레시·미지정·타 용도 토큰은 모두 거부한다.
     */
    public boolean validateToken(String token) {
        return parseAccessClaims(token) != null;
    }

    private JWTClaimsSet parseAccessClaims(String token) {
        if (token == null || token.isBlank()) {
            return null;
        }
        try {
            var claims = parseClaims(token);
            if (!isType(claims, TYPE_ACCESS)) {
                log.warn(">>> [JWT] 액세스 토큰이 아닌 토큰이 액세스 토큰 자리에 제시되었습니다 — 거부합니다.");
                return null;
            }
            return claims;
        // 로그 레벨 규율.
        //   예외 메시지는 SafeLog 로 한 줄·유한 길이로 줄인다 — 헤더의 kid·alg 가 메시지에 그대로 실려, 줄이지 않으면
        //   미인증 요청이 개행으로 가짜 로그 줄을 만들 수 있다(운영 기본 텍스트 로그).
        //   아래 JWT 예외는 전부 **공격자가 제어할 수 있는 입력**으로 발생시킬 수 있다. ERROR 로 두면
        //   ① 정상 동작이 오류로 계상돼 알람이 무뎌지고 ② 임의 요청으로 ERROR 로그를 무한 생성하는
        //   로그 볼륨 공격면이 된다. 등급을 사실에 맞춘다.
        } catch (InvalidSignatureJwtTokenException e) {
            // 서명 불일치 = 변조 또는 키 로테이션 직후. 조사 가치가 있으나 서버 결함은 아니다.
            log.warn(">>> [JWT] Invalid signature: {}", SafeLog.text(e.getMessage()));
        } catch (ExpiredJwtTokenException e) {
            // 만료는 **정상적인 수명 종료**다. 모든 사용자가 매 세션마다 최소 한 번 겪는다.
            log.debug(">>> [JWT] Expired token: {}", SafeLog.text(e.getMessage()));
        } catch (MalformedJwtTokenException e) {
            log.warn(">>> [JWT] Malformed token: {}", SafeLog.text(e.getMessage()));
        } catch (JwtTokenException e) {
            log.warn(">>> [JWT] Rejected token: {}", SafeLog.text(e.getMessage()));
        } catch (Exception e) {
            // 분류되지 않은 실패만 ERROR 로 남긴다 — 여기 쌓이면 실제로 확인할 가치가 있다.
            log.error(">>> [JWT] Validation failed: {} - {}", e.getClass().getSimpleName(), SafeLog.text(e.getMessage()));
        }
        return null;
    }

    /**
     * 리프레시 토큰으로서 유효한지 검증한다.
     *
     * <p>반대 방향도 막는다 — 액세스 토큰({@code typ=access})을 재발급 자리에 제시하면 거부한다.
     * {@code typ} 이 없는 토큰도 거부한다.
     */
    public boolean validateRefreshToken(String token) {
        try {
            var claims = parseClaims(token);
            if (!isType(claims, TYPE_REFRESH)) {
                log.warn(">>> [JWT] 리프레시 토큰이 아닌 토큰이 재발급 자리에 제시되었습니다 — 거부합니다.");
                return false;
            }
            return true;
        } catch (ExpiredJwtTokenException e) {
            log.debug(">>> [JWT] Expired refresh token: {}", SafeLog.text(e.getMessage()));
        } catch (Exception e) {
            log.warn(">>> [JWT] Refresh token validation failed: {} - {}",
                    e.getClass().getSimpleName(), SafeLog.text(e.getMessage()));
        }
        return false;
    }

    /** 토큰의 만료 시각. 회전 시 절대 만료를 물려주기 위해 쓴다. */
    public Date getExpiration(String token) {
        return parseClaims(token).getExpirationTime();
    }

    public Date getIssuedAt(String token) {
        return parseClaims(token).getIssueTime();
    }

    public void addRefreshTokenCookie(HttpServletResponse response, String refreshToken) {
        // 회전은 최초 절대 만료를 물려받는다. 쿠키도 남은 시간만 보관해야 수명이 다시 늘어나지 않는다.
        long remainingSeconds = Math.max(0, (getExpiration(refreshToken).getTime() - System.currentTimeMillis()) / 1000);
        ResponseCookie responseCookie = CookieUtil.createRefreshTokenCookie(
                refreshToken,
                cookieSecure,
                remainingSeconds
        );
        response.addHeader(HttpHeaders.SET_COOKIE, responseCookie.toString());
    }

    public String resolveRefreshToken(HttpServletRequest request) {
        if (request.getCookies() == null) return null;
        return Arrays.stream(request.getCookies())
                .filter(cookie -> "refreshToken".equals(cookie.getName()))
                .map(Cookie::getValue)
                .findFirst()
                .orElse(null);
    }

    public void removeRefreshTokenCookie(HttpServletResponse response) {
        ResponseCookie responseCookie = CookieUtil.deleteRefreshTokenCookie(cookieSecure);
        response.addHeader(HttpHeaders.SET_COOKIE, responseCookie.toString());
    }

    public ECPublicKey getActiveVerifyKeyForTest() {
        return this.ecVerifyKeys.get(this.activeSigningKid);
    }

    public String getActiveKidForTest() {
        return this.activeSigningKid;
    }

    public Map<String, String> getVerifyKeyFingerprints() {
        return this.ecPublicKeyFingerprints;
    }

    public static class JwtTokenException extends RuntimeException {
        public JwtTokenException(String message) {
            super(message);
        }

        public JwtTokenException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    public static final class ExpiredJwtTokenException extends JwtTokenException {
        public ExpiredJwtTokenException(String message) {
            super(message);
        }
    }

    public static final class InvalidSignatureJwtTokenException extends JwtTokenException {
        public InvalidSignatureJwtTokenException(String message) {
            super(message);
        }

        public InvalidSignatureJwtTokenException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    public static final class MalformedJwtTokenException extends JwtTokenException {
        public MalformedJwtTokenException(String message) {
            super(message);
        }

        public MalformedJwtTokenException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    public static final class UnsupportedJwtTokenException extends JwtTokenException {
        public UnsupportedJwtTokenException(String message) {
            super(message);
        }
    }

    public static final class InvalidKeyJwtTokenException extends JwtTokenException {
        public InvalidKeyJwtTokenException(String message) {
            super(message);
        }
    }
}
