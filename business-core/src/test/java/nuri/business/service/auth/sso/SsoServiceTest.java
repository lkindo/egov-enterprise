package nuri.business.service.auth.sso;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.math.BigInteger;
import java.net.URI;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.auth.sso.UserExternalIdentity;
import nuri.business.domain.auth.sso.UserExternalIdentityRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.auth.AuthService;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.auth.LoginFailureReason;
import nuri.business.service.auth.LoginRejectedException;
import nuri.business.service.auth.dto.TokenResponse;
import nuri.business.service.auth.mfa.MfaResults;
import nuri.business.service.auth.mfa.MfaService;
import nuri.business.service.auth.sso.dto.SsoDto.SsoComplete;
import nuri.business.service.auth.sso.dto.SsoDto.SsoConfirm;
import nuri.business.service.auth.sso.dto.SsoDto.SsoLink;
import nuri.business.service.auth.sso.dto.SsoDto.SsoStart;
import nuri.business.service.log.LogService;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.oidc.OidcException;
import nuri.foundation.security.oidc.OidcProvider;
import nuri.foundation.security.oidc.OidcTicket;
import nuri.foundation.security.oidc.OidcTicket.Purpose;
import nuri.foundation.security.oidc.OidcTickets;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

/** 판정과 순서를 본다. 인증 서버와의 통신은 OidcProviderTest, 실제 저장과 동시 잇기는 api-server 의 PostgreSQL 통합 시험이 본다. */
@DisplayName("통합로그인으로 들어오기·잇기·끊기")
class SsoServiceTest {

    private static final String ISSUER = "https://sso.example";
    private static final String ACCOUNT = "U_1";
    private static final String IP = "192.0.2.1";
    private static final LocalDateTime LINKED_AT = LocalDateTime.of(2026, 12, 1, 9, 0);
    private static final SsoConfirm OWNER = new SsoConfirm("password", "123456");

