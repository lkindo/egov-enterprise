package nuri.api.controller.foundation.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import nuri.business.service.auth.sso.SsoService;
import nuri.business.service.auth.sso.dto.SsoDto.SsoConfirm;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.jwt.JwtTokenProvider;
import nuri.foundation.security.net.ClientIpResolver;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletResponse;

@DisplayName("SsoApiController 단위 테스트")
class SsoApiControllerTest {

    private final SsoService sso = mock(SsoService.class);
    private final JwtTokenProvider jwt = mock(JwtTokenProvider.class);
    private final ClientIpResolver clientIps = mock(ClientIpResolver.class);
    private final SsoApiController controller = new SsoApiController(sso, jwt, clientIps);

    @Test
    @DisplayName("통합로그인 끊기 성공 시 no-store 헤더와 refresh 토큰 쿠키 제거를 함께 적용한다")
    void ssoUnlinkRemovesRefreshTokenCookieOnSuccess() {
        SsoConfirm confirm = new SsoConfirm("Secret123!", "123456");
        MockHttpServletResponse response = new MockHttpServletResponse();

        var result = controller.ssoUnlink(confirm, response);

        assertThat(result.success()).isTrue();
        assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store");
        verify(sso).unlink(confirm);
        verify(jwt).removeRefreshTokenCookie(response);
    }

    @Test
    @DisplayName("통합로그인 끊기가 실패하면 refresh 토큰 쿠키를 지우지 않는다")
    void ssoUnlinkDoesNotRemoveRefreshTokenCookieWhenUnlinkFails() {
        SsoConfirm confirm = new SsoConfirm("wrong", "000000");
        MockHttpServletResponse response = new MockHttpServletResponse();
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED)).when(sso).unlink(confirm);

        assertThatThrownBy(() -> controller.ssoUnlink(confirm, response))
                .isInstanceOf(BusinessException.class);

        assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store");
        verify(jwt, never()).removeRefreshTokenCookie(response);
    }
}
