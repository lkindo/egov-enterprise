package nuri.foundation.security.oidc;

import java.time.Instant;

/**
 * 통합로그인을 시작한 브라우저의 표. 서버 비밀로 묶어 {@code HttpOnly} 쿠키에 두고, 서버에는 남기지 않는다.
 *
 * @param random 256비트 무작위 값. {@code state}·{@code nonce}·PKCE 검증값을 여기서 계산한다
 * @param subject 잇기를 시작한 계정(esntlId). 로그인이면 null 이다
 * @param sessionCycle 잇기를 시작한 세션의 차수. 그사이 계정을 바꾸거나 세션이 끊기면 달라진다
 */
public record OidcTicket(Purpose purpose, String random, Instant expiresAt, String subject, Integer sessionCycle) {

    /** 로그인 표로 계정을 잇거나 잇기 표로 로그인하지 못하게 목적을 함께 묶는다. */
    public enum Purpose { LOGIN, LINK }
}
