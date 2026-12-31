package nuri.business.service.auth.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

import com.warrenstrange.googleauth.GoogleAuthenticator;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import nuri.business.domain.auth.AuthSiteSetting;
import nuri.business.domain.auth.AuthSiteSettingRepository;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.auth.mfa.*;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.AuthorizationSnapshotService;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.login.LoginPolicyManageService;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.event.UserCredentialsChangedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.mfa.MfaChallengePolicy;
import nuri.foundation.security.mfa.MfaChallengePolicy.Purpose;
import nuri.foundation.security.mfa.MfaOpaqueTokens;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;
import nuri.foundation.core.util.ServiceTime;

/** Fast service contracts with real state/crypto. SQL locking and rollback live in MfaFlowIntegrationTest. */
class MfaServiceTest {
    private static final String SUBJECT = "MFA_SUBJECT";
    private static final String LOGIN_ID = "mfa.login+fixture";
    private static final String IP = "127.0.0.1";
    // Public RFC 6238 fixture, never a deployed credential.
    private static final String RFC6238_SHA1_BASE32_VECTOR = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    private static final Instant INITIAL_TIME = Instant.ofEpochSecond(1_111_111_109L);
    private final UserRepository users = mock(UserRepository.class);
    private final MfaCredentialRepository credentials = mock(MfaCredentialRepository.class);
    private final MfaChallengeRepository challenges = mock(MfaChallengeRepository.class);
    private final MfaRecoveryCodeRepository recoveryCodes = mock(MfaRecoveryCodeRepository.class);
    private final RefreshTokenRepository refreshTokens = mock(RefreshTokenRepository.class);
    private final AuthorizationSnapshotService snapshots = mock(AuthorizationSnapshotService.class);
    private final AuthorizationAdministrationService administration = mock(AuthorizationAdministrationService.class);
    private final LoginPolicyManageService loginPolicies = mock(LoginPolicyManageService.class);
    private final PasswordEncoder passwords = mock(PasswordEncoder.class);
    private final SensitiveAuditPort audit = mock(SensitiveAuditPort.class);
    private final AuthSiteSettingRepository siteSettings = mock(AuthSiteSettingRepository.class);
    private AuthSiteSetting siteRow;
    private final Map<String, User> userRows = new HashMap<>();
    private final Map<String, MfaCredential> credentialRows = new HashMap<>();
    private final Map<String, MfaChallenge> challengeRows = new HashMap<>();
    private final Map<String, MfaRecoveryCode> recoveryRows = new HashMap<>();
    private final MfaOpaqueTokens opaqueTokens = new MfaOpaqueTokens();
    private Instant now = INITIAL_TIME;
    private long nextCredentialId = 1;
    private MfaSettings settings;
    private MfaService service;
    private User user;

    @BeforeEach
    void setUp() {
        // Repository doubles only store/query rows; all transition and verification rules execute in production code.
        when(users.findByEsntlIdForUpdate(anyString())).thenAnswer(i -> Optional.ofNullable(userRows.get(i.getArgument(0))));
        when(credentials.findBySubjectForUpdate(anyString())).thenAnswer(i -> Optional.ofNullable(credentialRows.get(i.getArgument(0))));
        when(credentials.findBySubject(anyString())).thenAnswer(i -> Optional.ofNullable(credentialRows.get(i.getArgument(0))));
        when(credentials.saveAndFlush(any())).thenAnswer(i -> {
            MfaCredential row = i.getArgument(0);
            if (row.getId() == null) ReflectionTestUtils.setField(row, "id", nextCredentialId++);
            credentialRows.put(row.getSubject(), row);
            return row;
        });
        when(challenges.save(any())).thenAnswer(i -> {
            MfaChallenge row = i.getArgument(0);
            challengeRows.put(row.getTokenDigest(), row);
            return row;
        });
        when(challenges.findByTokenDigest(anyString())).thenAnswer(i -> Optional.ofNullable(challengeRows.get(i.getArgument(0))));
        when(challenges.findSubjectByDigest(anyString())).thenAnswer(i -> {
            MfaChallenge row = challengeRows.get(i.getArgument(0));
            return row == null ? Optional.empty() : credentialRows.values().stream()
                    .filter(c -> c.getId().equals(row.getCredentialId())).map(MfaCredential::getSubject).findFirst();
        });
        when(challenges.deleteForCredential(anyLong())).thenAnswer(i -> {
            long id = i.getArgument(0);
            int before = challengeRows.size();
            challengeRows.values().removeIf(row -> row.getCredentialId() == id);
            return before - challengeRows.size();
        });
        when(recoveryCodes.save(any())).thenAnswer(i -> {
            MfaRecoveryCode row = i.getArgument(0);
            recoveryRows.put(row.getCodeDigest(), row);
            return row;
        });
        when(recoveryCodes.findByCredentialIdAndCodeDigest(anyLong(), anyString())).thenAnswer(i ->
                Optional.ofNullable(recoveryRows.get(i.getArgument(1)))
                        .filter(row -> row.getCredentialId().equals(i.getArgument(0))));
        when(recoveryCodes.deleteForCredential(anyLong())).thenAnswer(i -> {
            long id = i.getArgument(0);
            int before = recoveryRows.size();
            recoveryRows.values().removeIf(row -> row.getCredentialId() == id);
            return before - recoveryRows.size();
        });
        when(recoveryCodes.countByCredentialIdAndUsedAtIsNull(anyLong())).thenAnswer(i -> recoveryRows.values().stream()
                .filter(row -> row.getCredentialId().equals(i.getArgument(0)) && row.getUsedAt() == null).count());
        when(snapshots.load(anyString())).thenReturn(new AuthorizationSnapshotService.Snapshot(List.of(), List.of(), "authorization-fixture"));
        when(siteSettings.findByStngCd(AuthSiteSetting.MFA)).thenAnswer(i -> Optional.ofNullable(siteRow));
        when(siteSettings.findByStngCdForUpdate(AuthSiteSetting.MFA)).thenAnswer(i -> Optional.ofNullable(siteRow));
        when(siteSettings.saveAndFlush(any())).thenAnswer(i -> siteRow = i.getArgument(0));
        when(passwords.matches("password-fixture", "hash-fixture")).thenReturn(true);
        user = addUser(SUBJECT, LOGIN_ID);
        settings = configuredSettings(false);
        replaceService(settings);
        authenticate(SUBJECT);
    }

    @AfterEach
    void clearSecurityContext() { SecurityContextHolder.clearContext(); }

