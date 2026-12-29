package nuri.business.service.auth.sso;

import java.util.List;
import java.util.stream.Stream;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.auth.sso.UserExternalIdentityRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.auth.AuthService;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.auth.mfa.MfaService;
import nuri.business.service.auth.sso.dto.SsoDto.SsoComplete;
import nuri.business.service.auth.sso.dto.SsoDto.SsoConfirm;
import nuri.business.service.log.LogService;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.oidc.OidcProvider;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.PlatformTransactionManager;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

@DisplayName("통합로그인을 쓰지 않는 배포")
class SsoDisabledTest {

    private final UserExternalIdentityRepository identities = mock(UserExternalIdentityRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final SsoService sso = new SsoService(new StaticListableBeanFactory().getBeanProvider(OidcProvider.class), identities, users,
            mock(RefreshTokenRepository.class), mock(AuthService.class), mock(MfaService.class), mock(AuthorizationAdministrationService.class),
            mock(SensitiveAuditPort.class), mock(LogService.class), mock(PlatformTransactionManager.class));

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private interface Call {
        void on(SsoService service);
    }

    static Stream<Call> calls() {
        SsoComplete answer = new SsoComplete("ticket", "code", "state");
        SsoConfirm owner = new SsoConfirm("password", null);
        return Stream.of(SsoService::startLogin, service -> service.completeLogin(answer, "127.0.0.1"), SsoService::link, service -> service.startLink(owner),
                service -> service.completeLink(answer), service -> service.unlink(owner), service -> service.linkOf("user1"), service -> service.unlinkOf("user1"));
    }

    @ParameterizedTest
    @MethodSource("calls")
    @DisplayName("모든 API 가 없는 것과 같고, 이어 둔 짝을 읽거나 지우지 않는다")
    void nothingAnswers(Call call) {
        var admin = CustomUserDetails.builder().userId("admin").esntlId("U1").enabled(true).permissions(List.of("USER_READ", "USER_UPDATE")).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(admin, null, admin.getAuthorities()));
        assertThatThrownBy(() -> call.on(sso)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        verifyNoInteractions(identities, users);
    }

    @Test
    @DisplayName("남아 있는 틀린 주소가 서버를 멈추지 않는다")
    void leftoverSettingsAreNotRead() {
        assertThat(new SsoConfig().oidcSettings(false, "not a uri", "", "", "http://[broken", false).enabled()).isFalse();
    }
}
