package nuri.foundation.security.oidc;

/** 통합로그인을 마치지 못했다. 문구는 서버 기록에만 쓰고 토큰·코드·외부 식별자를 싣지 않는다. */
public class OidcException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /** 브라우저가 가져온 값이나 토큰이 맞지 않는지, 인증 서버와 말이 통하지 않는지. */
    public enum Kind { REJECTED, UNAVAILABLE }

    private final Kind kind;

    OidcException(Kind kind, String message, Throwable cause) {
        super(message, cause);
        this.kind = kind;
    }

    static OidcException rejected(String message) {
        return new OidcException(Kind.REJECTED, message, null);
    }

    static OidcException unavailable(String message, Throwable cause) {
        return new OidcException(Kind.UNAVAILABLE, message, cause);
    }

    public Kind kind() {
        return kind;
    }
}