    @Test
    void optionalUnenrolledLoginNeedsNeitherCipherNorChallengeAndStatusRequiresSession() {
        replaceService(new MfaSettings("", "", false));
        assertThat(service.beginLogin(principal(user), false)).isNull();
        assertThat(service.status()).isEqualTo(new MfaResults.Status(false, false, false, 0, true));
        verifyNoInteractions(challenges, recoveryCodes, refreshTokens, audit);
        SecurityContextHolder.clearContext();
        assertThatThrownBy(service::status).isInstanceOfSatisfying(BusinessException.class,
                e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.UNAUTHORIZED));
    }

    @ParameterizedTest
    @ValueSource(strings = {"changed-password", "inactive", "locked", "deleted"})
    void stalePasswordPrincipalAndUnavailableAccountsCannotBeginLogin(String scenario) {
        CustomUserDetails verified = principal(user);
        switch (scenario) {
            case "changed-password" -> user.updatePassword("changed-hash-fixture");
            case "inactive" -> user.updateStatus("D");
            case "locked" -> user.lockAccount();
            case "deleted" -> userRows.remove(SUBJECT);
            default -> throw new AssertionError(scenario);
        }
        assertThatThrownBy(() -> service.beginLogin(verified, false)).isInstanceOf(MfaRejectedException.class);
        verifyNoInteractions(challenges, refreshTokens, audit);
    }

    @Test
    void activeCredentialAlwaysRequiresLoginChallengeEvenWithoutLegacyPolicy() {
        MfaCredential credential = activeCredential(user);
        String version = credential.getCredentialVersion();
        MfaResults.Challenge result = service.beginLogin(principal(user), false);
        MfaChallenge stored = stored(result.token());
        assertThat(result.stage()).isEqualTo("MFA_REQUIRED");
        assertThat(result.expiresAt()).isEqualTo(now.plusSeconds(300));
        assertThat(stored.getPurpose()).isEqualTo(Purpose.LOGIN);
        assertThat(stored.getCredentialVersion()).isEqualTo(version);
        assertThat(stored.getTokenDigest()).isEqualTo(MfaOpaqueTokens.challengeDigest(result.token())).isNotEqualTo(result.token());
        assertThat(stored.getFrstRgtrId()).isEqualTo(LOGIN_ID);
        assertThat(stored.getLastMdfrId()).isEqualTo(LOGIN_ID);
        // 로그인 때 코드를 확인하는 것과 별개로, 스스로 등록한 계정은 필수(스스로 해제할 수 없음)로 알리지 않는다.
        assertThat(service.status()).isEqualTo(new MfaResults.Status(true, false, true, 0, true));
        verifyNoInteractions(refreshTokens, audit);
    }

    @ParameterizedTest
    @ValueSource(strings = {"USER_PASSWORD", "AUTHRT_GRANT", "AUTHRT_ASSIGN"})
    void eachProtectedPermissionRequiresEnrollmentWhenEnforcementEnabled(String permission) {
        replaceService(configuredSettings(true));
        when(snapshots.load(SUBJECT)).thenReturn(new AuthorizationSnapshotService.Snapshot(List.of(), List.of(permission), "v"));
        MfaResults.Challenge result = service.beginLogin(principal(user), false);
        assertThat(result.stage()).isEqualTo("ENROLLMENT_REQUIRED");
        assertThat(credentialRows.get(SUBJECT).getState()).isEqualTo("PENDING");
        assertThat(service.status().required()).isTrue();
    }

    @Test
    void recoveryPermissionAloneDoesNotBroadenProtectedClassification() {
        replaceService(configuredSettings(true));
        when(snapshots.load(SUBJECT)).thenReturn(new AuthorizationSnapshotService.Snapshot(List.of(), List.of("MFA_RECOVER"), "v"));
        assertThat(service.beginLogin(principal(user), false)).isNull();
    }

    @Test
    void legacyAndRecoveryRequiredAccountsRemainRestrictedUntilConfirmedEnrollment() {
        MfaResults.Challenge legacy = service.beginLogin(principal(user), true);
        MfaCredential credential = credentialRows.get(SUBJECT);
        assertThat(credential.requiresEnrollment()).isTrue();
        assertThat(legacy.stage()).isEqualTo("ENROLLMENT_REQUIRED");
        String previousVersion = credential.getCredentialVersion();
        MfaResults.Challenge next = service.beginLogin(principal(user), false);
        assertThat(next.stage()).isEqualTo("ENROLLMENT_REQUIRED");
        assertThat(credential.getCredentialVersion()).isNotEqualTo(previousVersion);
        assertThat(credential.requiresEnrollment()).isTrue();
        assertThatThrownBy(() -> service.prepareEnrollment(legacy.token(), IP)).isInstanceOf(MfaRejectedException.class);
    }

    @Test
    void lostKeyringCannotDowngradeActiveMfaToPasswordOnly() {
        activeCredential(user);
        replaceService(new MfaSettings("", "", false));
        assertThat(service.status()).isEqualTo(new MfaResults.Status(true, false, false, 0, true));
        assertThatThrownBy(() -> service.beginLogin(principal(user), false)).isInstanceOfSatisfying(BusinessException.class,
                e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.UNAVAILABLE));
        verifyNoInteractions(challenges, refreshTokens);
    }

    @Test
    void enrollmentConfirmsRealOtpRotatesVersionCreatesHashedRecoveryCodesAndRevokesPriorSessions() {
        MfaResults.Enrollment start = service.startEnrollment("password-fixture");
        MfaCredential credential = credentialRows.get(SUBJECT);
        String pendingVersion = credential.getCredentialVersion();
        MfaChallenge pendingChallenge = stored(start.challengeToken());
        assertThat(start.otpauthUri()).contains("mfa.login%2Bfixture", "digits=6", "period=30");
        assertThat(service.prepareEnrollment(start.challengeToken(), IP).secret()).isEqualTo(start.secret());
        assertThat(credential.getState()).isEqualTo("PENDING");
        assertThat(service.beginLogin(principal(user), false)).isNull();
        MfaResults.Completion result = service.confirmEnrollment(start.challengeToken(), code(start.secret()), IP);
        assertThat(credential.isActive()).isTrue();
        assertThat(result.subject()).isEqualTo(SUBJECT);
        assertThat(result.verifiedAt()).isEqualTo(now);
        assertThat(result.nextChallenge()).isNull();
        assertThat(result.credentialVersion()).isNotEqualTo(pendingVersion).isEqualTo(credential.getCredentialVersion());
        assertThat(pendingChallenge.getUsedAt()).isEqualTo(stored(now));
        assertThat(credential.getLastAcceptedStep()).isEqualTo(now.getEpochSecond() / 30);
        assertRecoveryCodes(result, credential);
        assertThat(service.status().recoveryCodesRemaining()).isEqualTo(10);
        verify(refreshTokens).deleteAllByEsntlIdIn(List.of(SUBJECT));
        verify(audit).recordMutation("MFA_ENROLL", SUBJECT);
        assertThatThrownBy(() -> service.confirmEnrollment(start.challengeToken(), code(start.secret()), IP)).isInstanceOf(MfaRejectedException.class);
        String login = service.beginLogin(principal(user), false).token();
        assertThatThrownBy(() -> service.verifyLogin(login, code(start.secret()), null, IP)).isInstanceOf(MfaRejectedException.class);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"wrong-password-fixture"})
    void enrollmentPasswordFailureConsumesAccountBudget(String password) {
        assertThatThrownBy(() -> service.startEnrollment(password)).isInstanceOf(MfaRejectedException.class);
        assertThat(credentialRows.get(SUBJECT).failures()).isEqualTo(1);
        // 실패 횟수를 담는 첫 행이 기존 비밀번호 전용 세션의 버전(없음)을 바꾸지 않는다.
        assertThat(credentialRows.get(SUBJECT).sessionVersion()).isNull();
        assertThat(challengeRows).isEmpty();
        verifyNoInteractions(refreshTokens, audit);
    }

    @Test
    void alreadyActiveEnrollmentIsRejectedWithoutRotatingCredential() {
        MfaCredential credential = activeCredential(user);
        String version = credential.getCredentialVersion();
        assertThatThrownBy(() -> service.startEnrollment("password-fixture")).isInstanceOf(BusinessException.class);
        assertThat(credential.getCredentialVersion()).isEqualTo(version);
        verifyNoInteractions(passwords, refreshTokens, audit);
    }

    @Test
    void incorrectEnrollmentCodeNeverActivatesCredentialOrCreatesRecoveryCodes() {
        MfaResults.Enrollment enrollment = service.startEnrollment("password-fixture");
        MfaCredential credential = credentialRows.get(SUBJECT);
        assertThatThrownBy(() -> service.confirmEnrollment(enrollment.challengeToken(), "invalid", IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, e -> assertThat(e.getLoginId()).isEqualTo(LOGIN_ID));
        assertThat(credential.getState()).isEqualTo("PENDING");
        assertThat(credential.failures()).isEqualTo(1);
        assertThat(stored(enrollment.challengeToken()).getUsedAt()).isNull();
        assertThat(stored(enrollment.challengeToken()).failures()).isEqualTo(1);
        verifyNoInteractions(refreshTokens, recoveryCodes, audit);
    }

    @ParameterizedTest
    @ValueSource(strings = {"ACTIVE", "NONE", "missing-secret"})
    void enrollmentProofCannotExposeSecretForNonPendingOrIncompleteCredential(String state) {
        MfaCredential credential = activeCredential(user);
        String token = challenge(credential, Purpose.ENROLL);
        if (state.equals("missing-secret")) {
            ReflectionTestUtils.setField(credential, "state", "PENDING");
            ReflectionTestUtils.setField(credential, "encryptedSecret", null);
        } else {
            ReflectionTestUtils.setField(credential, "state", state);
        }
        assertThatThrownBy(() -> service.prepareEnrollment(token, IP)).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.confirmEnrollment(token, "081804", IP)).isInstanceOf(MfaRejectedException.class);
        assertThat(credential.getLastAcceptedStep()).isNull();
        verifyNoInteractions(refreshTokens, recoveryCodes, audit);
    }

    @ParameterizedTest
    @ValueSource(strings = {"purpose", "version", "expired", "future", "used", "budget", "wrong-credential", "missing-row", "missing-credential"})
    void invalidChallengeCannotAuthenticateOrConsumeOtp(String scenario) {
        MfaCredential credential = activeCredential(user);
        String token = challenge(credential, Purpose.LOGIN);
        MfaChallenge row = stored(token);
        switch (scenario) {
            case "purpose" -> ReflectionTestUtils.setField(row, "purpose", Purpose.ENROLL);
            case "version" -> ReflectionTestUtils.setField(row, "credentialVersion", "superseded-version");
            case "expired" -> advance(300);
            case "future" -> ReflectionTestUtils.setField(row, "issuedAt", stored(now.plusSeconds(1)));
            case "used" -> row.consume(stored(now));
            case "budget" -> { for (int i = 0; i < 5; i++) row.fail(); }
            case "wrong-credential" -> {
                ReflectionTestUtils.setField(row, "credentialId", 999L);
                when(challenges.findSubjectByDigest(row.getTokenDigest())).thenReturn(Optional.of(SUBJECT));
            }
            case "missing-row" -> {
                when(challenges.findSubjectByDigest(row.getTokenDigest())).thenReturn(Optional.of(SUBJECT));
                challengeRows.clear();
            }
            case "missing-credential" -> {
                when(challenges.findSubjectByDigest(row.getTokenDigest())).thenReturn(Optional.of(SUBJECT));
                credentialRows.clear();
            }
            default -> throw new AssertionError(scenario);
        }
        assertThatThrownBy(() -> service.verifyLogin(token, code(RFC6238_SHA1_BASE32_VECTOR), null, IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, e -> assertThat(e.getLoginId()).isNull());
        assertThat(credential.getLastAcceptedStep()).isNull();
        verifyNoInteractions(refreshTokens, recoveryCodes, audit);
    }

    @Test
    void malformedAndUnknownProofsAndAmbiguousCodeInputFailBeforeAccountLookup() {
        // 계정을 모르는 거부라 로그인 실패 기록에 실을 아이디가 없다.
        assertThatThrownBy(() -> service.verifyLogin("invalid", "081804", null, IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, e -> assertThat(e.getLoginId()).isNull());
        assertThatThrownBy(() -> service.verifyLogin(opaqueTokens.challenge(), "081804", null, IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, e -> assertThat(e.getLoginId()).isNull());
        assertThatThrownBy(() -> service.verifyLogin(opaqueTokens.challenge(), null, null, IP)).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.verifyLogin(opaqueTokens.challenge(), "081804", opaqueTokens.recoveryCode(), IP)).isInstanceOf(MfaRejectedException.class);
        verifyNoInteractions(users, credentials, refreshTokens, audit);
    }

    @Test
    void successfulLoginConsumesChallengeAndOtpStepAcrossOtherChallenges() {
        MfaCredential credential = activeCredential(user);
        credential.recordFailure(stored(now));
        String first = challenge(credential, Purpose.LOGIN);
        String other = challenge(credential, Purpose.LOGIN);
        MfaResults.Completion completed = service.verifyLogin(first, "081804", null, IP);
        assertThat(completed.verifiedAt()).isEqualTo(now);
        assertThat(completed.credentialVersion()).isEqualTo(credential.getCredentialVersion());
        assertThat(completed.recoveryCodes()).isEmpty();
        assertThat(credential.failures()).isZero();
        assertThat(credential.getConfirmedAt()).isEqualTo(stored(now));
        assertThat(stored(first).getUsedAt()).isEqualTo(stored(now));
        assertThatThrownBy(() -> service.verifyLogin(first, "081804", null, IP)).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.verifyLogin(other, "081804", null, IP)).isInstanceOf(MfaRejectedException.class);
        assertThat(credential.failures()).isEqualTo(1);
        assertThat(stored(other).failures()).isEqualTo(1);
        advance(30);
        assertThat(service.verifyLogin(other, code(RFC6238_SHA1_BASE32_VECTOR), null, IP).verifiedAt()).isEqualTo(now);
        assertThat(credential.failures()).isZero();
        verify(loginPolicies, atLeastOnce()).validateLoginPolicy(LOGIN_ID, IP);
    }

    /**
     * 잠금이 풀려도 실패 횟수는 성공해야 지워진다. 잠금이 풀릴 때마다 지우면 비밀번호를 아는 사람이 15분마다 다섯 번씩 끝없이
     * 대입할 수 있다 — 첫 잠금 뒤에는 실패 한 번마다 다시 잠겨 대입 속도가 다섯 배 느려진다.
     */
    @Test
    void multipleChallengesShareFiveFailureBudgetAndRelockOnEachFailureUntilSuccess() {
        MfaCredential credential = activeCredential(user);
        for (int i = 1; i <= 5; i++) {
            String token = challenge(credential, Purpose.LOGIN);
            // 실패 횟수를 올린 코드 거부는 그 계정의 로그인 실패(OTP_INVALID)로 남도록 아이디를 싣는다.
            assertThatThrownBy(() -> service.verifyLogin(token, "000000", null, IP))
                    .isInstanceOfSatisfying(MfaRejectedException.class, e -> assertThat(e.getLoginId()).isEqualTo(LOGIN_ID));
            assertThat(credential.failures()).isEqualTo(i);
            assertThat(stored(token).failures()).isEqualTo(1);
        }
        assertThat(credential.getLockedAt()).isEqualTo(stored(now));
        assertThatThrownBy(() -> service.beginLogin(principal(user), false)).isInstanceOf(MfaRejectedException.class);
        advance(899);
        assertThatThrownBy(() -> service.beginLogin(principal(user), false)).isInstanceOf(MfaRejectedException.class);
        advance(1);
        assertThat(service.beginLogin(principal(user), false).stage()).isEqualTo("MFA_REQUIRED");
        assertThat(credential.getLockedAt()).isNull();
        assertThat(credential.failures()).isEqualTo(5);

        String retry = challenge(credential, Purpose.LOGIN);
        assertThatThrownBy(() -> service.verifyLogin(retry, "000000", null, IP)).isInstanceOf(MfaRejectedException.class);
        assertThat(credential.getLockedAt()).isEqualTo(stored(now));
        assertThatThrownBy(() -> service.beginLogin(principal(user), false)).isInstanceOf(MfaRejectedException.class);

        advance(900);
        String success = challenge(credential, Purpose.LOGIN);
        assertThat(service.verifyLogin(success, code(RFC6238_SHA1_BASE32_VECTOR), null, IP).verifiedAt()).isEqualTo(now);
        assertThat(credential.failures()).isZero();
        assertThat(credential.getLockedAt()).isNull();
    }

    @Test
    void policyDenialInactiveCredentialAndCorruptCipherNeverConsumeChallenge() {
        MfaCredential credential = activeCredential(user);
        String token = challenge(credential, Purpose.LOGIN);
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED)).when(loginPolicies).validateLoginPolicy(LOGIN_ID, IP);
        assertThatThrownBy(() -> service.verifyLogin(token, "081804", null, IP)).isInstanceOf(BusinessException.class);
        doNothing().when(loginPolicies).validateLoginPolicy(LOGIN_ID, IP);
        ReflectionTestUtils.setField(credential, "state", "NONE");
        assertThatThrownBy(() -> service.verifyLogin(token, "081804", null, IP)).isInstanceOf(MfaRejectedException.class);
        credential.activate();
        ReflectionTestUtils.setField(credential, "encryptedSecret", "invalid-cipher-fixture");
        assertThatThrownBy(() -> service.verifyLogin(token, "081804", null, IP)).isInstanceOfSatisfying(BusinessException.class,
                e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.UNAVAILABLE));
        assertThat(stored(token).getUsedAt()).isNull();
        assertThat(credential.getLastAcceptedStep()).isNull();
        verifyNoInteractions(refreshTokens, audit);
    }

    @ParameterizedTest
    @ValueSource(strings = {"malformed", "unknown", "used", "old-version"})
    void recoveryCodeFailuresNeverReturnSessionOrEnrollment(String scenario) {
        MfaCredential credential = activeCredential(user);
        String raw = opaqueTokens.recoveryCode();
        MfaRecoveryCode recovery = recovery(credential, raw);
        if (scenario.equals("malformed")) raw = "invalid";
        if (scenario.equals("unknown")) recoveryRows.clear();
        if (scenario.equals("used")) recovery.consume(stored(now));
        if (scenario.equals("old-version")) ReflectionTestUtils.setField(recovery, "credentialVersion", "old-version");
        String supplied = raw;
        String token = challenge(credential, Purpose.LOGIN);
        assertThatThrownBy(() -> service.verifyLogin(token, null, supplied, IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, e -> assertThat(e.getLoginId()).isEqualTo(LOGIN_ID));
        assertThat(credential.isActive()).isTrue();
        assertThat(credential.failures()).isEqualTo(1);
        assertThat(stored(token).failures()).isEqualTo(1);
        verifyNoInteractions(refreshTokens, audit);
    }

    @Test
    void recoveryCodeIsOneUseRevokesAllOldProofsAndRequiresNewEnrollment() {
        MfaCredential credential = activeCredential(user);
        String oldVersion = credential.getCredentialVersion();
        String raw = opaqueTokens.recoveryCode();
        MfaRecoveryCode recovery = recovery(credential, raw);
        String token = challenge(credential, Purpose.LOGIN);
        MfaResults.Completion result = service.verifyLogin(token, null, raw, IP);
        assertThat(recovery.getUsedAt()).isEqualTo(stored(now));
        assertThat(credential.requiresEnrollment()).isTrue();
        assertThat(credential.isActive()).isFalse();
        assertThat(credential.getCredentialVersion()).isNotEqualTo(oldVersion);
        assertThat(result.verifiedAt()).isNull();
        assertThat(result.recoveryCodes()).isEmpty();
        assertThat(result.nextChallenge().stage()).isEqualTo("ENROLLMENT_REQUIRED");
        assertThat(recoveryRows).isEmpty();
        assertThatThrownBy(() -> service.verifyLogin(token, null, raw, IP)).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.verifyLogin(result.nextChallenge().token(), null, raw, IP)).isInstanceOf(MfaRejectedException.class);
        assertThat(service.prepareEnrollment(result.nextChallenge().token(), IP).secret()).isNotEqualTo(RFC6238_SHA1_BASE32_VECTOR);
        verify(refreshTokens).deleteAllByEsntlIdIn(List.of(SUBJECT));
        verify(audit).recordMutation("MFA_RECOVERY_CODE_USED", SUBJECT);
    }

    @Test
    void freshPasswordAndOtpProofRegeneratesCodesRotatesVersionAndCannotBeReused() {
        MfaCredential credential = activeCredential(user);
        String version = credential.getCredentialVersion();
        MfaResults.Reauthentication proof = service.reauthenticate("password-fixture", "081804");
        MfaChallenge stored = stored(proof.reauthToken());
        assertThat(stored.getPurpose()).isEqualTo(Purpose.REAUTH);
        assertThat(proof.expiresAt()).isEqualTo(now.plusSeconds(300));
        assertThatThrownBy(() -> service.verifyLogin(proof.reauthToken(), "081804", null, IP)).isInstanceOf(MfaRejectedException.class);
        MfaResults.Completion result = service.regenerateRecoveryCodes(proof.reauthToken(), IP);
        assertThat(stored.getUsedAt()).isEqualTo(stored(now));
        assertThat(result.credentialVersion()).isNotEqualTo(version);
        assertThat(credential.isActive()).isTrue();
        assertRecoveryCodes(result, credential);
        assertThatThrownBy(() -> service.regenerateRecoveryCodes(proof.reauthToken(), IP)).isInstanceOf(MfaRejectedException.class);
        verify(refreshTokens).deleteAllByEsntlIdIn(List.of(SUBJECT));
        verify(audit).recordMutation("MFA_RECOVERY_CODES", SUBJECT);
    }

    @ParameterizedTest
    @ValueSource(strings = {"password", "otp", "missing", "inactive"})
    void reauthenticationCannotUsePasswordOnlyOrInactiveCredential(String scenario) {
        MfaCredential credential = activeCredential(user);
        if (scenario.equals("missing")) credentialRows.clear();
        if (scenario.equals("inactive")) credential.revoke(false);
        assertThatThrownBy(() -> service.reauthenticate(scenario.equals("password") ? "wrong" : "password-fixture",
                scenario.equals("otp") ? "000000" : "081804")).isInstanceOf(MfaRejectedException.class);
        assertThat(challengeRows).isEmpty();
        if (scenario.equals("password") || scenario.equals("otp")) assertThat(credential.failures()).isEqualTo(1);
        verifyNoInteractions(refreshTokens, audit);
    }

    /**
     * 로그인 실패 잠금은 이미 받은 세션을 끊지 않는다. 그 세션은 다시 로그인하지 않아 잠금 표시가 남은 채
     * 잠금 시간을 넘길 수 있다 — 표시만 보면 재인증이 다음 로그인이나 관리자 해제 전까지 계속 거부됐다(Codex 검토 지적).
     */
    @Test
    void failureLockBlocksReauthenticationOnlyDuringTheLockWindow() {
        activeCredential(user);
        user.lockAccount();

        assertThatThrownBy(() -> service.reauthenticate("password-fixture", "081804")).isInstanceOf(MfaRejectedException.class);
        assertThat(user.isLocked()).isTrue();
        assertThat(challengeRows).isEmpty();

        org.springframework.test.util.ReflectionTestUtils.setField(user, "lckLastPnttm",
                java.time.LocalDateTime.now().minusMinutes(16));
        MfaResults.Reauthentication proof = service.reauthenticate("password-fixture", "081804");

        assertThat(proof.reauthToken()).isNotBlank();
        assertThat(user.isLocked()).isFalse();
        assertThat(user.getLckCnt()).isZero();
    }

    @Test
    void mutationProofRequiresSameActorAndReauthPurpose() {
        MfaCredential credential = activeCredential(user);
        String login = challenge(credential, Purpose.LOGIN);
        assertThatThrownBy(() -> service.disable(login, IP)).isInstanceOf(MfaRejectedException.class);
        String proof = challenge(credential, Purpose.REAUTH);
        authenticate("OTHER_SUBJECT");
        assertThatThrownBy(() -> service.regenerateRecoveryCodes(proof, IP)).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.disable(proof, IP)).isInstanceOf(MfaRejectedException.class);
        assertThat(credential.isActive()).isTrue();
        assertThat(stored(proof).getUsedAt()).isNull();
        verifyNoInteractions(refreshTokens, audit);
    }

    @Test
    void expiredReauthenticationCannotDisableOrRegenerateCodes() {
        MfaCredential credential = activeCredential(user);
        String proof = service.reauthenticate("password-fixture", "081804").reauthToken();
        advance(300);
        assertThatThrownBy(() -> service.disable(proof, IP)).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.regenerateRecoveryCodes(proof, IP)).isInstanceOf(MfaRejectedException.class);
        assertThat(credential.isActive()).isTrue();
        assertThat(stored(proof).getUsedAt()).isNull();
        verifyNoInteractions(refreshTokens, audit);
    }

    @Test
    void optionalDisableRevokesCredentialCodesChallengesAndRefreshTokens() {
        MfaCredential credential = activeCredential(user);
        String version = credential.getCredentialVersion();
        recovery(credential, opaqueTokens.recoveryCode());
        String proof = challenge(credential, Purpose.REAUTH);
        MfaChallenge stored = stored(proof);
        service.disable(proof, IP);
        assertThat(stored.getUsedAt()).isEqualTo(stored(now));
        assertThat(credential.getState()).isEqualTo("NONE");
        assertThat(credential.getCredentialVersion()).isNotEqualTo(version);
        assertThat(credential.getEncryptedSecret()).isNull();
        assertThat(challengeRows).isEmpty();
        assertThat(recoveryRows).isEmpty();
        verify(refreshTokens).deleteAllByEsntlIdIn(List.of(SUBJECT));
        verify(audit).recordMutation("MFA_DISABLE", SUBJECT);
    }

    @Test
    void enforcedProtectedAccountCannotDisableButOrdinaryAccountCan() {
        replaceService(configuredSettings(true));
        MfaCredential credential = activeCredential(user);
        String proof = challenge(credential, Purpose.REAUTH);
        when(snapshots.load(SUBJECT)).thenReturn(new AuthorizationSnapshotService.Snapshot(List.of(), List.of("USER_PASSWORD"), "v"));
        assertThatThrownBy(() -> service.disable(proof, IP)).isInstanceOfSatisfying(BusinessException.class,
                e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
        assertThat(stored(proof).getUsedAt()).isNull();
        assertThat(credential.isActive()).isTrue();
        when(snapshots.load(SUBJECT)).thenReturn(new AuthorizationSnapshotService.Snapshot(List.of(), List.of("MFA_RECOVER"), "v"));
        service.disable(proof, IP);
        assertThat(credential.getState()).isEqualTo("NONE");
    }

    @ParameterizedTest
    @ValueSource(strings = {"dedicated-permission", "protected-target"})
    void administrativeRecoveryHonorsBothAuthorizationDenialsBeforeAnyMutation(String denial) {
        MfaCredential actor = activeCredential(user);
        User target = addUser("TARGET_SUBJECT", "target.login");
        MfaCredential targetCredential = activeCredential(target);
        String originalVersion = targetCredential.getCredentialVersion();
        String proof = challenge(actor, Purpose.REAUTH);
        if (denial.equals("dedicated-permission")) {
            doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED)).when(administration).lockAndAuthorize("MFA_RECOVER");
        } else {
            doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED)).when(administration).authorizeProtectedAccountChange(target.getEsntlId());
        }
        assertThatThrownBy(() -> service.recoverAccount(proof, target.getEsntlId(), "TICKET-2026-001", IP)).isInstanceOf(BusinessException.class);
        assertThat(targetCredential.getCredentialVersion()).isEqualTo(originalVersion);
        assertThat(targetCredential.isActive()).isTrue();
        assertThat(stored(proof).getUsedAt()).isNull();
        verifyNoInteractions(refreshTokens, audit);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {" ", "contains space", "ticket\nforged"})
    void administrativeRecoveryRequiresNonSensitiveApprovalReference(String reference) {
        assertThatThrownBy(() -> service.recoverAccount(opaqueTokens.challenge(), "TARGET_SUBJECT", reference, IP))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
        verifyNoInteractions(users, credentials, refreshTokens, audit);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void administrativeRecoveryRejectsSelfAndConsumesFreshProofForDifferentAccount(boolean targetEnrolled) {
        MfaCredential actor = activeCredential(user);
        User target = addUser("TARGET_SUBJECT", "target.login");
        if (targetEnrolled) recovery(activeCredential(target), opaqueTokens.recoveryCode());
        String proof = challenge(actor, Purpose.REAUTH);
        MfaChallenge approval = stored(proof);
        assertThatThrownBy(() -> service.recoverAccount(proof, SUBJECT, "TICKET-2026-001", IP)).isInstanceOf(BusinessException.class);
        assertThat(approval.getUsedAt()).isNull();
        service.recoverAccount(proof, target.getEsntlId(), "TICKET-2026-001", IP);
        assertThat(credentialRows.get(target.getEsntlId()).requiresEnrollment()).isTrue();
        assertThat(credentialRows.get(target.getEsntlId()).getEncryptedSecret()).isNull();
        assertThat(recoveryRows).isEmpty();
        assertThat(approval.getUsedAt()).isEqualTo(stored(now));
        assertThat(actor.isActive()).isTrue();
        var order = inOrder(administration, audit);
        order.verify(administration).lockAndAuthorize("MFA_RECOVER");
        order.verify(administration).authorizeProtectedAccountChange(SUBJECT);
        order.verify(administration).lockAndAuthorize("MFA_RECOVER");
        order.verify(administration).authorizeProtectedAccountChange(target.getEsntlId());
        order.verify(audit).recordMfaRecovery(target.getEsntlId(), "TICKET-2026-001");
        verify(refreshTokens).deleteAllByEsntlIdIn(List.of(target.getEsntlId()));
        assertThatThrownBy(() -> service.recoverAccount(proof, target.getEsntlId(), "TICKET-2026-002", IP)).isInstanceOf(MfaRejectedException.class);
    }

    @Test
    void passwordChangeInvalidatesOutstandingChallengesWithoutDisablingMfa() {
        MfaCredential credential = activeCredential(user);
        String version = credential.getCredentialVersion();
        challenge(credential, Purpose.LOGIN);
        service.passwordChanged(new UserCredentialsChangedEvent(SUBJECT));
        assertThat(challengeRows).isEmpty();
        assertThat(credential.isActive()).isTrue();
        assertThat(credential.getCredentialVersion()).isEqualTo(version);
        verifyNoInteractions(refreshTokens, recoveryCodes, audit);
    }

    @Test
    void standaloneStartEnrollmentAndReauthenticateRunBcryptOutsideTransactionsAndCommitFailures() {
        var txManager = new RecordingTransactionManager();
        replaceService(settings, txManager);
        when(users.findById(SUBJECT)).thenAnswer(i -> Optional.ofNullable(userRows.get(i.getArgument(0))));
        java.util.List<Boolean> txStatesDuringMatches = new java.util.ArrayList<>();
        when(passwords.matches(anyString(), anyString())).thenAnswer(inv -> {
            txStatesDuringMatches.add(org.springframework.transaction.support.TransactionSynchronizationManager
                    .isActualTransactionActive());
            return "password-fixture".equals(inv.getArgument(0)) && "hash-fixture".equals(inv.getArgument(1));
        });

        assertThatThrownBy(() -> service.startEnrollment("wrong-password"))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(credentialRows.get(SUBJECT).failures()).isEqualTo(1);
        assertThat(txStatesDuringMatches).containsExactly(false);
        assertThat(txManager.commits).isEqualTo(2);
        assertThat(txManager.rollbacks).isZero();

        MfaResults.Enrollment enrolled = service.startEnrollment("password-fixture");
        assertThat(txStatesDuringMatches).containsExactly(false, false);
        assertThat(txManager.commits).isEqualTo(4);

        credentialRows.get(SUBJECT).activate();
        assertThatThrownBy(() -> service.reauthenticate("wrong-password", code(enrolled.secret())))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(credentialRows.get(SUBJECT).failures()).isEqualTo(2);
        assertThat(txStatesDuringMatches).containsExactly(false, false, false);
        assertThat(txManager.commits).isEqualTo(6);

        assertThatThrownBy(() -> service.reauthenticate("password-fixture", "000000"))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(credentialRows.get(SUBJECT).failures()).isEqualTo(3);
        assertThat(txStatesDuringMatches).containsExactly(false, false, false, false);
        assertThat(txManager.commits).isEqualTo(8);

        MfaResults.Reauthentication reauth = service.reauthenticate("password-fixture", code(enrolled.secret()));
        assertThat(reauth.reauthToken()).isNotBlank();
        assertThat(txStatesDuringMatches).containsExactly(false, false, false, false, false);
        assertThat(txManager.readOnlyFlags).containsExactly(
                true, false, true, false, true, false, true, false, true, false);
        assertThat(txManager.commits).isEqualTo(10);
        assertThat(txManager.rollbacks).isZero();
    }

    @Test
    void standalonePrechecksRespectActiveAndExpiredUserFailureLocks() {
        var txManager = new RecordingTransactionManager();
        replaceService(settings, txManager);
        when(users.findById(SUBJECT)).thenAnswer(i -> Optional.ofNullable(userRows.get(i.getArgument(0))));
        when(passwords.matches(anyString(), anyString())).thenAnswer(inv -> {
            assertThat(org.springframework.transaction.support.TransactionSynchronizationManager
                    .isActualTransactionActive()).isFalse();
            return "password-fixture".equals(inv.getArgument(0)) && "hash-fixture".equals(inv.getArgument(1));
        });

        MfaCredential cred = activeCredential(user);
        user.lockAccount();

        assertThatThrownBy(() -> service.reauthenticate("password-fixture", code(RFC6238_SHA1_BASE32_VECTOR)))
                .isInstanceOf(MfaRejectedException.class);
        cred.revoke(false);
        assertThatThrownBy(() -> service.startEnrollment("password-fixture"))
                .isInstanceOf(MfaRejectedException.class);
        verify(passwords, never()).matches(anyString(), anyString());

        ReflectionTestUtils.setField(user, "lckLastPnttm", LocalDateTime.now().minusMinutes(16));
        MfaResults.Enrollment enrolled = service.startEnrollment("password-fixture");
        assertThat(enrolled.secret()).isNotBlank();
        assertThat(user.isLocked()).isFalse();

        credentialRows.get(SUBJECT).activate();
        user.lockAccount();
        ReflectionTestUtils.setField(user, "lckLastPnttm", LocalDateTime.now().minusMinutes(16));
        MfaResults.Reauthentication proof = service.reauthenticate("password-fixture", code(enrolled.secret()));
        assertThat(proof.reauthToken()).isNotBlank();
        assertThat(user.isLocked()).isFalse();
        assertThat(txManager.readOnlyFlags).containsExactly(true, true, true, false, true, false);
        assertThat(txManager.commits).isEqualTo(4);
        assertThat(txManager.rollbacks).isEqualTo(2);
    }

    @Test
    void standalonePasswordVerificationFallsBackOnConcurrentHashChange() {
        var txManager = new RecordingTransactionManager();
        replaceService(settings, txManager);
        when(users.findById(SUBJECT)).thenAnswer(i -> Optional.ofNullable(userRows.get(i.getArgument(0))));
        when(passwords.matches("new-password-fixture", "new-hash-fixture")).thenReturn(true);
        doAnswer(inv -> {
            user.updatePassword("new-hash-fixture");
            return null;
        }).when(users).refreshForUpdate(user);

        MfaResults.Enrollment enrolled = service.startEnrollment("new-password-fixture");
        assertThat(enrolled.secret()).isNotBlank();
        credentialRows.get(SUBJECT).activate();

        doAnswer(inv -> {
            user.updatePassword("rotated-hash-fixture");
            return null;
        }).when(users).refreshForUpdate(user);

        assertThatThrownBy(() -> service.reauthenticate("new-password-fixture", code(enrolled.secret())))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(credentialRows.get(SUBJECT).failures()).isEqualTo(1);
        assertThat(txManager.commits).isEqualTo(4);
        assertThat(txManager.rollbacks).isZero();
    }

    @Test
    void standalonePrechecksRejectUnavailableStatesBeforeRunningBcrypt() {
        var txManager = new RecordingTransactionManager();
        replaceService(settings, txManager);
        when(users.findById(SUBJECT)).thenAnswer(i -> Optional.ofNullable(userRows.get(i.getArgument(0))));

        // Reauthentication without credential or inactive credential
        assertThatThrownBy(() -> service.reauthenticate("password-fixture", "000000"))
                .isInstanceOf(MfaRejectedException.class);

        MfaCredential cred = MfaCredential.create(SUBJECT);
        ReflectionTestUtils.setField(cred, "id", nextCredentialId++);
        credentialRows.put(SUBJECT, cred);
        assertThatThrownBy(() -> service.reauthenticate("password-fixture", "000000"))
                .isInstanceOf(MfaRejectedException.class);

        // Active credential: startEnrollment rejects with BusinessException, active lock rejects on reauth
        cred = activeCredential(user);
        assertThatThrownBy(() -> service.startEnrollment("password-fixture"))
                .isInstanceOfSatisfying(BusinessException.class,
                        ex -> assertThat(ex.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));

        ReflectionTestUtils.setField(cred, "lockedAt", ServiceTime.toLocal(now));
        assertThatThrownBy(() -> service.reauthenticate("password-fixture", "000000"))
                .isInstanceOf(MfaRejectedException.class);

        // Credential locked during startEnrollment
        cred.revoke(false);
        ReflectionTestUtils.setField(cred, "lockedAt", ServiceTime.toLocal(now));
        assertThatThrownBy(() -> service.startEnrollment("password-fixture"))
                .isInstanceOf(MfaRejectedException.class);

        // Inactive or locked user rejects both startEnrollment and reauthenticate before bcrypt
        user.lockAccount();
        assertThatThrownBy(() -> service.startEnrollment("password-fixture")).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.reauthenticate("password-fixture", "000000")).isInstanceOf(MfaRejectedException.class);
        user.updateStatus("D");
        assertThatThrownBy(() -> service.startEnrollment("password-fixture")).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.reauthenticate("password-fixture", "000000")).isInstanceOf(MfaRejectedException.class);

        verify(passwords, never()).matches(anyString(), anyString());
    }

    @Test
    void outerTransactionJoinsSingleTransactionPathWithoutPreverifySplit() {
        var txManager = new RecordingTransactionManager();
        replaceService(settings, txManager);
        java.util.List<Boolean> txStatesDuringMatches = new java.util.ArrayList<>();
        when(passwords.matches(anyString(), anyString())).thenAnswer(inv -> {
            txStatesDuringMatches.add(org.springframework.transaction.support.TransactionSynchronizationManager
                    .isActualTransactionActive());
            return "password-fixture".equals(inv.getArgument(0)) && "hash-fixture".equals(inv.getArgument(1));
        });

        var txTemplate = new org.springframework.transaction.support.TransactionTemplate(txManager);
        MfaResults.Enrollment enrolled = txTemplate.execute(status -> service.startEnrollment("password-fixture"));
        credentialRows.get(SUBJECT).activate();
        MfaResults.Reauthentication reauth = txTemplate
                .execute(status -> service.reauthenticate("password-fixture", code(enrolled.secret())));

        assertThat(reauth.reauthToken()).isNotBlank();
        assertThat(txStatesDuringMatches).containsExactly(true, true);
        assertThat(txManager.commits).isEqualTo(2);
        verify(users, never()).findById(anyString());
    }

    @Test
    void siteSwitchOffIssuesPasswordOnlyLoginForAnAccountThatIsEnrolledProtectedAndLegacyOtpFlagged() {
        replaceService(configuredSettings(true));
        when(snapshots.load(SUBJECT)).thenReturn(new AuthorizationSnapshotService.Snapshot(
                List.of("ROLE_ADMIN"), List.of("AUTHRT_GRANT"), "authorization-fixture"));
        MfaCredential credential = activeCredential(user);
        recovery(credential, opaqueTokens.recoveryCode());
        String version = credential.getCredentialVersion();
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);

        assertThat(service.beginLogin(principal(user), false)).isNull();
        assertThat(service.beginLogin(principal(user), true)).isNull();

        // 등록 정보는 그대로 남는다 — 다시 켜면 곧바로 쓴다.
        assertThat(credential.isActive()).isTrue();
        assertThat(credential.getCredentialVersion()).isEqualTo(version);
        assertThat(recoveryRows).hasSize(1);
        assertThat(challengeRows).isEmpty();
        assertThat(service.status()).isEqualTo(new MfaResults.Status(true, false, true, 1, false));
        verifyNoInteractions(refreshTokens, audit);

        siteRow.use(true);
        assertThat(service.beginLogin(principal(user), false).stage()).isEqualTo("MFA_REQUIRED");
        assertThat(service.status()).isEqualTo(new MfaResults.Status(true, true, true, 1, true));
    }

    @Test
    void siteSwitchOffStillRejectsALoginWhosePasswordChangedAfterVerification() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);
        CustomUserDetails verified = principal(user);
        user.updatePassword("rotated-hash-fixture");

        assertThatThrownBy(() -> service.beginLogin(verified, false)).isInstanceOf(MfaRejectedException.class);
    }

    @Test
    void siteSwitchOffRefusesEnrollmentDisableAndRecoveryCodeRegeneration() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);
        assertThatThrownBy(() -> service.startEnrollment("wrong-password")).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.SITE_DISABLED));
        // 꺼져 있으면 비밀번호를 보기 전에 거부한다 — 실패 횟수를 담을 행도 만들지 않는다.
        assertThat(credentialRows).isEmpty();
        verify(passwords, never()).matches(anyString(), anyString());

        MfaCredential credential = activeCredential(user);
        String proof = challenge(credential, Purpose.REAUTH);
        assertThatThrownBy(() -> service.disable(proof, IP)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.SITE_DISABLED));
        assertThatThrownBy(() -> service.regenerateRecoveryCodes(proof, IP)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.SITE_DISABLED));

        assertThat(credential.isActive()).isTrue();
        assertThat(stored(proof).getUsedAt()).isNull();
        verifyNoInteractions(refreshTokens, audit);

        // 켜져 있으면 같은 증명으로 해제된다 — 거부 사유가 스위치였음을 확인한다.
        siteRow.use(true);
        service.disable(proof, IP);
        assertThat(credential.isActive()).isFalse();
    }

    @Test
    void siteSwitchOffMovesALegacyOtpOnlyAccountToRequiredEnrollmentSoItsSessionIsRejectedOnceBackOn() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);

        // 과거 OTP 플래그는 로그인할 때만 읽힌다. 꺼진 동안의 로그인이 재등록 의무를 자격에 남겨야, 다시 켠 뒤 요청마다 보는 판정이 이 세션을 거부한다.
        assertThat(service.beginLogin(principal(user), true)).isNull();
        MfaCredential credential = credentialRows.get(SUBJECT);
        assertThat(credential.requiresEnrollment()).isTrue();
        // 세션은 로그인 전에 읽은 자격 버전에 묶인다. 의무를 남기면서 버전을 바꾸면 이 로그인이 받는 세션이 꺼진 동안에도 거부된다.
        assertThat(credential.sessionVersion()).isNull();
        String version = credential.getCredentialVersion();
        assertThat(service.beginLogin(principal(user), true)).isNull();
        assertThat(credential.getCredentialVersion()).isEqualTo(version);
        assertThat(challengeRows).isEmpty();
        verifyNoInteractions(refreshTokens, audit);

        siteRow.use(true);
        assertThat(service.beginLogin(principal(user), false).stage()).isEqualTo("ENROLLMENT_REQUIRED");
    }

    @Test
    void siteSwitchOffLeavesAnAccountWithoutTheLegacyOtpFlagUntouched() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);

        assertThat(service.beginLogin(principal(user), false)).isNull();
        assertThat(credentialRows).isEmpty();
    }

    @Test
    void siteSwitchOffRefusesToFinishAnEnrollmentStartedBeforeItWasTurnedOff() {
        MfaResults.Enrollment start = service.startEnrollment("password-fixture");
        MfaCredential credential = credentialRows.get(SUBJECT);
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);

        assertThatThrownBy(() -> service.prepareEnrollment(start.challengeToken(), IP)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.SITE_DISABLED));
        assertThatThrownBy(() -> service.confirmEnrollment(start.challengeToken(), code(start.secret()), IP)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.SITE_DISABLED));
        assertThat(credential.getState()).isEqualTo("PENDING");
        assertThat(stored(start.challengeToken()).getUsedAt()).isNull();
        assertThat(recoveryRows).isEmpty();
        verify(audit, never()).recordMutation("MFA_ENROLL", SUBJECT);
        // 유효한 도전이 없는 호출에는 켜져 있을 때와 같은 거부를 준다 — 로그인하지 않고는 응답으로 스위치 상태를 읽지 못한다.
        String unknown = opaqueTokens.challenge();
        assertThatThrownBy(() -> service.prepareEnrollment(unknown, IP)).isInstanceOf(MfaRejectedException.class);
        assertThatThrownBy(() -> service.confirmEnrollment(unknown, "000000", IP)).isInstanceOf(MfaRejectedException.class);

        // 다시 켜면 유효 시간이 남은 같은 등록을 이어서 마칠 수 있다.
        siteRow.use(true);
        assertThat(service.confirmEnrollment(start.challengeToken(), code(start.secret()), IP).recoveryCodes()).hasSize(10);
    }

    @Test
    void siteSwitchOffKeepsAnEnrollmentInProgressWhenALegacyOtpLoginMarksTheObligation() {
        MfaResults.Enrollment start = service.startEnrollment("password-fixture");
        MfaCredential credential = credentialRows.get(SUBJECT);
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);

        // 꺼진 동안의 종전 OTP 로그인은 의무만 남긴다 — 진행 중이던 등록의 비밀과 도전은 건드리지 않는다.
        assertThat(service.beginLogin(principal(user), true)).isNull();
        assertThat(credential.getState()).isEqualTo("RECOVER");
        assertThat(stored(start.challengeToken()).getUsedAt()).isNull();

        siteRow.use(true);
        assertThat(service.confirmEnrollment(start.challengeToken(), code(start.secret()), IP).recoveryCodes()).hasSize(10);
        assertThat(credential.isActive()).isTrue();
    }

    @Test
    void aLegacyOtpFlaggedAccountCannotDisableBecauseItsNextLoginWouldDemandEnrollmentAgain() {
        when(users.findById(SUBJECT)).thenAnswer(i -> Optional.ofNullable(userRows.get(i.getArgument(0))));
        when(loginPolicies.legacyOtpRequired(LOGIN_ID)).thenReturn(true);
        MfaCredential credential = activeCredential(user);
        String proof = challenge(credential, Purpose.REAUTH);

        assertThat(service.status().required()).isTrue();
        assertThatThrownBy(() -> service.disable(proof, IP)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
        assertThat(credential.isActive()).isTrue();
        assertThat(stored(proof).getUsedAt()).isNull();
        verifyNoInteractions(refreshTokens, audit);

        // 관리자가 표시를 걷으면 스스로 등록한 계정과 같아진다.
        when(loginPolicies.legacyOtpRequired(LOGIN_ID)).thenReturn(false);
        assertThat(service.status().required()).isFalse();
        service.disable(proof, IP);
        assertThat(credential.isActive()).isFalse();
    }

    @Test
    void siteSwitchOffKeepsRecoveryCodesOfALoginStartedBeforeButStillAcceptsTheAuthenticatorCode() {
        MfaCredential credential = activeCredential(user);
        String version = credential.getCredentialVersion();
        String raw = opaqueTokens.recoveryCode();
        MfaRecoveryCode recovery = recovery(credential, raw);
        String token = challenge(credential, Purpose.LOGIN);
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);

        // 복구 코드는 인증앱 등록과 남은 코드를 폐기한다 — 꺼진 동안에는 쓰지 못한다.
        assertThatThrownBy(() -> service.verifyLogin(token, null, raw, IP)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.SITE_DISABLED));
        assertThat(recovery.getUsedAt()).isNull();
        assertThat(credential.isActive()).isTrue();
        assertThat(credential.getCredentialVersion()).isEqualTo(version);
        assertThat(credential.failures()).isZero();
        assertThat(stored(token).getUsedAt()).isNull();
        verifyNoInteractions(refreshTokens, audit);
        // 유효한 도전이 없는 호출에는 켜져 있을 때와 같은 거부를 준다.
        assertThatThrownBy(() -> service.verifyLogin(opaqueTokens.challenge(), null, raw, IP))
                .isInstanceOf(MfaRejectedException.class);

        // 인증앱 코드 확인은 자격을 바꾸지 않으므로 꺼지기 전에 받은 도전을 그대로 마친다.
        assertThat(service.verifyLogin(token, code(RFC6238_SHA1_BASE32_VECTOR), null, IP).verifiedAt()).isEqualTo(now);
        assertThat(stored(token).getUsedAt()).isEqualTo(stored(now));
    }

    @Test
    void turningTheSiteSwitchOnIsRefusedWithoutAKeyringBeforeThePasswordIsChecked() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);
        replaceService(new MfaSettings("", "", false));

        // 보관 키 없이 켜면 등록한 계정이 로그인하지 못하고, 다시 끄는 데 필요한 인증앱 코드도 확인할 수 없다.
        assertThatThrownBy(() -> service.changeSitePolicy(true, "password-fixture", null)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(MfaErrorCode.UNAVAILABLE));
        assertThat(siteRow.isUsed()).isFalse();
        verify(passwords, never()).matches(anyString(), anyString());
        verifyNoInteractions(audit);
    }

    @Test
    void turningTheSiteSwitchOffNeedsProtectedAdministrationPasswordAndCurrentCode() {
        MfaCredential credential = activeCredential(user);

        assertThatThrownBy(() -> service.changeSitePolicy(false, "password-fixture", null)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
        verifyNoInteractions(administration);

        assertThatThrownBy(() -> service.changeSitePolicy(false, "wrong-password", code(RFC6238_SHA1_BASE32_VECTOR)))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(credential.failures()).isEqualTo(1);
        assertThatThrownBy(() -> service.changeSitePolicy(false, "password-fixture", "000000"))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(credential.failures()).isEqualTo(2);
        assertThat(siteRow).isNull();
        verifyNoInteractions(audit);

        MfaResults.SitePolicy changed = service.changeSitePolicy(false, "password-fixture", code(RFC6238_SHA1_BASE32_VECTOR));

        assertThat(changed.enabled()).isFalse();
        assertThat(siteRow.getStngCd()).isEqualTo(AuthSiteSetting.MFA);
        assertThat(siteRow.isUsed()).isFalse();
        verify(administration, times(3)).lockAndAuthorize("LOGIN_POL_UPDATE");
        verify(administration, times(3)).lockAndAuthorize("AUTHRT_GRANT");
        verify(administration, times(3)).lockAndAuthorize("AUTHRT_ASSIGN");
        verify(audit).recordMutation("MFA_SITE_DISABLE", AuthSiteSetting.MFA);
        verifyNoMoreInteractions(audit);
        // 같은 코드를 다시 쓸 수 없다 — 끄는 데 쓴 코드도 소모된다.
        assertThat(credential.getLastAcceptedStep()).isNotNull();
    }

    @Test
    void turningTheSiteSwitchOffIsDeniedWithoutProtectedAdministrationOrAnEnrolledAuthenticator() {
        activeCredential(user);
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED)).when(administration).lockAndAuthorize("AUTHRT_ASSIGN");
        assertThatThrownBy(() -> service.changeSitePolicy(false, "password-fixture", code(RFC6238_SHA1_BASE32_VECTOR)))
                .isInstanceOfSatisfying(BusinessException.class,
                        e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
        assertThat(siteRow).isNull();
        verifyNoInteractions(audit);

        doNothing().when(administration).lockAndAuthorize("AUTHRT_ASSIGN");
        credentialRows.clear();
        assertThatThrownBy(() -> service.changeSitePolicy(false, "password-fixture", "000000"))
                .isInstanceOf(MfaRejectedException.class);
        MfaCredential pending = MfaCredential.create(SUBJECT);
        ReflectionTestUtils.setField(pending, "id", nextCredentialId++);
        credentialRows.put(SUBJECT, pending);
        assertThatThrownBy(() -> service.changeSitePolicy(false, "password-fixture", "000000"))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(siteRow).isNull();
        verifyNoInteractions(audit);
    }

    @Test
    void turningTheSiteSwitchOnNeedsOnlyThePasswordEvenWithoutAnAuthenticator() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);

        assertThatThrownBy(() -> service.changeSitePolicy(true, "wrong-password", null))
                .isInstanceOf(MfaRejectedException.class);
        assertThat(siteRow.isUsed()).isFalse();
        // 실패 횟수를 담으려고 만든 행은 비밀번호만으로 받은 세션을 끊지 않는다.
        assertThat(credentialRows.get(SUBJECT).failures()).isEqualTo(1);
        assertThat(credentialRows.get(SUBJECT).sessionVersion()).isNull();
        verifyNoInteractions(audit);

        MfaResults.SitePolicy changed = service.changeSitePolicy(true, "password-fixture", null);

        assertThat(changed.enabled()).isTrue();
        assertThat(siteRow.isUsed()).isTrue();
        assertThat(credentialRows.get(SUBJECT).isActive()).isFalse();
        assertThat(credentialRows.get(SUBJECT).failures()).isZero();
        verify(administration, times(2)).lockAndAuthorize("LOGIN_POL_UPDATE");
        verify(administration, never()).lockAndAuthorize("AUTHRT_GRANT");
        verify(administration, never()).lockAndAuthorize("AUTHRT_ASSIGN");
        verify(audit).recordMutation("MFA_SITE_ENABLE", AuthSiteSetting.MFA);
        verifyNoMoreInteractions(audit);
    }

    @Test
    void turningTheSiteSwitchOnIsRefusedWhileTheAdministratorIsLockedOrInactive() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);
        MfaCredential credential = activeCredential(user);
        ReflectionTestUtils.setField(credential, "lockedAt", ServiceTime.toLocal(now));
        assertThatThrownBy(() -> service.changeSitePolicy(true, "password-fixture", null))
                .isInstanceOf(MfaRejectedException.class);

        ReflectionTestUtils.setField(credential, "lockedAt", null);
        user.updateStatus("D");
        assertThatThrownBy(() -> service.changeSitePolicy(true, "password-fixture", null))
                .isInstanceOf(MfaRejectedException.class);

        assertThat(siteRow.isUsed()).isFalse();
        verifyNoInteractions(audit);
    }

    @Test
    void turningTheSiteSwitchOnPreservesFailuresOnAnActiveCredential() {
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);
        MfaCredential credential = activeCredential(user);
        credential.recordFailure(ServiceTime.toLocal(now));
        assertThat(credential.failures()).isEqualTo(1);

        service.changeSitePolicy(true, "password-fixture", null);

        assertThat(siteRow.isUsed()).isTrue();
        assertThat(credential.failures()).isEqualTo(1);
    }

    @Test
    void changingTheSiteSwitchToItsCurrentStateIsAConflictThatCountsNoFailureAndWritesNoAudit() {
        activeCredential(user);
        assertThatThrownBy(() -> service.changeSitePolicy(true, "password-fixture", null)).isInstanceOfSatisfying(
                BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION));

        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);
        assertThatThrownBy(() -> service.changeSitePolicy(false, "password-fixture", code(RFC6238_SHA1_BASE32_VECTOR)))
                .isInstanceOfSatisfying(BusinessException.class,
                        e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION));

        assertThat(siteRow.isUsed()).isFalse();
        assertThat(credentialRows.get(SUBJECT).failures()).isZero();
        verifyNoInteractions(audit);
    }

    @Test
    void standaloneSiteSwitchChangeVerifiesThePasswordOutsideTheWriteTransaction() {
        var txManager = new RecordingTransactionManager();
        replaceService(settings, txManager);
        when(users.findById(SUBJECT)).thenAnswer(i -> Optional.ofNullable(userRows.get(i.getArgument(0))));
        activeCredential(user);
        java.util.List<Boolean> txStatesDuringMatches = new java.util.ArrayList<>();
        when(passwords.matches(anyString(), anyString())).thenAnswer(inv -> {
            txStatesDuringMatches.add(org.springframework.transaction.support.TransactionSynchronizationManager
                    .isActualTransactionActive());
            return "password-fixture".equals(inv.getArgument(0)) && "hash-fixture".equals(inv.getArgument(1));
        });

        service.changeSitePolicy(false, "password-fixture", code(RFC6238_SHA1_BASE32_VECTOR));
        advance(60);
        service.changeSitePolicy(true, "password-fixture", null);
        // 거부는 실패 횟수를 커밋한 뒤 다시 던진다.
        assertThatThrownBy(() -> service.changeSitePolicy(false, "wrong-password", code(RFC6238_SHA1_BASE32_VECTOR)))
                .isInstanceOf(MfaRejectedException.class);

        assertThat(txStatesDuringMatches).containsExactly(false, false, false);
        assertThat(txManager.readOnlyFlags).containsExactly(true, false, true, false, true, false);
        assertThat(txManager.commits).isEqualTo(6);
        assertThat(txManager.rollbacks).isZero();
        assertThat(credentialRows.get(SUBJECT).failures()).isEqualTo(1);
    }

    @Test
    void sitePolicyCountsRequiredAccountsOnlyWhenTheDeploymentRequiresProtectedAccounts() {
        when(credentials.countActiveOfUsableAccounts()).thenReturn(3L);
        assertThat(service.sitePolicy()).isEqualTo(new MfaResults.SitePolicy(true, false, true, 3, 0, 0, null, null));
        verify(credentials, never()).findEnrollmentOfUsableAccountsHolding(any());

        replaceService(configuredSettings(true));
        when(credentials.findEnrollmentOfUsableAccountsHolding(nuri.business.security.authorization.ProtectedPermissions.CODES))
                .thenReturn(List.of(new Object[] {"ADMIN_ONE", 1}, new Object[] {"ADMIN_TWO", 0L}, new Object[] {"ADMIN_THREE", 0}));
        siteRow = AuthSiteSetting.create(AuthSiteSetting.MFA, false);
        siteRow.setLastMdfrId("policy.admin");
        siteRow.setMdfcnDt(stored(now));

        assertThat(service.sitePolicy()).isEqualTo(
                new MfaResults.SitePolicy(false, true, true, 3, 3, 2, now, "policy.admin"));
    }

    private MfaSettings configuredSettings(boolean requireProtected) {
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        return new MfaSettings("test", "{\"test\":\"" + Base64.getEncoder().encodeToString(key) + "\"}", requireProtected);
    }

    private void replaceService(MfaSettings configured) {
        replaceService(configured, null);
    }

    private void replaceService(MfaSettings configured,
            org.springframework.transaction.PlatformTransactionManager transactionManager) {
        settings = configured;
        service = new MfaService(users, credentials, challenges, recoveryCodes, refreshTokens, snapshots,
                administration, loginPolicies, passwords, settings, new MfaSitePolicy(siteSettings), audit,
                transactionManager);
        service.useClock(Clock.fixed(now, ZoneOffset.UTC));
    }

    private static final class RecordingTransactionManager
            extends org.springframework.transaction.support.AbstractPlatformTransactionManager {
        private final java.util.List<Boolean> readOnlyFlags = new java.util.ArrayList<>();
        private int commits;
        private int rollbacks;

        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, org.springframework.transaction.TransactionDefinition definition) {
            readOnlyFlags.add(definition.isReadOnly());
        }

        @Override
        protected void doCommit(org.springframework.transaction.support.DefaultTransactionStatus status) {
            commits++;
        }

        @Override
        protected void doRollback(org.springframework.transaction.support.DefaultTransactionStatus status) {
            rollbacks++;
        }
    }

    @Test
    void oidcLoginChallengePreservesOriginAcrossVerificationRecoveryAndRejection() {
        var row = activeCredential(user);
        var oidcChallenge = service.beginLogin(principal(user), false, true);
        assertThat(oidcChallenge).isNotNull();
        assertThat(challengeRows).containsKey(MfaOpaqueTokens.oidcChallengeDigest(oidcChallenge.token()))
                .doesNotContainKey(MfaOpaqueTokens.challengeDigest(oidcChallenge.token()));

        // 잘못된 TOTP 코드는 oidc=true 예외를 던진다.
        assertThatThrownBy(() -> service.verifyLogin(oidcChallenge.token(), "000000", null, IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, ex -> {
                    assertThat(ex.getLoginId()).isEqualTo(LOGIN_ID);
                    assertThat(ex.isOidc()).isTrue();
                });

        // 올바른 TOTP 검증은 oidc=true 완료 결과를 반환한다.
        var completed = service.verifyLogin(oidcChallenge.token(), code(RFC6238_SHA1_BASE32_VECTOR), null, IP);
        assertThat(completed.oidc()).isTrue();

        // 복구 코드 후속 등록 도전도 oidc=true 를 유지한다.
        advance(30);
        String rawRecovery = opaqueTokens.recoveryCode();
        recovery(row, rawRecovery);
        var secondOidc = service.beginLogin(principal(user), false, true);
        assertThatThrownBy(() -> service.verifyLogin(secondOidc.token(), null, "bad", IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, ex -> assertThat(ex.isOidc()).isTrue());
        var recoveryStep = service.verifyLogin(secondOidc.token(), null, rawRecovery, IP);
        assertThat(recoveryStep.oidc()).isTrue();
        assertThat(recoveryStep.nextChallenge()).isNotNull();
        assertThat(challengeRows).containsKey(MfaOpaqueTokens.oidcChallengeDigest(recoveryStep.nextChallenge().token()));
        String secret = settings.cipher().decrypt(row.getEncryptedSecret(), row.getSubject(), row.getCredentialVersion());
        var enrolled = service.confirmEnrollment(recoveryStep.nextChallenge().token(), code(secret), IP);
        assertThat(enrolled.oidc()).isTrue();

        // REAUTH 는 OIDC 도전 다이제스트를 받지 않는다.
        var anotherOidc = service.beginLogin(principal(user), false, true);
        assertThatThrownBy(() -> service.disable(anotherOidc.token(), IP))
                .isInstanceOfSatisfying(MfaRejectedException.class, ex -> assertThat(ex.isOidc()).isFalse());

        // 일반 비밀번호 로그인은 oidc=false 다.
        advance(30);
        var passwordChallenge = service.beginLogin(principal(user), false);
        assertThat(challengeRows).containsKey(MfaOpaqueTokens.challengeDigest(passwordChallenge.token()));
        var passwordCompleted = service.verifyLogin(passwordChallenge.token(), code(secret), null, IP);
        assertThat(passwordCompleted.oidc()).isFalse();
    }

    private User addUser(String subject, String loginId) {
        User row = User.builder().esntlId(subject).userId(loginId).userTypeCd("USR03")
                .userNm("synthetic fixture").pswd("hash-fixture").userSttsCd("P").lckYn("N").build();
        userRows.put(subject, row);
        return row;
    }

    private static CustomUserDetails principal(User row) {
        return CustomUserDetails.builder().userId(row.getUserId()).esntlId(row.getEsntlId())
                .password(row.getPswd()).enabled(true).lockAt("N").build();
    }

    private void authenticate(String subject) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(LOGIN_ID).esntlId(subject).enabled(true).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, List.of()));
    }

    private MfaCredential activeCredential(User row) {
        MfaCredential credential = MfaCredential.create(row.getEsntlId());
        ReflectionTestUtils.setField(credential, "id", nextCredentialId++);
        // 서비스의 등록 시작처럼 새 버전으로 등록한다.
        String version = java.util.UUID.randomUUID().toString();
        credential.beginEnrollment(settings.cipher().encrypt(RFC6238_SHA1_BASE32_VECTOR, row.getEsntlId(), version), version);
        credential.activate();
        credentialRows.put(row.getEsntlId(), credential);
        return credential;
    }

    private String challenge(MfaCredential credential, Purpose purpose) {
        String token = opaqueTokens.challenge();
        MfaChallenge row = MfaChallenge.create(credential.getId(), MfaOpaqueTokens.challengeDigest(token), purpose,
                credential.getCredentialVersion(), stored(now), stored(now.plus(MfaChallengePolicy.LIFETIME)));
        challengeRows.put(row.getTokenDigest(), row);
        return token;
    }

    private MfaChallenge stored(String token) { return challengeRows.get(MfaOpaqueTokens.challengeDigest(token)); }

    private MfaRecoveryCode recovery(MfaCredential credential, String raw) {
        MfaRecoveryCode row = MfaRecoveryCode.create(credential.getId(), credential.getCredentialVersion(),
                MfaOpaqueTokens.recoveryDigest(credential.getSubject(), credential.getCredentialVersion(), raw));
        recoveryRows.put(row.getCodeDigest(), row);
        return row;
    }

    private void assertRecoveryCodes(MfaResults.Completion result, MfaCredential credential) {
        assertThat(result.recoveryCodes()).hasSize(10).doesNotHaveDuplicates();
        assertThat(recoveryRows).hasSize(10);
        for (String raw : result.recoveryCodes()) {
            String digest = MfaOpaqueTokens.recoveryDigest(credential.getSubject(), credential.getCredentialVersion(), raw);
            MfaRecoveryCode row = recoveryRows.get(digest);
            assertThat(row).isNotNull();
            assertThat(row.getCodeDigest()).isNotEqualTo(raw);
            assertThat(row.getCredentialVersion()).isEqualTo(result.credentialVersion());
            assertThat(row.getFrstRgtrId()).isEqualTo(LOGIN_ID);
            assertThat(row.getLastMdfrId()).isEqualTo(LOGIN_ID);
            assertThat(row.getUsedAt()).isNull();
        }
    }

    private String code(String secret) {
        return String.format(Locale.ROOT, "%06d", new GoogleAuthenticator().getTotpPassword(secret, now.toEpochMilli()));
    }

    private void advance(long seconds) { now = now.plusSeconds(seconds); service.useClock(Clock.fixed(now, ZoneOffset.UTC)); }
    private static LocalDateTime stored(Instant instant) { return ServiceTime.toLocal(instant); }
}