    private final OidcTickets tickets = new OidcTickets("client-secret-for-test-only", Clock.fixed(Instant.parse("2026-12-28T03:00:00Z"), ZoneOffset.UTC));
    private final OidcProvider provider = mock(OidcProvider.class);
    private final UserExternalIdentityRepository identities = mock(UserExternalIdentityRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final RefreshTokenRepository refreshTokens = mock(RefreshTokenRepository.class);
    private final AuthService authService = mock(AuthService.class);
    private final MfaService mfaService = mock(MfaService.class);
    private final AuthorizationAdministrationService administration = mock(AuthorizationAdministrationService.class);
    private final SensitiveAuditPort audit = mock(SensitiveAuditPort.class);
    private final LogService logService = mock(LogService.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final User user = User.builder().esntlId(ACCOUNT).userId("login1").userNm("이름").pswd("x").lckYn("N").build();
    private SsoService sso;

    @BeforeEach
    void setUp() {
        when(provider.tickets()).thenReturn(tickets);
        when(provider.issuer()).thenReturn(ISSUER);
        when(provider.authorizationUri(any())).thenReturn(URI.create(ISSUER + "/authorize?state=s"));
        when(transactions.getTransaction(any())).thenAnswer(ignored -> new SimpleTransactionStatus());
        when(mfaService.status()).thenReturn(new MfaResults.Status(true, false, true, 8, true));
        when(users.findByEsntlIdForUpdate(ACCOUNT)).thenReturn(Optional.of(user));
        when(users.findByUserId("login1")).thenReturn(Optional.of(user));
        when(identities.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));
        cycle(4);
        var beans = new StaticListableBeanFactory();
        beans.addBean("oidcProvider", provider);
        sso = new SsoService(beans.getBeanProvider(OidcProvider.class), identities, users, refreshTokens, authService, mfaService, administration, audit, logService, transactions);
        signIn(ACCOUNT, 4);
    }

    @AfterEach
    void signOut() {
        SecurityContextHolder.clearContext();
    }

    private void cycle(int cycle) {
        ReflectionTestUtils.setField(user, "ssnCycl", BigInteger.valueOf(cycle));
    }

    private static void signIn(String account, Integer cycle, String... permissions) {
        var principal = CustomUserDetails.builder().userId("login1").esntlId(account).sessionCycle(cycle).enabled(true).permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private SsoComplete back(Purpose purpose, String subject, Integer cycle) {
        return new SsoComplete(tickets.seal(tickets.issue(purpose, subject, cycle)), "code-1", "state-1");
    }

    private static OidcException broken() {
        OidcException failure = mock(OidcException.class);
        when(failure.kind()).thenReturn(OidcException.Kind.UNAVAILABLE);
        return failure;
    }

    private static BusinessException refused(CommonErrorCode code, Runnable action) {
        BusinessException refused = catchThrowableOfType(BusinessException.class, action::run);
        assertThat(refused).isNotNull();
        assertThat(refused.getErrorCode()).isEqualTo(code);
        return refused;
    }

    private static void rejectedLogin(LoginFailureReason reason, Runnable action) {
        LoginRejectedException rejected = catchThrowableOfType(LoginRejectedException.class, action::run);
        assertThat(rejected).isNotNull();
        assertThat(rejected.reason()).isEqualTo(reason);
    }

    @Test
    @DisplayName("로그인을 시작하면 인증 서버의 주소와 로그인용 표를 준다")
    void startsALogin() {
        SsoStart start = sso.startLogin();
        assertThat(start.authorizationUrl()).isEqualTo(ISSUER + "/authorize?state=s");
        OidcTicket ticket = tickets.open(start.ticket(), Purpose.LOGIN);
        assertThat(ticket.subject()).isNull();
        assertThat(start.expiresAt()).isEqualTo(ticket.expiresAt());
        OidcException down = broken();
        when(provider.authorizationUri(any())).thenThrow(down);
        rejectedLogin(LoginFailureReason.SSO_REJECTED, sso::startLogin);
    }

    @Test
    @DisplayName("돌아온 사람은 이어 둔 짝으로만 정하고, 정하지 못한 실패는 이름 없이 기록한다")
    void signsInOnlyThroughALink() {
        TokenResponse tokens = mock(TokenResponse.class);
        when(provider.subjectOf(any(), eq("code-1"), eq("state-1"))).thenReturn("person-1");
        when(identities.findAccount(ISSUER, "person-1")).thenReturn(Optional.of(ACCOUNT)).thenReturn(Optional.empty());
        when(authService.loginWithExternalIdentity(ACCOUNT, IP)).thenReturn(tokens);
        assertThat(sso.completeLogin(back(Purpose.LOGIN, null, null), IP)).isSameAs(tokens);
        verifyNoInteractions(logService);

        rejectedLogin(LoginFailureReason.SSO_UNLINKED, () -> sso.completeLogin(back(Purpose.LOGIN, null, null), IP));
        verify(logService).logLogin(null, IP, "OIDC", "Y", LoginFailureReason.SSO_UNLINKED.code());
        // 잇기 표로는 들어오지 못한다.
        rejectedLogin(LoginFailureReason.SSO_REJECTED, () -> sso.completeLogin(back(Purpose.LINK, ACCOUNT, 4), IP));
        verify(logService).logLogin(null, IP, "OIDC", "Y", LoginFailureReason.SSO_REJECTED.code());
        verify(authService).loginWithExternalIdentity(anyString(), anyString());
    }

    @Test
    @DisplayName("이었는지와 끊을 때 코드가 필요한지를 알려 준다")
    void describesTheLink() {
        assertThat(sso.link()).isEqualTo(new SsoLink(false, null, true));
        when(identities.findByUserInsdIdntfrAndIsprNm(ACCOUNT, ISSUER)).thenReturn(Optional.of(UserExternalIdentity.link(ACCOUNT, ISSUER, "person-1", LINKED_AT)));
        when(mfaService.status()).thenReturn(new MfaResults.Status(false, false, true, 0, true));
        assertThat(sso.link()).isEqualTo(new SsoLink(true, LINKED_AT, false));

        refused(CommonErrorCode.ACCESS_DENIED, () -> sso.linkOf("login1"));
        signIn("ADMIN", 1, "USER_READ");
        assertThat(sso.linkOf("login1")).isEqualTo(new SsoLink(true, LINKED_AT, false));
        refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> sso.linkOf("nobody"));
        SecurityContextHolder.clearContext();
        refused(CommonErrorCode.UNAUTHORIZED, sso::link);
    }

    @Test
    @DisplayName("본인을 확인한 뒤에만 잇기를 시작하고 계정과 세션을 표에 묶는다")
    void startsLinkingAfterConfirmingTheOwner() {
        OidcTicket ticket = tickets.open(sso.startLink(OWNER).ticket(), Purpose.LINK);
        assertThat(ticket.subject()).isEqualTo(ACCOUNT);
        assertThat(ticket.sessionCycle()).isEqualTo(4);
        var order = inOrder(mfaService, provider);
        order.verify(mfaService).confirmOwner("password", "123456");
        order.verify(provider).authorizationUri(any());

        OidcException down = broken();
        when(provider.authorizationUri(any())).thenThrow(down);
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> sso.startLink(OWNER));
        doThrow(new BusinessException(CommonErrorCode.UNAUTHORIZED)).when(mfaService).confirmOwner(any(), any());
        refused(CommonErrorCode.UNAUTHORIZED, () -> sso.startLink(OWNER));
        signIn(ACCOUNT, null);
        org.mockito.Mockito.doNothing().when(mfaService).confirmOwner(any(), any());
        refused(CommonErrorCode.UNAUTHORIZED, () -> sso.startLink(OWNER));
    }

