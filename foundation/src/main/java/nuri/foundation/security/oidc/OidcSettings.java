package nuri.foundation.security.oidc;

import java.net.URI;
import java.util.Set;

/**
 * 통합로그인 설정(ADR-0086). 켰는데 값이 빠졌거나 주소가 https 가 아니면 만들어지지 않아 서버가 뜨지 않는다. 잘못된 설정으로 뜨면 로그인할 때마다
 * 실패하고 까닭은 아무 데도 보이지 않는다.
 *
 * @param issuer 발급자. 공개 설정 문서의 값과 글자 그대로 견주므로 끝의 {@code /} 까지 받은 그대로 둔다
 * @param redirectUri 돌아올 주소. 요청의 Host 로 만들지 않는다
 */
public record OidcSettings(boolean enabled, String issuer, String clientId, String clientSecret, URI redirectUri, boolean loopbackAllowed) {

    /** 이은 계정의 표가 담는 길이. */
    private static final int MAX_ISSUER_LENGTH = 100;
    private static final Set<String> LOOPBACK = Set.of("127.0.0.1", "localhost", "[::1]");

    public OidcSettings {
        if (enabled) {
            requirePresent("issuer", issuer);
            requirePresent("client-id", clientId);
            requirePresent("client-secret", clientSecret);
            if (redirectUri == null) throw invalid("redirect-uri", "없습니다");
            requireSecure("issuer", URI.create(issuer), loopbackAllowed);
            if (issuer.length() > MAX_ISSUER_LENGTH) throw invalid("issuer", MAX_ISSUER_LENGTH + "자를 넘습니다");
            requireSecure("redirect-uri", redirectUri, loopbackAllowed);
            if (!"/login".equals(redirectUri.getPath())) throw invalid("redirect-uri", "로그인 화면(/login)의 주소가 아닙니다");
        }
    }

    public static OidcSettings disabled() {
        return new OidcSettings(false, null, null, null, null, false);
    }

    /** 인증 서버와 주고받는 주소가 https 인가. 격리 시험의 loopback 만 예외다. */
    static void requireSecure(String name, URI uri, boolean loopbackAllowed) {
        boolean https = "https".equals(uri.getScheme()) && uri.getHost() != null;
        boolean loopback = loopbackAllowed && "http".equals(uri.getScheme()) && uri.getHost() != null && LOOPBACK.contains(uri.getHost());
        if (!https && !loopback) throw invalid(name, "https 주소가 아닙니다");
        if (uri.getRawUserInfo() != null || uri.getRawFragment() != null) throw invalid(name, "쓸 수 없는 부분이 든 주소입니다");
    }

    private static void requirePresent(String name, String value) {
        if (value == null || value.isBlank()) throw invalid(name, "없습니다");
    }

    /** 설정값은 문구에 싣지 않는다. */
    private static IllegalArgumentException invalid(String name, String problem) {
        return new IllegalArgumentException("nuri.security.oidc." + name + ": " + problem);
    }

    @Override
    public String toString() {
        return "OidcSettings[enabled=" + enabled + ", issuer=" + issuer + ", clientId=" + clientId + ", clientSecret=***, redirectUri=" + redirectUri + "]";
    }
}
