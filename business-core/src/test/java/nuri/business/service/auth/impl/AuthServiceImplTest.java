package nuri.business.service.auth.impl;

import nuri.business.domain.auth.RefreshToken;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.security.authentication.DisabledException;
import org.springframework.security.authentication.LockedException;
import nuri.business.domain.login.LoginPolicy;
import nuri.business.domain.login.LoginPolicyRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.auth.LoginFailureReason;
import nuri.business.service.auth.LoginRejectedException;
import nuri.business.service.auth.dto.LoginRequest;
import nuri.business.service.auth.dto.TokenResponse;
import nuri.business.service.log.LogService;
import nuri.business.service.login.LoginPolicyManageService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.security.jwt.JwtTokenProvider;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.core.Authentication;

import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.Optional;
import nuri.foundation.core.util.ServiceTime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.nullable;
import static org.mockito.ArgumentMatchers.same;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/**
 * AuthServiceImpl 단위 테스트.
 *
 * <p>[2026-08-09 신설] 이 클래스에는 <b>단위 테스트가 존재하지 않았다</b>.
 * PIT 이 9개의 뮤턴트를 살려 보냈고, 그중 넷은 단순한 커버리지 결손이 아니라
 * <b>과거에 고친 보안 수정이 회귀해도 감지되지 않는다</b>는 뜻이었다:
 *
 * <ul>
 *   <li>L42 {@code removed call to validateLoginPolicy}
 *       — IP·시간 제한 정책 검사를 통째로 지워도 그린이었다.</li>
 *   <li>L141 {@code removed call to updateToken}
 *       — <b>리프레시 토큰 회전(W1-06)</b>을 무력화해도 그린이었다.
 *         회전이 사라지면 탈취된 토큰이 절대만료(최대 7일)까지 계속 유효하다.</li>
 *   <li>L98 {@code removed call to logLogin}
 *       — 법정 감사기록(W1-E2)이 다시 0건이 되어도 그린이었다.</li>
 *   <li>L87 {@code replaced return value with null}
 *       — 신규 RefreshToken 생성 분기가 검증된 적이 없었다.</li>
 * </ul>
 *
 * <p>즉 이 테스트들은 "커버리지를 올리기 위한 것"이 아니라
 * <b>이미 적용된 보안 통제에 회귀 탐지기를 다는 것</b>이다.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
@DisplayName("AuthServiceImpl 단위 테스트")
class AuthServiceImplTest {

    private static final String LOGIN_ID = "admin";
    private static final String ESNTL_ID = "USRCNFRM_00000000001";
    private static final String CLIENT_IP = "192.168.0.10";

    @Mock private AuthenticationManager authenticationManager;
    @Mock private org.springframework.transaction.PlatformTransactionManager transactionManager;
    @Mock private JwtTokenProvider jwtTokenProvider;
    @Mock private UserRepository userRepository;
    @Mock private UserDetailsService userDetailsService;
    @Mock private RefreshTokenRepository refreshTokenRepository;
    @Mock private LoginPolicyManageService loginPolicyManageService;
    @Mock private LoginPolicyRepository loginPolicyRepository;
    @Mock private LogService logService;
    @Mock private nuri.business.service.auth.mfa.MfaService mfaService;
    @Mock private Authentication authentication;

    @InjectMocks private AuthServiceImpl authService;

    @BeforeEach
    void setUp() {
        // 인증 성공이 기본값 — 각 테스트는 자기가 검증할 분기만 덮어쓴다.
        given(authentication.getName()).willReturn(ESNTL_ID);
        var current = principal(List.of("ROLE_ADMIN", "CONTENT"), List.of("CONTENT_EDIT"), "v1", true, "N");
        given(authentication.getPrincipal()).willReturn(current);
        given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(current);
        given(authenticationManager.authenticate(any())).willReturn(authentication);
        given(jwtTokenProvider.createAccessToken(anyString(), nullable(String.class))).willReturn("access-token");
        given(jwtTokenProvider.createRefreshToken(anyString())).willReturn("refresh-token");
        given(jwtTokenProvider.getExpiration(anyString()))
                .willReturn(Date.from(Instant.now().plus(Duration.ofDays(7)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS)));
        given(refreshTokenRepository.findById(anyString())).willReturn(Optional.empty());
        given(loginPolicyRepository.findById(anyString())).willReturn(Optional.empty());
    }

    private LoginRequest loginRequest(Integer otpCode) {
        return LoginRequest.builder().userId(LOGIN_ID).password("pw").otpCode(otpCode).build();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({
            "120000, false", "604800000, false", "1209600000, false",
            "120000, true", "604800000, true", "1209600000, true"})
    @DisplayName("설정된 실제 JWT 만료를 최초·재로그인 저장과 토큰 회전에서 동일하게 유지한다")
    void refreshExpiryMatchesSignedTokenAcrossLoginAndRotation(long validityMs, boolean relogin) {
        JwtTokenProvider realProvider = new JwtTokenProvider();
        org.springframework.test.util.ReflectionTestUtils.setField(realProvider, "refreshTokenValidityInMilliseconds", validityMs);
        org.springframework.test.util.ReflectionTestUtils.invokeMethod(realProvider, "init");
        AuthServiceImpl service = new AuthServiceImpl(authenticationManager, realProvider,
                userDetailsService, refreshTokenRepository, loginPolicyManageService, loginPolicyRepository,
                logService, mfaService, userRepository, null, transactionManager);
        if (relogin) {
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.of(RefreshToken.builder()
                    .userId(ESNTL_ID).rfshTkn("old-digest")
                    .exprtnDt(ServiceTime.toLocal(Instant.now().plusSeconds(30))).build()));
        }

        Instant before = Instant.now();
        TokenResponse issued = service.login(loginRequest(null), CLIENT_IP);
        Instant signedExpiry = realProvider.getExpiration(issued.getRefreshToken()).toInstant();
        assertThat(signedExpiry).isBetween(before.plusMillis(validityMs).minusSeconds(1),
                Instant.now().plusMillis(validityMs));
        ArgumentCaptor<RefreshToken> captured = ArgumentCaptor.forClass(RefreshToken.class);
        verify(refreshTokenRepository).save(captured.capture());
        assertThat(captured.getValue().getExprtnDt()).isEqualTo(ServiceTime.toLocal(signedExpiry));

        String digest = nuri.business.domain.auth.RefreshTokenDigest.of(issued.getRefreshToken());
        given(refreshTokenRepository.findByRfshTkn(digest)).willReturn(Optional.of(captured.getValue()));
        given(refreshTokenRepository.rotateIfCurrent(eq(ESNTL_ID), eq(digest), anyString(), any(), any())).willReturn(1);
        TokenResponse rotated = service.reissue(issued.getRefreshToken(), CLIENT_IP);
        // 같은 초의 회전은 동일 토큰일 수 있다. 이 회귀의 불변식은 절대 만료다.
        assertThat(realProvider.getExpiration(rotated.getRefreshToken()).toInstant()).isEqualTo(signedExpiry);
        assertThat(captured.getValue().getExprtnDt()).isEqualTo(ServiceTime.toLocal(signedExpiry));
    }

    @Nested
    @DisplayName("login")
    class Login {

        @Test
        @DisplayName("인증 이후 세션차수가 달라진 요청은 최신 세션을 덮어쓰지 않는다")
        void rejectsAStaleLoginBeforeIssuingEitherToken() {
            given(authentication.getPrincipal()).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4).build());
            var status = new org.springframework.transaction.support.SimpleTransactionStatus();
            given(transactionManager.getTransaction(any())).willReturn(status);
            given(userRepository.advanceSessionCycleForLogin(eq(ESNTL_ID), eq(4), any())).willReturn(0);

            assertThatThrownBy(() -> authService.login(loginRequest(null), CLIENT_IP))
                    .isInstanceOf(org.springframework.security.authentication.CredentialsExpiredException.class);
            verify(transactionManager).rollback(status);
            verify(refreshTokenRepository, never()).save(any());
            verify(jwtTokenProvider, never()).createRefreshToken(any(), any(), any(), any(Integer.class));
        }

        @Test
        @DisplayName("새 세션을 저장하지 못하면 이전 세션차수도 그대로 둔다")
        void rollsBackCycleWhenRefreshPersistenceFails() {
            given(authentication.getPrincipal()).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4).build());
            var status = new org.springframework.transaction.support.SimpleTransactionStatus();
            given(transactionManager.getTransaction(any())).willReturn(status);
            given(userRepository.advanceSessionCycleForLogin(eq(ESNTL_ID), eq(4), any())).willReturn(1);
            given(jwtTokenProvider.createRefreshToken(eq(ESNTL_ID), any(), any(), eq(5))).willReturn(java.util.UUID.randomUUID().toString());
            var failure = new org.springframework.dao.DataAccessResourceFailureException("unavailable");
            given(refreshTokenRepository.save(any(RefreshToken.class))).willThrow(failure);

            assertThatThrownBy(() -> authService.login(loginRequest(null), CLIENT_IP)).isSameAs(failure);
            verify(transactionManager).rollback(status);
            verify(transactionManager, never()).commit(any());
        }

        @Test
        @DisplayName("로그인 정책 검증이 인증보다 먼저, 그리고 인증 주체를 읽은 뒤 다시 호출된다 (검사 제거를 탐지)")
        void validatesLoginPolicyBeforeAndAfterAuthenticating() {
            authService.login(loginRequest(null), CLIENT_IP);

            // L42 `removed call to validateLoginPolicy` 뮤턴트가 여기서 죽는다.
            // 이 호출이 사라지면 IP·접속시간 제한이 통째로 무력화된다.
            org.mockito.InOrder order = org.mockito.Mockito.inOrder(loginPolicyManageService, authenticationManager);
            order.verify(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);
            order.verify(authenticationManager).authenticate(any());
            order.verify(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);
        }

        /**
         * [2026-11-25] 비밀번호를 대조하는 동안 관리자가 접속 제한을 걸면, 그 변경은 세션차수도 올린다. 인증 주체가 그 뒤에 읽히면 오른
         * 차수로 토큰이 나가 차수 검사까지 통과했다 — 인증 뒤 다시 판정해 토큰을 내지 않는다(MFA 완료 경로와 같은 규칙).
         */
        @Test
        @DisplayName("🔐 인증하는 사이에 걸린 접속 제한은 토큰을 내기 전에 막는다")
        void restrictionCommittedDuringAuthenticationBlocksTokenIssue() {
            org.mockito.BDDMockito.willDoNothing()
                    .willThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.LOGIN_POLICY_LIMITED))
                    .given(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);

            assertThatThrownBy(() -> authService.login(loginRequest(null), CLIENT_IP))
                    .isInstanceOf(LoginRejectedException.class)
                    .satisfies(e -> assertThat(((LoginRejectedException) e).reason()).isEqualTo(LoginFailureReason.POLICY_BLOCKED));

            verify(authenticationManager).authenticate(any());
            verify(refreshTokenRepository, never()).save(any());
            verify(logService).logLogin(LOGIN_ID, CLIENT_IP, "WEB", "Y", "POLICY_BLOCK");
            verify(logService, never()).logLogin(anyString(), anyString(), anyString(), eq("N"), any());
        }

        @org.junit.jupiter.params.ParameterizedTest
        @org.junit.jupiter.params.provider.CsvSource({
                "LOGIN_POLICY_LIMITED, POLICY_BLOCKED, POLICY_BLOCK",
                "LOGIN_POLICY_IP_MISMATCH, POLICY_IP, POLICY_IP",
                "LOGIN_POLICY_TIME_RESTRICTED, POLICY_TIME, POLICY_TIME"})
        @DisplayName("🔐 정책 거부는 인증 실패(401)로 바뀌고, 사유는 감사 기록에만 남으며 인증을 시도하지 않는다 (DIP D2)")
        void policyRejectionBecomesGenericAuthenticationFailure(
                nuri.foundation.core.exception.CommonErrorCode policyCode, LoginFailureReason reason, String auditCode) {
            org.mockito.BDDMockito.willThrow(new BusinessException(policyCode, "허용되지 않은 IP에서의 접속입니다."))
                    .given(loginPolicyManageService).validateLoginPolicy(anyString(), anyString());

            assertThatThrownBy(() -> authService.login(loginRequest(null), CLIENT_IP))
                    .isInstanceOf(LoginRejectedException.class)
                    .isNotInstanceOf(BusinessException.class)
                    .satisfies(e -> assertThat(((LoginRejectedException) e).reason()).isEqualTo(reason))
                    // 응답으로 나가는 문구에 정책 사유가 섞이지 않는다 — 처리기는 예외 타입만 보고 같은 문구를 쓴다.
                    .hasMessageNotContaining("IP에서");

            verify(authenticationManager, never()).authenticate(any());
            verify(refreshTokenRepository, never()).save(any());
            verify(logService).logLogin(LOGIN_ID, CLIENT_IP, "WEB", "Y", auditCode);
        }

        @Test
        @DisplayName("정책 거부가 아닌 검증 오류는 인증 실패로 바꾸지 않고 그대로 던진다")
        void nonPolicyValidationErrorIsNotDisguised() {
            BusinessException invalid = new BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
            org.mockito.BDDMockito.willThrow(invalid)
                    .given(loginPolicyManageService).validateLoginPolicy(anyString(), anyString());

            assertThatThrownBy(() -> authService.login(loginRequest(null), CLIENT_IP)).isSameAs(invalid);
            verify(logService, never()).logLogin(anyString(), anyString(), anyString(), anyString(), any());
        }

        @Test
        @DisplayName("비밀번호 불일치는 같은 예외 객체로 다시 던지고 BAD_CRED 로 실패를 기록한다 (DIP S6 ⑤)")
        void badCredentialsAreRecordedAndRethrownAsIs() {
            var bad = new org.springframework.security.authentication.BadCredentialsException("x");
            given(authenticationManager.authenticate(any())).willThrow(bad);

            // 같은 예외 객체를 그대로 올린다 — 실패 카운터는 provider 가 예외 전에 자기 트랜잭션으로 커밋했다.
            assertThatThrownBy(() -> authService.login(loginRequest(null), CLIENT_IP)).isSameAs(bad);
            verify(logService).logLogin(LOGIN_ID, CLIENT_IP, "WEB", "Y", "BAD_CRED");
            verify(logService, never()).logLogin(anyString(), anyString(), anyString(), eq("N"), any());
        }

        @Test
        @DisplayName("인증앱·복구 코드가 틀린 거부는 그 계정의 OTP_INVALID 로그인 실패로 남기고 같은 예외를 다시 던진다")
        void mfaCodeFailuresAreRecordedAsLoginFailures() {
            var loginRejected = new nuri.business.service.auth.mfa.MfaRejectedException(LOGIN_ID);
            given(mfaService.verifyLogin("challenge", "000000", null, CLIENT_IP)).willThrow(loginRejected);
            var enrollRejected = new nuri.business.service.auth.mfa.MfaRejectedException(LOGIN_ID);
            given(mfaService.confirmEnrollment("enroll", "000000", CLIENT_IP)).willThrow(enrollRejected);

            assertThatThrownBy(() -> authService.verifyMfaLogin("challenge", "000000", null, CLIENT_IP)).isSameAs(loginRejected);
            assertThatThrownBy(() -> authService.confirmMfaEnrollment("enroll", "000000", CLIENT_IP)).isSameAs(enrollRejected);
            verify(logService, times(2)).logLogin(LOGIN_ID, CLIENT_IP, "WEB", "Y", "OTP_INVALID");
        }

        @Test
        @DisplayName("계정을 모르는 MFA 거부(만료·위조 도전)는 로그인 실패로 남기지 않는다")
        void unattributedMfaRejectionsAreNotRecorded() {
            var rejected = new nuri.business.service.auth.mfa.MfaRejectedException();
            given(mfaService.verifyLogin("forged", "000000", null, CLIENT_IP)).willThrow(rejected);

            assertThatThrownBy(() -> authService.verifyMfaLogin("forged", "000000", null, CLIENT_IP)).isSameAs(rejected);
            verify(logService, never()).logLogin(anyString(), anyString(), anyString(), anyString(), any());
        }

        @Test
        @DisplayName("감사 기록의 로그인 ID 는 컬럼 폭(20자)으로 자른다")
        void recordsTruncatedLoginIdOnFailure() {
            given(authenticationManager.authenticate(any()))
                    .willThrow(new org.springframework.security.authentication.BadCredentialsException("x"));
            String longId = "a".repeat(25);

            assertThatThrownBy(() -> authService.login(
                    LoginRequest.builder().userId(longId).password("pw").build(), CLIENT_IP))
                    .isInstanceOf(org.springframework.security.authentication.BadCredentialsException.class);
            verify(logService).logLogin("a".repeat(20), CLIENT_IP, "WEB", "Y", "BAD_CRED");
        }

        @Test
        @DisplayName("정책은 로그인 ID 로 조회한다 — esntlId 로 조회하면 OTP 가 전원 무력화된다")
        void looksUpPolicyByLoginIdNotEsntlId() {
            authService.login(loginRequest(null), CLIENT_IP);

            ArgumentCaptor<String> key = ArgumentCaptor.forClass(String.class);
            verify(loginPolicyRepository).findById(key.capture());
            // 과거 버그의 회귀 탐지기: esntlId 로 키잉하면 정책이 항상 empty 가 되어
            // otpUseYn='Y' 인 계정도 OTP 없이 통과했다.
            assertThat(key.getValue()).isEqualTo(LOGIN_ID);
        }

        @Test
        @DisplayName("MFA 필수 계정은 비밀번호 뒤 정상 토큰 대신 제한 도전을 받는다")
        void returnsRestrictedChallengeBeforeMfa() {
            given(loginPolicyRepository.findById(LOGIN_ID)).willReturn(Optional.of(otpEnabledPolicy()));
            given(mfaService.beginLogin(any(), eq(true))).willReturn(new nuri.business.service.auth.mfa.MfaResults.Challenge(
                    "MFA_REQUIRED", "restricted-proof", Instant.now().plusSeconds(300)));
            TokenResponse response = authService.login(loginRequest(null), CLIENT_IP);
            assertThat(response.getAuthenticationStage()).isEqualTo("MFA_REQUIRED");
            assertThat(response.getMfaChallenge()).isEqualTo("restricted-proof");
            assertThat(response.getAccessToken()).isNull();
            assertThat(response.getRefreshToken()).isNull();
            assertThat(response.getPermissions()).isEmpty();
            verify(refreshTokenRepository, never()).save(any());
            verify(logService, never()).logLogin(anyString(), anyString(), anyString(), eq("N"), any());
        }

        @Test
        @DisplayName("legacy inline OTP를 보내도 새 MFA 도전을 생략하지 못한다")
        void inlineOtpCannotSkipChallenge() {
            given(loginPolicyRepository.findById(LOGIN_ID)).willReturn(Optional.of(otpEnabledPolicy()));
            given(mfaService.beginLogin(any(), eq(true))).willReturn(new nuri.business.service.auth.mfa.MfaResults.Challenge(
                    "MFA_REQUIRED", "restricted-proof", Instant.now().plusSeconds(300)));
            TokenResponse response = authService.login(loginRequest(654321), CLIENT_IP);
            assertThat(response.getAuthenticationStage()).isEqualTo("MFA_REQUIRED");
            assertThat(response.getAccessToken()).isNull();
            verify(mfaService).beginLogin(same((CustomUserDetails) authentication.getPrincipal()), eq(true));
            verify(refreshTokenRepository, never()).save(any());
        }

        @Test
        @DisplayName("MFA 준비 중 최신 사용자/자격 재검증 실패는 정상 토큰을 발급하지 않는다")
        void rejectsChangedCredentialsBeforeIssuance() {
            given(mfaService.beginLogin(any(), eq(false))).willThrow(new nuri.business.service.auth.mfa.MfaRejectedException());
            assertThatThrownBy(() -> authService.login(loginRequest(111111), CLIENT_IP))
                    .isInstanceOf(nuri.business.service.auth.mfa.MfaRejectedException.class);
            verify(refreshTokenRepository, never()).save(any());
        }

        @Test
        @DisplayName("legacy OTP 정책은 새 등록 확인이 끝날 때까지 등록용 도전만 발급한다")
        void legacyPolicyRequiresConfirmedEnrollment() {
            given(loginPolicyRepository.findById(LOGIN_ID)).willReturn(Optional.of(otpEnabledPolicy()));
            given(mfaService.beginLogin(any(), eq(true))).willReturn(new nuri.business.service.auth.mfa.MfaResults.Challenge(
                    "ENROLLMENT_REQUIRED", "registration-proof", Instant.now().plusSeconds(300)));
            TokenResponse response = authService.login(loginRequest(654321), CLIENT_IP);
            assertThat(response.getAuthenticationStage()).isEqualTo("ENROLLMENT_REQUIRED");
            assertThat(response.getAccessToken()).isNull();
            verify(refreshTokenRepository, never()).save(any());
        }

        @Test
        @DisplayName("legacy OTP 플래그 N이 새 ACTIVE 자격의 도전을 끄지 못한다")
        void disabledLegacyFlagDoesNotDisableMfa() {
            given(loginPolicyRepository.findById(LOGIN_ID))
                    .willReturn(Optional.of(LoginPolicy.create(LOGIN_ID, null, "Y", "N", null, null, "N")));
            given(mfaService.beginLogin(any(), eq(false))).willReturn(new nuri.business.service.auth.mfa.MfaResults.Challenge(
                    "MFA_REQUIRED", "active-credential-proof", Instant.now().plusSeconds(300)));
            assertThat(authService.login(loginRequest(null), CLIENT_IP).getAuthenticationStage()).isEqualTo("MFA_REQUIRED");
            verify(mfaService).beginLogin(same((CustomUserDetails) authentication.getPrincipal()), eq(false));
            verify(refreshTokenRepository, never()).save(any());
        }

        @Test
        @DisplayName("신규 로그인은 RefreshToken 을 생성하고 발급된 JWT의 절대 만료를 저장한다")
        void createsRefreshTokenOnFirstLogin() {
            authService.login(loginRequest(null), CLIENT_IP);

            ArgumentCaptor<RefreshToken> saved = ArgumentCaptor.forClass(RefreshToken.class);
            verify(refreshTokenRepository).save(saved.capture());
            RefreshToken rt = saved.getValue();
            // L87 `replaced return value with null` 뮤턴트는 여기서 NPE 로 죽는다.
            assertThat(rt).isNotNull();
            assertThat(rt.getUserId()).isEqualTo(ESNTL_ID);
            // 원문이 아니라 해시를 저장한다(DIP D7) — DB 를 읽은 사람이 저장값으로 재발급할 수 없다.
            assertThat(rt.getRfshTkn()).isEqualTo(nuri.business.domain.auth.RefreshTokenDigest.of("refresh-token")).isNotEqualTo("refresh-token");
            assertThat(rt.getExprtnDt()).isEqualTo(ServiceTime.toLocal(jwtTokenProvider.getExpiration("refresh-token").toInstant()));
        }

        @Test
        @DisplayName("재로그인은 기존 RefreshToken 을 회전해 저장한다 (행 중복 생성 아님)")
        void rotatesExistingRefreshTokenOnRelogin() {
            RefreshToken existing = RefreshToken.builder()
                    .userId(ESNTL_ID).rfshTkn("old-token")
                    .exprtnDt(ServiceTime.toLocal(Instant.now().plus(Duration.ofDays(1)))).build();
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.of(existing));

            authService.login(loginRequest(null), CLIENT_IP);

            ArgumentCaptor<RefreshToken> saved = ArgumentCaptor.forClass(RefreshToken.class);
            verify(refreshTokenRepository).save(saved.capture());
            // L84 `removed call to updateToken` 뮤턴트가 여기서 죽는다 — 값이 갱신돼야 한다.
            assertThat(saved.getValue()).isSameAs(existing);
            assertThat(existing.getRfshTkn()).isEqualTo(nuri.business.domain.auth.RefreshTokenDigest.of("refresh-token"));
        }

        @Test
        @DisplayName("같은 계정의 다른 로그인이 같은 순간 행을 먼저 만들면 그 행을 이 로그인의 토큰으로 고친다 — 키 충돌로 로그인이 실패하지 않는다")
        void concurrentFirstLoginUpdatesTheRowThatWon() {
            RefreshToken winner = RefreshToken.builder()
                    .userId(ESNTL_ID).rfshTkn("other-login")
                    .exprtnDt(ServiceTime.toLocal(Instant.now().plus(Duration.ofDays(7)))).build();
            // 조회 때는 없었고(둘 다 새 행을 만든다), 저장에서 진 뒤 다시 읽으면 이긴 쪽의 행이 있다.
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.empty()).willReturn(Optional.of(winner));
            given(refreshTokenRepository.save(any(RefreshToken.class)))
                    .willThrow(new org.springframework.dao.DataIntegrityViolationException("pk_tb_rfsh_tkn"))
                    .willAnswer(invocation -> invocation.getArgument(0));

            assertThat(authService.login(loginRequest(null), CLIENT_IP).getAccessToken()).isEqualTo("access-token");

            ArgumentCaptor<RefreshToken> saved = ArgumentCaptor.forClass(RefreshToken.class);
            verify(refreshTokenRepository, org.mockito.Mockito.times(2)).save(saved.capture());
            assertThat(saved.getAllValues().get(1)).isSameAs(winner);
            assertThat(winner.getRfshTkn()).isEqualTo(nuri.business.domain.auth.RefreshTokenDigest.of("refresh-token"));
        }

        @Test
        @DisplayName("로그인 성공은 감사 로그를 남긴다 — tb_login_log 는 비어 있으면 안 된다")
        void writesLoginAuditRecord() {
            authService.login(loginRequest(null), CLIENT_IP);

            // L98 `removed call to logLogin` 뮤턴트가 여기서 죽는다.
            // 이 호출이 사라지면 법정 감사기록이 영구히 0건이 된다(W1-E2 이전 상태로 회귀).
            verify(logService, times(1)).logLogin(LOGIN_ID, CLIENT_IP, "WEB", "N", null);
        }

        @Test
        @DisplayName("로그인은 공통 principal의 그룹·기능 권한·버전을 변환 없이 반환한다")
        void returnsCanonicalAuthorization() {
            TokenResponse res = authService.login(loginRequest(null), CLIENT_IP);
            assertThat(res.getRole()).isEqualTo("ROLE_ADMIN");
            assertThat(res.getGroups()).containsExactly("CONTENT", "ROLE_ADMIN");
            assertThat(res.getPermissions()).containsExactly("CONTENT_EDIT");
            assertThat(res.getAuthorizationVersion()).isEqualTo("v1");
        }

        @Test
        @DisplayName("활성 계정에 배정이 없으면 로그인은 가능하되 권한을 보충하지 않는다")
        void emptyAssignmentsNeverFallBackToRoleUser() {
            var current = CustomUserDetails.builder().userId(LOGIN_ID).esntlId(ESNTL_ID)
                    .enabled(true).authorizationVersion("empty-v2").build();
            given(authentication.getPrincipal()).willReturn(current);
            TokenResponse response = authService.login(loginRequest(null), CLIENT_IP);
            assertThat(response.getRole()).isNull();
            assertThat(response.getGroups()).isEmpty();
            assertThat(response.getPermissions()).isEmpty();
            assertThat(response.getAuthorizationVersion()).isEqualTo("empty-v2");
            verify(jwtTokenProvider).createAccessToken(ESNTL_ID, null);
        }

        @Test
        @DisplayName("토큰은 esntlId 로 발급된다 — 로그인 ID 로 발급하면 정체성 경계가 무너진다")
        void issuesTokensForEsntlIdNotLoginId() {
            authService.login(loginRequest(null), CLIENT_IP);

            verify(jwtTokenProvider).createAccessToken(ESNTL_ID, "ROLE_ADMIN");
            verify(jwtTokenProvider).createRefreshToken(ESNTL_ID);
        }
    }

    @Nested
    @DisplayName("reissue")
    class Reissue {

        @Test
        @DisplayName("null 이거나 리프레시가 아닌 토큰은 거부한다 (액세스 토큰 제시 차단)")
        void rejectsNullOrNonRefreshToken() {
            assertThatThrownBy(() -> authService.reissue(null, CLIENT_IP)).isInstanceOf(BusinessException.class);

            given(jwtTokenProvider.validateRefreshToken("access-token")).willReturn(false);
            assertThatThrownBy(() -> authService.reissue("access-token", CLIENT_IP))
                    .isInstanceOf(BusinessException.class);

            verify(refreshTokenRepository, never()).findByRfshTkn(anyString());
        }

        @Test
        @DisplayName("DB 에 없는 토큰은 거부한다")
        void rejectsUnknownToken() {
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(anyString())).willReturn(Optional.empty());

            // L113 `replaced return value with null` — orElseThrow 람다가 검증된 적이 없었다.
            assertThatThrownBy(() -> authService.reissue("unknown", CLIENT_IP))
                    .isInstanceOf(BusinessException.class);
        }

        /** 저장된 행 = 같은 계열의 다음(회전된) 토큰. 회전 시각은 지금에서 {@code sinceRotation} 전이다. */
        private RefreshToken rotatedRow(Instant familyExpiry, Duration sinceRotation) {
            RefreshToken row = RefreshToken.builder().userId(ESNTL_ID).rfshTkn("current-digest")
                    .exprtnDt(ServiceTime.toLocal(familyExpiry)).build();
            org.springframework.test.util.ReflectionTestUtils.setField(row, "mdfcnDt", ServiceTime.now().minus(sinceRotation));
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.of(row));
            return row;
        }

        /** 서명은 유효하지만 저장돼 있지 않은 토큰(이미 회전된 옛 토큰)을 제시한다. */
        private void presentRotatedOut(String token, Instant tokenExpiry, int tokenCycle, int currentCycle) {
            given(jwtTokenProvider.validateRefreshToken(token)).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of(token))).willReturn(Optional.empty());
            given(jwtTokenProvider.getUserId(token)).willReturn(ESNTL_ID);
            given(jwtTokenProvider.getExpiration(token)).willReturn(Date.from(tokenExpiry));
            given(jwtTokenProvider.getSessionCycle(token)).willReturn(tokenCycle);
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(currentCycle).build());
            given(userRepository.findByEsntlId(ESNTL_ID)).willReturn(Optional.of(
                    nuri.business.domain.user.entity.User.builder()
                            .esntlId(ESNTL_ID).userId(LOGIN_ID).userNm("테스트").pswd("x").lckYn("N").build()));
        }

        private static Instant familyExpiry() {
            return Instant.now().plus(Duration.ofDays(3)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        }

        private nuri.business.domain.user.entity.User unlockedUserAtCycle(int cycle) {
            nuri.business.domain.user.entity.User user = nuri.business.domain.user.entity.User.builder()
                    .esntlId(ESNTL_ID).userId(LOGIN_ID).userNm("테스트").pswd("x").lckYn("N").build();
            org.springframework.test.util.ReflectionTestUtils.setField(
                    user, "ssnCycl", java.math.BigInteger.valueOf(cycle));
            return user;
        }

        @Test
        @DisplayName("🔐 회전으로 바뀐 토큰이 유예 뒤에 다시 오면 단일 독립 트랜잭션에서 사용자 행을 잠근 뒤 토큰 삭제·세션차수 증가·폐기 시각 기록을 원자적으로 수행한다")
        void replayOfRotatedTokenAfterGraceRevokesTheFamily() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));
            presentRotatedOut("stolen", expiry, 4, 4);
            given(userRepository.findByEsntlIdForUpdate(ESNTL_ID)).willReturn(Optional.of(unlockedUserAtCycle(4)));
            given(refreshTokenRepository.deleteIfCurrentInCurrentTransaction(ESNTL_ID, "current-digest")).willReturn(1);
            given(userRepository.advanceSessionCycleIfCurrentInCurrentTransaction(
                    eq(ESNTL_ID), eq(4), any(java.time.LocalDateTime.class))).willReturn(1);

            assertThatThrownBy(() -> authService.reissue("stolen", CLIENT_IP)).isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            // 로그인·로그아웃과 같은 User 잠금 → 토큰 삭제 → 차수/폐기 시각 갱신 순서를 유지한다.
            var order = org.mockito.Mockito.inOrder(userRepository, refreshTokenRepository);
            order.verify(userRepository).findByEsntlIdForUpdate(ESNTL_ID);
            order.verify(refreshTokenRepository).deleteIfCurrentInCurrentTransaction(ESNTL_ID, "current-digest");
            order.verify(userRepository).advanceSessionCycleIfCurrentInCurrentTransaction(
                    eq(ESNTL_ID), eq(4), any(java.time.LocalDateTime.class));
            verify(logService).logLogin(LOGIN_ID, CLIENT_IP, "WEB", "Y", "RFSH_REUSE");
            verify(refreshTokenRepository, never()).rotateIfCurrent(any(), any(), any(), any(), any());
        }

        @Test
        @DisplayName("회전 직후(유예 안)의 옛 토큰은 여러 탭의 동시 재발급으로 보고 거부만 한다 — 세션을 끊지 않는다")
        void replayWithinGraceIsTreatedAsConcurrentReissue() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofSeconds(10));
            presentRotatedOut("other-tab", expiry, 4, 4);

            assertThatThrownBy(() -> authService.reissue("other-tab", CLIENT_IP)).isInstanceOf(BusinessException.class);

            verify(userRepository, never()).advanceSessionCycleIfCurrentInCurrentTransaction(
                    anyString(), org.mockito.ArgumentMatchers.anyInt(), any(java.time.LocalDateTime.class));
            verify(refreshTokenRepository, never()).deleteIfCurrentInCurrentTransaction(anyString(), anyString());
        }

        @Test
        @DisplayName("다른 로그인으로 밀려난 이전 차수 토큰은 SESSION_REPLACED(A010) 를, 같은 만료의 폐기된 차수 토큰은 INVALID_TOKEN(A002) 을 돌려주며 새 세션을 끊지 않는다")
        void tokensOutsideTheCurrentFamilyDoNotRevoke() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));
            presentRotatedOut("previous-login", expiry.minus(Duration.ofDays(1)), 3, 4);
            presentRotatedOut("revoked-session", expiry, 3, 4);

            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.SESSION_REPLACED);
            assertThatThrownBy(() -> authService.reissue("revoked-session", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            verify(userRepository, never()).advanceSessionCycleIfCurrentInCurrentTransaction(
                    anyString(), org.mockito.ArgumentMatchers.anyInt(), any(java.time.LocalDateTime.class));
            verify(refreshTokenRepository, never()).deleteIfCurrentInCurrentTransaction(anyString(), anyString());
        }

        @Test
        @DisplayName("유예 시간 안에 다른 로그인이 세션차수를 올려 토큰을 대체한 경우에도 SESSION_REPLACED 로 구분하고 새 세션을 끊지 않는다")
        void replacedTokenWithinGraceStillReportsSessionReplacedWithoutRevoking() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofSeconds(10));
            presentRotatedOut("previous-login", expiry.minus(Duration.ofMinutes(5)), 3, 4);

            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.SESSION_REPLACED);

            verify(userRepository, never()).advanceSessionCycleIfCurrentInCurrentTransaction(
                    anyString(), org.mockito.ArgumentMatchers.anyInt(), any(java.time.LocalDateTime.class));
            verify(refreshTokenRepository, never()).deleteIfCurrentInCurrentTransaction(anyString(), anyString());
        }

        @Test
        @DisplayName("동일 차수에서 만료만 다른 비정상 토큰이나 범위 밖 차수(음수·미래) 토큰은 SESSION_REPLACED 대신 INVALID_TOKEN 을 반환한다")
        void sameCycleOrOutOfRangeCycleNeverReportsSessionReplaced() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));

            presentRotatedOut("same-cycle-diff-exp", expiry.minus(Duration.ofMinutes(5)), 4, 4);
            assertThatThrownBy(() -> authService.reissue("same-cycle-diff-exp", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            presentRotatedOut("future-cycle", expiry.minus(Duration.ofMinutes(5)), 5, 4);
            assertThatThrownBy(() -> authService.reissue("future-cycle", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            presentRotatedOut("negative-cycle", expiry.minus(Duration.ofMinutes(5)), -1, 4);
            assertThatThrownBy(() -> authService.reissue("negative-cycle", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            verify(userRepository, never()).advanceSessionCycleIfCurrentInCurrentTransaction(
                    anyString(), org.mockito.ArgumentMatchers.anyInt(), any(java.time.LocalDateTime.class));
            verify(refreshTokenRepository, never()).deleteIfCurrentInCurrentTransaction(anyString(), anyString());
        }

        @Test
        @DisplayName("다른 로그인으로 대체됐더라도 계정이 비활성·잠금·임시 비밀번호 상태면 INVALID_TOKEN 으로 거부한다")
        void replacedTokenWithDisabledOrLockedAccountReportsInvalidToken() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));
            presentRotatedOut("previous-login", expiry.minus(Duration.ofDays(1)), 3, 4);

            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(false).lockAt("N").sessionCycle(4).build());
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("Y").sessionCycle(4).build());
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4)
                    .passwordChangeRequired(true).build());
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            // JpaUserAuthAdapter 가 lockAt='N' 을 고정하더라도 저장 행이 실제 잠금(미만료)이면 INVALID_TOKEN 이다.
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4).build());
            given(userRepository.findByEsntlId(ESNTL_ID)).willReturn(Optional.of(
                    nuri.business.domain.user.entity.User.builder()
                            .esntlId(ESNTL_ID).userId(LOGIN_ID).userNm("테스트").pswd("x")
                            .lckYn("Y").lckLastPnttm(ServiceTime.now()).build()));
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            // 저장 행의 잠금이 이미 만료됐으면 A010(SESSION_REPLACED) 을 유지한다.
            given(userRepository.findByEsntlId(ESNTL_ID)).willReturn(Optional.of(
                    nuri.business.domain.user.entity.User.builder()
                            .esntlId(ESNTL_ID).userId(LOGIN_ID).userNm("테스트").pswd("x")
                            .lckYn("Y").lckLastPnttm(ServiceTime.now().minusMinutes(30)).build()));
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.SESSION_REPLACED);
        }

        @Test
        @DisplayName("로그아웃·강제 로그아웃·비밀번호 변경 이전(또는 같은 초) 발급 토큰은 재로그인 뒤에도 INVALID_TOKEN 이고, 그 이후 발급된 토큰만 SESSION_REPLACED 다")
        void replacedTokenRespectsLogoutAndCredentialCutoffs() {
            Instant expiry = familyExpiry();
            Instant cutoff = Instant.now().minus(Duration.ofMinutes(5)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
            rotatedRow(expiry, Duration.ofMinutes(1));
            presentRotatedOut("previous-login", expiry.minus(Duration.ofDays(1)), 3, 4);

            given(jwtTokenProvider.getIssuedAt("previous-login")).willReturn(Date.from(cutoff));
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4)
                    .lastLogoutAt(cutoff).build());
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4)
                    .credentialsChangedAt(cutoff).build());
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            given(jwtTokenProvider.getIssuedAt("previous-login")).willReturn(null);
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            given(jwtTokenProvider.getIssuedAt("previous-login")).willReturn(Date.from(cutoff.plusSeconds(1)));
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4)
                    .lastLogoutAt(cutoff).credentialsChangedAt(cutoff).build());
            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.SESSION_REPLACED);
        }

        @Test
        @DisplayName("로그인 정책 거부 상태면 이전 차수 토큰을 SESSION_REPLACED 대신 INVALID_TOKEN 으로 거부한다")
        void replacedTokenRejectedByLoginPolicyReportsInvalidToken() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));
            presentRotatedOut("previous-login", expiry.minus(Duration.ofDays(1)), 3, 4);
            org.mockito.BDDMockito.willThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.LOGIN_POLICY_LIMITED))
                    .given(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);

            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);
        }

        @Test
        @DisplayName("저장된 새 로그인 토큰 행도 이미 만료됐으면 SESSION_REPLACED 대신 INVALID_TOKEN 으로 거부한다")
        void replacedTokenWithExpiredStoredRowReportsInvalidToken() {
            Instant past = Instant.now().minus(Duration.ofMinutes(1)).truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
            rotatedRow(past, Duration.ofMinutes(5));
            presentRotatedOut("previous-login", past.minus(Duration.ofDays(1)), 3, 4);

            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);
        }

        @Test
        @DisplayName("MFA 자격 버전이 바뀐 뒤 이전 토큰이 오면 SESSION_REPLACED 대신 INVALID_TOKEN 으로 거부한다")
        void replacedTokenWithMfaVersionMismatchReportsInvalidToken() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));
            presentRotatedOut("previous-login", expiry.minus(Duration.ofDays(1)), 3, 4);
            given(jwtTokenProvider.getMfaEvidence("previous-login"))
                    .willReturn(new nuri.foundation.security.mfa.MfaSessionEvidence("mfa-v1", Instant.now().minus(Duration.ofHours(1))));
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4)
                    .mfaCredentialVersion("mfa-v2").build());

            assertThatThrownBy(() -> authService.reissue("previous-login", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);
        }

        @Test
        @DisplayName("계정이 잠기거나 비활성 상태여도 같은 계열의 회전 토큰 재사용은 기존대로 세션을 폐기한다")
        void replayOfRotatedTokenStillRevokesWhenAccountIsDisabledOrLocked() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));
            presentRotatedOut("stolen", expiry, 4, 4);
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(false).lockAt("Y").sessionCycle(4).build());
            given(userRepository.findByEsntlIdForUpdate(ESNTL_ID)).willReturn(Optional.of(unlockedUserAtCycle(4)));
            given(refreshTokenRepository.deleteIfCurrentInCurrentTransaction(ESNTL_ID, "current-digest")).willReturn(1);
            given(userRepository.advanceSessionCycleIfCurrentInCurrentTransaction(
                    eq(ESNTL_ID), eq(4), any(java.time.LocalDateTime.class))).willReturn(1);

            assertThatThrownBy(() -> authService.reissue("stolen", CLIENT_IP))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN);

            verify(refreshTokenRepository).deleteIfCurrentInCurrentTransaction(ESNTL_ID, "current-digest");
            verify(userRepository).advanceSessionCycleIfCurrentInCurrentTransaction(
                    eq(ESNTL_ID), eq(4), any(java.time.LocalDateTime.class));
        }

        @Test
        @DisplayName("판정한 저장 행이 그 사이 바뀌었거나 사용자 차수가 이미 올라갔으면(동시 재로그인) 삭제·폐기를 건너뛰고 새 세션을 보존한다")
        void replayDoesNotRevokeWhenTheJudgedRowWasReplacedMeanwhile() {
            Instant expiry = familyExpiry();
            rotatedRow(expiry, Duration.ofMinutes(5));
            presentRotatedOut("stolen", expiry, 4, 4);
            // 판정 뒤 새 로그인이 행을 다른 해시로 바꿨거나, 동시에 온 같은 재사용이 먼저 지웠다.
            given(userRepository.findByEsntlIdForUpdate(ESNTL_ID)).willReturn(Optional.of(unlockedUserAtCycle(4)));
            given(refreshTokenRepository.deleteIfCurrentInCurrentTransaction(ESNTL_ID, "current-digest")).willReturn(0);

            assertThatThrownBy(() -> authService.reissue("stolen", CLIENT_IP)).isInstanceOf(BusinessException.class);

            verify(userRepository, never()).advanceSessionCycleIfCurrentInCurrentTransaction(
                    anyString(), org.mockito.ArgumentMatchers.anyInt(), any(java.time.LocalDateTime.class));
            verify(logService, never()).logLogin(any(), any(), any(), any(), eq("RFSH_REUSE"));

            // 사용자 행 잠금 획득 시 이미 차수가 5로 올라가 있으면 토큰 삭제 자체를 실행하지 않는다.
            org.mockito.Mockito.reset(refreshTokenRepository);
            rotatedRow(expiry, Duration.ofMinutes(5));
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("stolen")))
                    .willReturn(Optional.empty());
            given(userRepository.findByEsntlIdForUpdate(ESNTL_ID)).willReturn(Optional.of(unlockedUserAtCycle(5)));

            assertThatThrownBy(() -> authService.reissue("stolen", CLIENT_IP)).isInstanceOf(BusinessException.class);

            verify(refreshTokenRepository, never()).deleteIfCurrentInCurrentTransaction(anyString(), anyString());
            verify(logService, never()).logLogin(any(), any(), any(), any(), eq("RFSH_REUSE"));
        }

        @Test
        @DisplayName("만료된 토큰은 삭제하고 거부한다")
        void deletesAndRejectsExpiredToken() {
            RefreshToken expired = RefreshToken.builder()
                    .userId(ESNTL_ID).rfshTkn("expired")
                    .exprtnDt(ServiceTime.toLocal(Instant.now().minus(Duration.ofMinutes(1)))).build();
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("expired"))).willReturn(Optional.of(expired));

            assertThatThrownBy(() -> authService.reissue("expired", CLIENT_IP)).isInstanceOf(BusinessException.class);

            // 삭제는 바깥 트랜잭션과 분리돼야 한다 — 같은 트랜잭션이면 위 예외의 롤백이 삭제를 되돌린다.
            verify(refreshTokenRepository).deleteIfCurrent(ESNTL_ID, nuri.business.domain.auth.RefreshTokenDigest.of("expired"));
            verify(refreshTokenRepository, never()).rotateIfCurrent(any(), any(), any(), any(), any());
        }

        @Test
        @DisplayName("재발급은 리프레시 토큰을 회전한다 — 회전 제거는 탈취 창을 7일로 되돌린다")
        void rotatesRefreshTokenOnReissue() {
            RefreshToken stored = storedToken();
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("old"))).willReturn(Optional.of(stored));
            given(userRepository.findById(ESNTL_ID)).willReturn(Optional.empty());
            given(jwtTokenProvider.createRefreshToken(anyString(), any(Date.class))).willReturn("rotated");
            given(refreshTokenRepository.rotateIfCurrent(eq(ESNTL_ID), eq(nuri.business.domain.auth.RefreshTokenDigest.of("old")), eq(nuri.business.domain.auth.RefreshTokenDigest.of("rotated")), any(), any()))
                    .willReturn(1);

            TokenResponse res = authService.reissue("old", CLIENT_IP);

            // 회전이 사라지면 같은 토큰이 계속 유효해 W1-06 이전 상태로 회귀한다.
            // 회전은 **제시된 토큰이 아직 저장값일 때만** 일어나야 하므로 그 조건까지 함께 고정한다
            // — 조건 없이 덮어쓰면 동시 재발급이 둘 다 성공하고 진 쪽은 무효한 토큰을 받는다(2026-09-16).
            verify(refreshTokenRepository).rotateIfCurrent(eq(ESNTL_ID), eq(nuri.business.domain.auth.RefreshTokenDigest.of("old")), eq(nuri.business.domain.auth.RefreshTokenDigest.of("rotated")), any(), any());
            assertThat(res.getRefreshToken()).isEqualTo("rotated");
            // 재발급도 로그인 정책을 로그인 ID·요청 IP 로 다시 본다(DIP S6 ②).
            verify(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);
        }

        @Test
        @DisplayName("🔐 새로 건 로그인 정책이 재발급을 막고 저장된 토큰을 지운다 — 회전하지 않는다 (DIP S6 ②)")
        void loginPolicyBlocksReissueAndEndsSession() {
            RefreshToken stored = storedToken();
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("old"))).willReturn(Optional.of(stored));
            org.mockito.BDDMockito.willThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.LOGIN_POLICY_IP_MISMATCH,
                            "허용되지 않은 IP에서의 접속입니다."))
                    .given(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, "10.9.9.9");

            assertThatThrownBy(() -> authService.reissue("old", "10.9.9.9"))
                    .isInstanceOf(BusinessException.class)
                    .satisfies(e -> assertThat(((BusinessException) e).getErrorCode())
                            .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_TOKEN));

            verify(refreshTokenRepository).deleteIfCurrent(ESNTL_ID, nuri.business.domain.auth.RefreshTokenDigest.of("old"));
            verify(refreshTokenRepository, never()).rotateIfCurrent(any(), any(), any(), any(), any());
            verify(jwtTokenProvider, never()).createAccessToken(anyString(), nullable(String.class));
        }

        @Test
        @DisplayName("재발급에서 정책 거부가 아닌 오류는 그대로 던지고 토큰을 지우지 않는다")
        void nonPolicyErrorDuringReissueIsNotConvertedToSessionEnd() {
            RefreshToken stored = storedToken();
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("old"))).willReturn(Optional.of(stored));
            BusinessException invalid = new BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
            org.mockito.BDDMockito.willThrow(invalid)
                    .given(loginPolicyManageService).validateLoginPolicy(anyString(), any());

            assertThatThrownBy(() -> authService.reissue("old", CLIENT_IP)).isSameAs(invalid);
            verify(refreshTokenRepository, never()).deleteIfCurrent(any(), any());
        }

        @Test
        @DisplayName("다른 요청이 먼저 회전을 마쳤으면 거부한다 — 무효한 토큰을 발급하지 않는다")
        void rejectsWhenAnotherRequestAlreadyRotated() {
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("old"))).willReturn(Optional.of(storedToken()));
            given(jwtTokenProvider.createRefreshToken(anyString(), any(Date.class))).willReturn("rotated");
            // 0 행 = 조회와 갱신 사이에 다른 재발급이 회전을 마쳤다.
            given(refreshTokenRepository.rotateIfCurrent(anyString(), anyString(), anyString(), any(), any()))
                    .willReturn(0);

            // 여기서 성공을 돌려주면 서버가 **저장하지 않은** 리프레시 토큰을 클라이언트에 준다.
            assertThatThrownBy(() -> authService.reissue("old", CLIENT_IP)).isInstanceOf(BusinessException.class);
        }

        @Test
        @DisplayName("회전해도 절대만료는 연장되지 않는다 (슬라이딩 세션 금지)")
        void preservesAbsoluteExpiryAcrossRotation() {
            RefreshToken stored = storedToken();
            Instant originalExpiry = ServiceTime.toInstant(stored.getExprtnDt());
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("old"))).willReturn(Optional.of(stored));
            given(userRepository.findById(ESNTL_ID)).willReturn(Optional.empty());
            given(jwtTokenProvider.createRefreshToken(anyString(), any(Date.class))).willReturn("rotated");
            given(refreshTokenRepository.rotateIfCurrent(anyString(), anyString(), anyString(), any(), any()))
                    .willReturn(1);

            authService.reissue("old", CLIENT_IP);

            // 회전마다 7일을 새로 주면 탈취 토큰이 무기한 연장된다 — 회전의 목적이 사라진다.
            // 조회 엔티티는 직접 수정하지 않는다. CAS에서 JWT 상한까지 단축한 만료를 함께 저장하며
            // 실제 저장값은 RefreshTokenRotationConcurrencyIntegrationTest가 실 DB로 확인한다.
            assertThat(stored.getExprtnDt()).isEqualTo(ServiceTime.toLocal(originalExpiry));
            ArgumentCaptor<Date> expiry = ArgumentCaptor.forClass(Date.class);
            verify(jwtTokenProvider).createRefreshToken(eq(ESNTL_ID), expiry.capture());
            assertThat(expiry.getValue()).isEqualTo(Date.from(originalExpiry.truncatedTo(java.time.temporal.ChronoUnit.SECONDS)));
        }

        @Test
        @DisplayName("로그인과 refresh는 같은 권한 원본을 사용하며 회수된 권한은 재발급에 남지 않는다")
        void refreshUsesCurrentAuthorizationWithoutRoleFallback() {
            TokenResponse login = authService.login(loginRequest(null), CLIENT_IP);
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            given(jwtTokenProvider.createRefreshToken(anyString(), any(Date.class))).willReturn("rotated");
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("old"))).willReturn(Optional.of(storedToken()));
            given(refreshTokenRepository.rotateIfCurrent(anyString(), anyString(), anyString(), any(), any()))
                    .willReturn(1);
            TokenResponse first = authService.reissue("old", CLIENT_IP);
            assertThat(first.getGroups()).isEqualTo(login.getGroups());
            assertThat(first.getPermissions()).isEqualTo(login.getPermissions());
            assertThat(first.getAuthorizationVersion()).isEqualTo(login.getAuthorizationVersion());

            given(userDetailsService.loadUserByUsername(ESNTL_ID))
                    .willReturn(principal(List.of(), List.of(), "v2", true, "N"));
            TokenResponse revoked = authService.reissue("old", CLIENT_IP);
            assertThat(revoked.getGroups()).isEmpty();
            assertThat(revoked.getPermissions()).isEmpty();
            assertThat(revoked.getAuthorizationVersion()).isEqualTo("v2");
            verify(userDetailsService, times(2)).loadUserByUsername(ESNTL_ID);
        }

        @Test
        void disabledLockedOrDeletedAccountCannotRefreshOrRotate() {
            given(jwtTokenProvider.validateRefreshToken(anyString())).willReturn(true);
            RefreshToken stored = storedToken();
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("old"))).willReturn(Optional.of(stored));
            given(userDetailsService.loadUserByUsername(ESNTL_ID))
                    .willReturn(principal(List.of("ROLE_ADMIN"), List.of("CONTENT_EDIT"), "v2", false, "N"));
            assertThatThrownBy(() -> authService.reissue("old", CLIENT_IP)).isInstanceOf(DisabledException.class);
            given(userDetailsService.loadUserByUsername(ESNTL_ID))
                    .willReturn(principal(List.of("ROLE_ADMIN"), List.of("CONTENT_EDIT"), "v3", true, "Y"));
            assertThatThrownBy(() -> authService.reissue("old", CLIENT_IP)).isInstanceOf(LockedException.class);
            given(userDetailsService.loadUserByUsername(ESNTL_ID))
                    .willThrow(new UsernameNotFoundException("Account unavailable"));
            assertThatThrownBy(() -> authService.reissue("old", CLIENT_IP)).isInstanceOf(UsernameNotFoundException.class);
            assertThat(stored.getRfshTkn()).isEqualTo("old");
            verify(jwtTokenProvider, never()).createAccessToken(anyString(), nullable(String.class));
            verify(refreshTokenRepository, never()).rotateIfCurrent(any(), any(), any(), any(), any());
        }
    }

    @Nested
    @DisplayName("logout")
    class Logout {

        @Test
        @DisplayName("로그아웃 뒤 이전 차수 토큰은 발급 초와 관계없이 거부하고 새 차수 토큰은 허용한다")
        void logoutRevokesTokensWithoutAnIssuedAtRoundingWindow() {
            var cycle = new java.util.concurrent.atomic.AtomicInteger(3);
            var cutoff = new java.util.concurrent.atomic.AtomicReference<Instant>();
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willAnswer(ignored ->
                    CustomUserDetails.builder().esntlId(ESNTL_ID).enabled(true).lockAt("N")
                            .sessionCycle(cycle.get()).lastLogoutAt(cutoff.get()).build());
            given(userRepository.advanceSessionCycle(List.of(ESNTL_ID))).willAnswer(ignored -> {
                cycle.incrementAndGet();
                return 1;
            });
            given(userRepository.recordLogout(eq(ESNTL_ID), any())).willAnswer(invocation -> {
                cutoff.set(ServiceTime.toInstant(invocation.getArgument(1)));
                return 1;
            });
            var provider = new JwtTokenProvider();
            org.springframework.test.util.ReflectionTestUtils.setField(provider, "userDetailsService", userDetailsService);
            org.springframework.test.util.ReflectionTestUtils.invokeMethod(provider, "init");
            String beforeLogout = provider.createAccessToken(ESNTL_ID, "ROLE_USER", null, null, cycle.get());
            assertThat(provider.getAuthentication(beforeLogout)).isNotNull();

            authService.logout(ESNTL_ID, null);

            assertThatThrownBy(() -> provider.getAuthentication(beforeLogout))
                    .isInstanceOf(org.springframework.security.authentication.CredentialsExpiredException.class);
            // 이전 principal 이 로그아웃 뒤 발급을 마쳐도 iat 에 관계없이 이전 차수는 거부한다.
            assertThatThrownBy(() -> provider.getAuthentication(
                    provider.createAccessToken(ESNTL_ID, "ROLE_USER", null, null, 3)))
                    .isInstanceOf(org.springframework.security.authentication.CredentialsExpiredException.class);
            assertThat(provider.getAuthentication(
                    provider.createAccessToken(ESNTL_ID, "ROLE_USER", null, null, cycle.get()))).isNotNull();
        }

        @Test
        @DisplayName("리프레시 행이 경합으로 이미 없어도 bulk 삭제 뒤 세션차수를 올린다")
        void bulkDeletionAcceptsAnAlreadyRemovedRefreshRow() {
            RefreshToken stored = storedToken();
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.of(stored));
            given(refreshTokenRepository.deleteAllByEsntlIdIn(List.of(ESNTL_ID))).willReturn(0);

            authService.logout(ESNTL_ID, null);

            verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of(ESNTL_ID));
            verify(refreshTokenRepository, never()).delete(any());
            verify(refreshTokenRepository, never()).flush();
            verify(userRepository).advanceSessionCycle(List.of(ESNTL_ID));
        }

        @Test
        @DisplayName("토큰이 이미 없으면 조용히 지나간다")
        void isNoOpWhenTokenAbsent() {
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.empty());

            authService.logout(ESNTL_ID, null);

            verify(refreshTokenRepository, never()).delete(any());
            verify(refreshTokenRepository, never()).flush();
        }

        @Test
        @DisplayName("[2026-11-25] 세션 조회·삭제 중 예외는 삼키지 않는다 — 브라우저 쿠키는 컨트롤러가 실패해도 지운다")
        void doesNotSwallowRepositoryFailure() {
            IllegalStateException detached = new IllegalStateException("detached");
            given(refreshTokenRepository.findById(ESNTL_ID)).willThrow(detached);

            // 종전에는 삼켰지만 실제 트랜잭션에서는 저장소 예외가 rollback-only 를 남겨 커밋이 실패했다 — 성공처럼 끝나지도 못했다.
            //   사용자가 이 브라우저의 세션을 끊는 길은 AuthApiController 가 실패해도 쿠키를 지우는 것으로 지킨다.
            assertThat(org.junit.jupiter.api.Assertions.assertThrows(IllegalStateException.class,
                    () -> authService.logout(ESNTL_ID, null))).isSameAs(detached);
            verify(userRepository, never()).advanceSessionCycle(any());
        }

        @Test
        @DisplayName("🔐 신원이 없어도 쿠키로 제시된 리프레시 토큰의 행은 해시로 찾아 지운다 (DIP D7)")
        void revokesPresentedRefreshTokenWithoutIdentity() {
            var stored = RefreshToken.builder().userId(ESNTL_ID).rfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("cookie-token"))
                    .exprtnDt(ServiceTime.toLocal(Instant.now().plus(Duration.ofDays(3)))).build();
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("cookie-token"))).willReturn(Optional.of(stored));

            authService.logout(null, "cookie-token");

            verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of(ESNTL_ID));
            verify(refreshTokenRepository, never()).delete(any());
            verify(refreshTokenRepository, never()).flush();
            // 원문으로는 찾지 않는다 — 저장값은 해시다.
            verify(refreshTokenRepository, never()).findByRfshTkn("cookie-token");
            verify(refreshTokenRepository, never()).findById(anyString());
        }

        @Test
        @DisplayName("로그아웃이 사용자 잠금을 기다리던 사이 새 로그인이 저장한 세션은 남긴다")
        void staleCookieCannotDeleteAReplacementSession() {
            var cookie = java.util.UUID.randomUUID().toString();
            var digest = nuri.business.domain.auth.RefreshTokenDigest.of(cookie);
            var stored = RefreshToken.builder().userId(ESNTL_ID).rfshTkn(digest).build();
            given(refreshTokenRepository.findByRfshTkn(digest)).willReturn(Optional.of(stored)).willReturn(Optional.empty());
            authService.logout(null, cookie);
            var order = org.mockito.Mockito.inOrder(refreshTokenRepository, userRepository);
            order.verify(refreshTokenRepository).findByRfshTkn(digest);
            order.verify(userRepository).findByEsntlIdForUpdate(ESNTL_ID);
            order.verify(refreshTokenRepository).findByRfshTkn(digest);
            verify(refreshTokenRepository, never()).deleteAllByEsntlIdIn(any());
            verify(userRepository, never()).advanceSessionCycle(any());
        }

        @Test
        @DisplayName("신원도 쿠키도 없으면 아무것도 지우지 않는다")
        void isNoOpWithoutIdentityOrCookie() {
            authService.logout(null, null);
            authService.logout(null, "  ");

            verify(refreshTokenRepository, never()).findByRfshTkn(any());
            verify(refreshTokenRepository, never()).delete(any());
            verify(userRepository, never()).recordLogout(anyString(), any());
            verify(userRepository, never()).advanceSessionCycle(any());
        }

        @Test
        @DisplayName("[2026-10-18] 인증된 로그아웃은 로그아웃 시각을 앱 시계로 남긴다 — 그 전에 발급된 access token 이 끊긴다")
        void authenticatedLogoutRecordsTheCutoff() {
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.of(storedToken()));
            java.time.LocalDateTime before = java.time.LocalDateTime.now();

            authService.logout(ESNTL_ID, null);

            ArgumentCaptor<java.time.LocalDateTime> at = ArgumentCaptor.forClass(java.time.LocalDateTime.class);
            verify(userRepository).recordLogout(eq(ESNTL_ID), at.capture());
            verify(userRepository).advanceSessionCycle(List.of(ESNTL_ID));
            assertThat(at.getValue()).isBetween(before, java.time.LocalDateTime.now());
        }

        @Test
        @DisplayName("🚨 [2026-11-25] 세션차수 증가(토큰 폐기)가 실패하면 로그아웃도 실패한다 — 성공처럼 끝나 이미 받은 access token 이 살아 있지 않게")
        void revocationFailureIsNotSwallowed() {
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.empty());
            org.springframework.dao.DataAccessResourceFailureException down =
                    new org.springframework.dao.DataAccessResourceFailureException("connection lost");
            given(userRepository.advanceSessionCycle(List.of(ESNTL_ID))).willThrow(down);

            assertThat(org.junit.jupiter.api.Assertions.assertThrows(
                    org.springframework.dao.DataAccessResourceFailureException.class, () -> authService.logout(ESNTL_ID, null)))
                    .isSameAs(down);
        }

        @Test
        @DisplayName("[2026-10-18] 저장된 세션이 없어도 인증된 주체면 로그아웃 시각을 남긴다 — 이미 받은 access token 을 끊는다")
        void authenticatedLogoutRecordsEvenWithoutStoredSession() {
            given(refreshTokenRepository.findById(ESNTL_ID)).willReturn(Optional.empty());

            authService.logout(ESNTL_ID, null);

            verify(userRepository).recordLogout(eq(ESNTL_ID), any());
            verify(userRepository).advanceSessionCycle(List.of(ESNTL_ID));
        }

        @Test
        @DisplayName("[2026-10-18] 쿠키만 있으면 그 재발급 토큰이 저장값일 때만 그 주인의 로그아웃 시각을 남긴다")
        void cookieLogoutRecordsOnlyForTheMatchedOwner() {
            var stored = RefreshToken.builder().userId(ESNTL_ID).rfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("cookie-token"))
                    .exprtnDt(ServiceTime.toLocal(Instant.now().plus(Duration.ofDays(3)))).build();
            given(refreshTokenRepository.findByRfshTkn(nuri.business.domain.auth.RefreshTokenDigest.of("cookie-token"))).willReturn(Optional.of(stored));

            authService.logout(null, "cookie-token");
            authService.logout(null, "stale-or-forged-token");

            verify(userRepository, times(1)).recordLogout(eq(ESNTL_ID), any());
            verify(userRepository, times(1)).advanceSessionCycle(List.of(ESNTL_ID));
        }

        @Test
        @DisplayName("로그인 정책 선검증 거절 시에도 미지 계정과 같은 더미 해시 패딩을 실행한다")
        void policyRejectionPadsWorkBeforeThrowing() {
            var provider = org.mockito.Mockito.mock(nuri.business.security.iam.EgovAuthenticationProvider.class);
            var paddedService = new AuthServiceImpl(authenticationManager, jwtTokenProvider,
                    userDetailsService, refreshTokenRepository, loginPolicyManageService, loginPolicyRepository,
                    logService, mfaService, userRepository, provider, transactionManager);
            org.mockito.BDDMockito.willThrow(
                            new BusinessException(nuri.foundation.core.exception.CommonErrorCode.LOGIN_POLICY_IP_MISMATCH))
                    .given(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);
            LoginRequest req = loginRequest(null);

            assertThatThrownBy(() -> paddedService.login(req, CLIENT_IP))
                    .isInstanceOf(LoginRejectedException.class);

            verify(provider).padRejectedLoginAttempt(req.getPassword());
            verify(authenticationManager, never()).authenticate(any());
        }
    }

    @Nested
    @DisplayName("통합로그인으로 확인한 사람")
    class ExternalIdentity {

        private nuri.business.domain.user.entity.User account(String locked, java.time.LocalDateTime lockedAt) {
            var user = nuri.business.domain.user.entity.User.builder().esntlId(ESNTL_ID).userId(LOGIN_ID).userNm("테스트").pswd("x").lckYn(locked).build();
            org.springframework.test.util.ReflectionTestUtils.setField(user, "lckLastPnttm", lockedAt);
            given(userRepository.findByEsntlIdForUpdate(ESNTL_ID)).willReturn(Optional.of(user));
            return user;
        }

        @Test
        @DisplayName("사용자 행을 잠그고 다시 읽은 뒤 정책을 보고 세션을 연다")
        void opensASession() {
            var user = account("N", null);
            TokenResponse issued = authService.loginWithExternalIdentity(ESNTL_ID, CLIENT_IP);
            assertThat(issued.getAccessToken()).isEqualTo("access-token");
            var order = org.mockito.Mockito.inOrder(userRepository, userDetailsService, loginPolicyManageService, mfaService, logService);
            order.verify(userRepository).findByEsntlIdForUpdate(ESNTL_ID);
            order.verify(userRepository).refreshForUpdate(user);
            order.verify(userDetailsService).loadUserByUsername(ESNTL_ID);
            order.verify(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);
            order.verify(mfaService).beginLogin(any(), eq(false), eq(true));
            order.verify(logService).logLogin(LOGIN_ID, CLIENT_IP, "OIDC", "N", null);
        }

        @Test
        @DisplayName("2단계 인증을 쓰면 토큰 대신 도전을 준다")
        void asksForTheSecondStep() {
            account("N", null);
            given(loginPolicyRepository.findById(LOGIN_ID)).willReturn(Optional.of(otpEnabledPolicy()));
            given(mfaService.beginLogin(any(), eq(true), eq(true))).willReturn(new nuri.business.service.auth.mfa.MfaResults.Challenge("VERIFY", "challenge-token", Instant.now()));
            TokenResponse issued = authService.loginWithExternalIdentity(ESNTL_ID, CLIENT_IP);
            assertThat(issued.getAccessToken()).isNull();
            verify(refreshTokenRepository, never()).save(any());
        }

        @Test
        @DisplayName("잠긴 계정과 막힌 정책과 없는 계정은 거부하고 사유를 기록에만 남긴다")
        void recordsWhyItWasRefused() {
            account("Y", java.time.LocalDateTime.now().minusMinutes(1));
            assertThatThrownBy(() -> authService.loginWithExternalIdentity(ESNTL_ID, CLIENT_IP)).isInstanceOf(LoginRejectedException.class);
            verify(logService).logLogin(LOGIN_ID, CLIENT_IP, "OIDC", "Y", LoginFailureReason.LOCKED.code());
            verify(userDetailsService, never()).loadUserByUsername(any());

            var expiredUser = account("Y", java.time.LocalDateTime.now().minusMinutes(16));
            assertThat(authService.loginWithExternalIdentity(ESNTL_ID, CLIENT_IP).getAccessToken()).isEqualTo("access-token");
            assertThat(expiredUser.isLocked()).isFalse();
            verify(userRepository).saveAndFlush(expiredUser);

            org.mockito.BDDMockito.willThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.LOGIN_POLICY_IP_MISMATCH))
                    .given(loginPolicyManageService).validateLoginPolicy(LOGIN_ID, CLIENT_IP);
            assertThatThrownBy(() -> authService.loginWithExternalIdentity(ESNTL_ID, CLIENT_IP)).isInstanceOf(LoginRejectedException.class);
            verify(logService).logLogin(LOGIN_ID, CLIENT_IP, "OIDC", "Y", LoginFailureReason.POLICY_IP.code());

            given(userRepository.findByEsntlIdForUpdate(ESNTL_ID)).willReturn(Optional.empty());
            assertThatThrownBy(() -> authService.loginWithExternalIdentity(ESNTL_ID, CLIENT_IP)).isInstanceOf(LoginRejectedException.class);
            verify(logService).logLogin(null, CLIENT_IP, "OIDC", "Y", LoginFailureReason.OTHER.code());
        }

        @Test
        @DisplayName("로그인으로 세션차수를 하나 올리고 그 차수의 토큰을 준다")
        void advancesTheSessionCycle() {
            account("N", null);
            given(userDetailsService.loadUserByUsername(ESNTL_ID)).willReturn(CustomUserDetails.builder()
                    .userId(LOGIN_ID).esntlId(ESNTL_ID).enabled(true).lockAt("N").sessionCycle(4).build());
            given(transactionManager.getTransaction(any())).willReturn(new org.springframework.transaction.support.SimpleTransactionStatus());
            given(userRepository.advanceSessionCycleForLogin(eq(ESNTL_ID), eq(4), any())).willReturn(1);
            given(jwtTokenProvider.createAccessToken(eq(ESNTL_ID), any(), any(), any(), eq(5))).willReturn("cycle-access");
            given(jwtTokenProvider.createRefreshToken(eq(ESNTL_ID), any(), any(), eq(5))).willReturn("cycle-refresh");
            TokenResponse issued = authService.loginWithExternalIdentity(ESNTL_ID, CLIENT_IP);
            assertThat(issued.getAccessToken()).isEqualTo("cycle-access");
            assertThat(issued.getRefreshToken()).isEqualTo("cycle-refresh");
            verify(userRepository, never()).advanceSessionCycleForReissue(any(), any(Integer.class));
        }
    }

    // ── 픽스처 ────────────────────────────────────────────────────────────────

    private static CustomUserDetails principal(List<String> groups, List<String> permissions,
                                               String version, boolean enabled, String lockAt) {
        return CustomUserDetails.builder().userId(LOGIN_ID).esntlId(ESNTL_ID)
                .authorCode("ROLE_ADMIN").groups(groups).permissions(permissions)
                .authorizationVersion(version).enabled(enabled).lockAt(lockAt).build();
    }

    private static LoginPolicy otpEnabledPolicy() {
        return LoginPolicy.create(LOGIN_ID, null, "Y", "N", null, null, "Y");
    }

    private static RefreshToken storedToken() {
        return RefreshToken.builder()
                .userId(ESNTL_ID).rfshTkn("old")
                .exprtnDt(ServiceTime.toLocal(Instant.now().plus(Duration.ofDays(3)))).build();
    }

}