    @Test
    @DisplayName("시작한 계정과 세션 그대로일 때만 잇고 감사 기록을 남긴다")
    void linksTheAccountThatStarted() {
        when(provider.subjectOf(any(), eq("code-1"), eq("state-1"))).thenReturn("person-1");
        SsoLink linked = sso.completeLink(back(Purpose.LINK, ACCOUNT, 4));
        ArgumentCaptor<UserExternalIdentity> saved = ArgumentCaptor.forClass(UserExternalIdentity.class);
        verify(identities).saveAndFlush(saved.capture());
        assertThat(saved.getValue()).extracting(UserExternalIdentity::getUserInsdIdntfr, UserExternalIdentity::getIsprNm, UserExternalIdentity::getOtsdIdntIdntfr)
                .containsExactly(ACCOUNT, ISSUER, "person-1");
        assertThat(linked).isEqualTo(new SsoLink(true, saved.getValue().getLnkgDt(), true));
        verify(audit).recordMutation("SSO_LINK", ACCOUNT);
        // 잠근 뒤 다시 읽어야 다른 저장이 올린 세션차수를 본다.
        var order = inOrder(users, identities);
        order.verify(users).findByEsntlIdForUpdate(ACCOUNT);
        order.verify(users).refreshForUpdate(user);
        order.verify(identities).saveAndFlush(any());
    }

    @Test
    @DisplayName("다른 계정·끊긴 세션·이미 이은 계정·남이 이은 신원으로는 잇지 못한다")
    void refusesToLinkAnythingElse() {
        when(provider.subjectOf(any(), any(), any())).thenReturn("person-1");
        for (SsoComplete foreign : List.of(back(Purpose.LINK, "U_2", 4), back(Purpose.LINK, ACCOUNT, 3), back(Purpose.LOGIN, null, null))) {
            refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> sso.completeLink(foreign));
        }
        verify(provider, never()).subjectOf(any(), any(), any());
        cycle(5);
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> sso.completeLink(back(Purpose.LINK, ACCOUNT, 4)));
        cycle(4);
        when(identities.findByUserInsdIdntfrAndIsprNm(ACCOUNT, ISSUER)).thenReturn(Optional.of(UserExternalIdentity.link(ACCOUNT, ISSUER, "person-0", LINKED_AT))).thenReturn(Optional.empty());
        assertThat(refused(CommonErrorCode.RESOURCE_IN_USE, () -> sso.completeLink(back(Purpose.LINK, ACCOUNT, 4)))).hasMessageContaining("이미 통합로그인을 이었습니다");
        verify(identities, never()).saveAndFlush(any());
        when(identities.saveAndFlush(any())).thenThrow(new DataIntegrityViolationException("taken"));
        assertThat(refused(CommonErrorCode.RESOURCE_IN_USE, () -> sso.completeLink(back(Purpose.LINK, ACCOUNT, 4)))).hasMessageContaining("다른 사용자");
        when(users.findByEsntlIdForUpdate(ACCOUNT)).thenReturn(Optional.empty());
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> sso.completeLink(back(Purpose.LINK, ACCOUNT, 4)));
        verifyNoInteractions(audit);
    }

    @Test
    @DisplayName("끊으면 그 계정의 세션도 함께 끊는다")
    void unlinkingEndsTheSessions() {
        when(identities.deleteByAccounts(List.of(ACCOUNT))).thenReturn(1, 0);
        sso.unlink(OWNER);
        var order = inOrder(mfaService, users, identities, refreshTokens, audit);
        order.verify(mfaService).confirmOwner("password", "123456");
        order.verify(users).findByEsntlIdForUpdate(ACCOUNT);
        order.verify(identities).deleteByAccounts(List.of(ACCOUNT));
        order.verify(users).advanceSessionCycle(List.of(ACCOUNT));
        order.verify(refreshTokens).deleteAllByEsntlIdIn(List.of(ACCOUNT));
        order.verify(audit).recordMutation("SSO_UNLINK", ACCOUNT);
        assertThat(refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> sso.unlink(OWNER))).hasMessageContaining("이은 통합로그인이 없습니다");
        verify(users).advanceSessionCycle(any());
        when(users.findByEsntlIdForUpdate(ACCOUNT)).thenReturn(Optional.empty());
        refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> sso.unlink(OWNER));
    }

    @Test
    @DisplayName("관리자가 끊을 때는 잠근 뒤 권한과 보호 계정을 다시 본다")
    void administratorUnlinks() {
        when(identities.deleteByAccounts(List.of(ACCOUNT))).thenReturn(1);
        refused(CommonErrorCode.ACCESS_DENIED, () -> sso.unlinkOf("login1"));
        signIn("ADMIN", 1, "USER_UPDATE");
        refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> sso.unlinkOf("nobody"));
        sso.unlinkOf("login1");
        var order = inOrder(administration, identities, audit);
        order.verify(administration, org.mockito.Mockito.times(2)).lockAndAuthorize("USER_UPDATE");
        order.verify(administration).authorizeProtectedAccountChange(ACCOUNT);
        order.verify(identities).deleteByAccounts(List.of(ACCOUNT));
        order.verify(audit).recordMutation("ADMIN_SSO_UNLINK", ACCOUNT);
        verifyNoInteractions(mfaService);
    }

    @Test
    @DisplayName("켠 설정은 그대로 옮기고, 돌아올 주소가 비면 서버가 뜨지 않는다")
    void readsTheSettings() {
        SsoConfig config = new SsoConfig();
        var settings = config.oidcSettings(true, ISSUER, "client", "client-secret-for-test-only-0123456789", "https://app.example/login", false);
        assertThat(settings.enabled()).isTrue();
        assertThat(settings.issuer()).isEqualTo(ISSUER);
        assertThat(settings.redirectUri()).isEqualTo(URI.create("https://app.example/login"));
        assertThat(config.oidcProvider(settings).issuer()).isEqualTo(ISSUER);
        assertThat(catchThrowableOfType(RuntimeException.class, () -> config.oidcSettings(true, ISSUER, "client", "client-secret-for-test-only-0123456789", "", false))).isNotNull();
    }
}
