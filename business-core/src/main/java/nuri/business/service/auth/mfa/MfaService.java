package nuri.business.service.auth.mfa;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;
import java.util.function.Supplier;
import nuri.business.domain.auth.AuthSiteSetting;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.auth.mfa.*;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.AuthorizationSnapshotService;
import nuri.business.security.authorization.ProtectedPermissions;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.auth.mfa.MfaResults.*;
import nuri.business.service.login.LoginPolicyManageService;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.event.UserCredentialsChangedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.domain.common.BaseEntity;
import nuri.foundation.security.mfa.MfaChallengePolicy;
import nuri.foundation.security.mfa.MfaChallengePolicy.Purpose;
import nuri.foundation.security.mfa.MfaOpaqueTokens;
import nuri.foundation.security.mfa.TotpVerifier;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 사용자 행→자격 행 순서의 잠금으로 모든 도전·OTP counter·복구코드 소모를 직렬화한다.
 * 실패 횟수는 인증 거부에도 커밋한다. 정상 JWT 발급은 AuthService의 완료 경로만 담당한다.
 */
@Service
@Transactional(readOnly = true)
public class MfaService {
    private final UserRepository users;
    private final MfaCredentialRepository credentials;
    private final MfaChallengeRepository challenges;
    private final MfaRecoveryCodeRepository recoveryCodes;
    private final RefreshTokenRepository refreshTokens;
    private final AuthorizationSnapshotService snapshots;
    private final AuthorizationAdministrationService administration;
    private final LoginPolicyManageService loginPolicies;
    private final PasswordEncoder passwordEncoder;
    private final MfaSettings settings;
    private final MfaSitePolicy sitePolicy;
    private final SensitiveAuditPort sensitiveAudit;
    private final PlatformTransactionManager transactionManager;
    private final TotpVerifier totp = new TotpVerifier();
    private final MfaOpaqueTokens tokens = new MfaOpaqueTokens();
    private Clock clock = ServiceTime.clock();

    public MfaService(UserRepository users, MfaCredentialRepository credentials, MfaChallengeRepository challenges,
            MfaRecoveryCodeRepository recoveryCodes, RefreshTokenRepository refreshTokens,
            AuthorizationSnapshotService snapshots, AuthorizationAdministrationService administration,
            LoginPolicyManageService loginPolicies, PasswordEncoder passwordEncoder, MfaSettings settings,
            MfaSitePolicy sitePolicy, SensitiveAuditPort sensitiveAudit) {
        this(users, credentials, challenges, recoveryCodes, refreshTokens, snapshots, administration, loginPolicies,
                passwordEncoder, settings, sitePolicy, sensitiveAudit, null);
    }

    @Autowired
    public MfaService(UserRepository users, MfaCredentialRepository credentials, MfaChallengeRepository challenges,
            MfaRecoveryCodeRepository recoveryCodes, RefreshTokenRepository refreshTokens,
            AuthorizationSnapshotService snapshots, AuthorizationAdministrationService administration,
            LoginPolicyManageService loginPolicies, PasswordEncoder passwordEncoder, MfaSettings settings,
            MfaSitePolicy sitePolicy,
            SensitiveAuditPort sensitiveAudit,
            PlatformTransactionManager transactionManager) {
        this.users = users;
        this.credentials = credentials;
        this.challenges = challenges;
        this.recoveryCodes = recoveryCodes;
        this.refreshTokens = refreshTokens;
        this.snapshots = snapshots;
        this.administration = administration;
        this.loginPolicies = loginPolicies;
        this.passwordEncoder = passwordEncoder;
        this.settings = settings;
        this.sitePolicy = sitePolicy;
        this.sensitiveAudit = sensitiveAudit;
        this.transactionManager = transactionManager;
    }

    /** 로그인 인증과 같은 연속 실패 잠금 시간(분). 지나면 잠금을 푼다. */
    @Value("${nuri.security.login.lock-minutes:15}")
    private long lockMinutes = 15;

    void useClock(Clock clock) { this.clock = Objects.requireNonNull(clock); }

    public Status status() {
        String subject = currentSubject();
        var credential = credentials.findBySubject(subject).orElse(null);
        boolean siteEnabled = sitePolicy.enabled();
        // required 는 스스로 해제할 수 없는 계정만 참이다. 스스로 등록한 계정은 해제할 수 있다.
        boolean required = siteEnabled && (enrollmentEnforced(subject) || users.findById(subject)
                .map(user -> loginPolicies.legacyOtpRequired(user.getUserId())).orElse(false));
        return new Status(credential != null && credential.isActive(), required,
                settings.available(), credential == null ? 0 : recoveryCodes.countByCredentialIdAndUsedAtIsNull(credential.getId()),
                siteEnabled);
    }

    /** 사이트 전체 2단계 인증의 현재 상태와 등록 현황. 필수 대상은 배포 설정이 보호 계정을 필수로 둘 때만 센다. */
    public SitePolicy sitePolicy() {
        AuthSiteSetting setting = sitePolicy.current().orElse(null);
        boolean protectedRequired = settings.requireProtected();
        long requiredAccounts = 0;
        long requiredNotEnrolled = 0;
        if (protectedRequired) {
            for (Object[] account : credentials.findEnrollmentOfUsableAccountsHolding(ProtectedPermissions.CODES)) {
                requiredAccounts++;
                if (((Number) account[1]).intValue() == 0) requiredNotEnrolled++;
            }
        }
        return new SitePolicy(setting == null || setting.isUsed(), protectedRequired, settings.available(),
                credentials.countActiveOfUsableAccounts(), requiredAccounts, requiredNotEnrolled,
                setting == null ? null : instant(setting.getMdfcnDt()), setting == null ? null : setting.getLastMdfrId());
    }

    /**
     * 사이트 전체 2단계 인증을 켜거나 끈다. 끄면 보호 계정까지 비밀번호만으로 로그인하므로, 보호 계정을 바꿀 수 있는 사람
     * (권한 설정·권한 배정)만 끌 수 있고 본인의 비밀번호와 인증앱 코드를 함께 확인한다. 켜는 것은 보호를 되돌리는 일이고
     * 꺼져 있는 동안에는 인증앱이 없는 관리자도 있을 수 있어 비밀번호만 확인한다.
     *
     * <p>다시 켠 뒤 비밀번호만으로 받은 세션을 따로 지우지 않는다 — 요청마다 다시 읽는 필수 여부가 그 토큰을 거부한다.
     */
    @Transactional(propagation = Propagation.SUPPORTS, noRollbackFor = MfaRejectedException.class)
    public SitePolicy changeSitePolicy(boolean enabled, String password, String code) {
        if (!enabled && code == null) throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        // 보관 키 없이 켜면 등록한 계정이 로그인하지 못하고, 다시 끄는 데 필요한 인증앱 코드도 확인할 수 없다.
        if (enabled) settings.cipher();
        PreverifiedPassword preverified = enabled
                ? preverifyPasswordOfUsableAccount(password)
                : preverifyPasswordForReauthentication(password);
        return executeWriteCommittingRejection(() -> {
            administration.lockAndAuthorize("LOGIN_POL_UPDATE");
            if (!enabled) {
                administration.lockAndAuthorize("AUTHRT_GRANT");
                administration.lockAndAuthorize("AUTHRT_ASSIGN");
            }
            if (sitePolicy.enabled() == enabled) throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION);
            User user = lockUser(currentSubject());
            MfaCredential credential = lockCredential(user, enabled);
            if (credential == null || (!enabled && !credential.isActive())) throw new MfaRejectedException();
            assertNotLocked(credential);
            verifyPassword(user, credential, password, preverified);
            if (enabled) {
                if (!credential.isActive()) credential.clearFailures();
            } else {
                verifyTotp(user, credential, null, code);
            }
            sitePolicy.change(enabled);
            sensitiveAudit.recordMutation(enabled ? "MFA_SITE_ENABLE" : "MFA_SITE_DISABLE", AuthSiteSetting.MFA);
            return sitePolicy();
        });
    }

    /** 비밀번호 검증 뒤 호출한다. null은 MFA가 필요 없는 현재 자격만 의미한다. */
    @Transactional(noRollbackFor = MfaRejectedException.class)
    public Challenge beginLogin(CustomUserDetails verifiedPrincipal, boolean legacyOtpRequired) {
        return beginLogin(verifiedPrincipal, legacyOtpRequired, false);
    }

    /** 비밀번호 또는 OIDC 검증 뒤 호출한다. {@code oidc} 가 참이면 도메인 분리 다이제스트로 기원을 기록한다. */
    @Transactional(noRollbackFor = MfaRejectedException.class)
    public Challenge beginLogin(CustomUserDetails verifiedPrincipal, boolean legacyOtpRequired, boolean oidc) {
        User user = lockUser(verifiedPrincipal.getEsntlId());
        if (!Objects.equals(user.getPswd(), verifiedPrincipal.getPassword())) throw new MfaRejectedException();
        MfaCredential credential = lockCredential(user, false);
        // 사이트에서 꺼 두면 과거 OTP 플래그나 등록한 자격이 있어도 비밀번호만으로 세션을 낸다.
        if (!sitePolicy.enabled()) {
            // 과거 OTP 플래그는 로그인할 때만 읽는다. 꺼진 동안에도 재등록 의무를 자격에 남겨 두어야, 다시 켠 뒤 요청마다 보는 판정이
            //   이 로그인으로 받은 세션을 거부한다. 자격 버전은 바꾸지 않는다 — 바꾸면 지금 내는 세션이 꺼진 동안에도 거부된다.
            if (legacyOtpRequired && (credential == null || !(credential.isActive() || credential.requiresEnrollment()))) {
                if (credential == null) credential = lockCredential(user, true);
                credential.requireEnrollment();
            }
            return null;
        }
        if (!legacyOtpRequired && !required(user.getEsntlId(), credential)) return null;
        settings.cipher();
        if (credential == null) credential = lockCredential(user, true);
        assertNotLocked(credential);
        if (credential.isActive()) return issueChallenge(user, credential, Purpose.LOGIN, "MFA_REQUIRED", oidc);
        if (legacyOtpRequired && !credential.requiresEnrollment()) credential.revoke(true);
        return beginEnrollment(user, credential, oidc);
    }

    /**
     * 비밀번호 확인(bcrypt 비용 12)은 읽기·쓰기 트랜잭션과 행 잠금 밖에서 수행하고,
     * 검증 후 짧은 쓰기 트랜잭션에서 행 잠금·상태 재확인·도전 생성 또는 실패 카운터 커밋을 수행한다.
     */
    @Transactional(propagation = Propagation.SUPPORTS, noRollbackFor = MfaRejectedException.class)
    public Enrollment startEnrollment(String password) {
        settings.cipher();
        PreverifiedPassword preverified = preverifyPasswordForEnrollment(password);
        return executeWriteCommittingRejection(() -> {
            assertSiteEnabled();
            User user = lockUser(currentSubject());
            MfaCredential credential = lockCredential(user, true);
            assertNotLocked(credential);
            if (credential.isActive()) throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "이미 등록되어 있습니다. 인증 수단을 잃었다면 복구 절차를 이용해 주세요.");
            verifyPassword(user, credential, password, preverified);
            Challenge challenge = beginEnrollment(user, credential);
            return enrollment(user, credential, challenge.token(), challenge.expiresAt());
        });
    }

    @Transactional(noRollbackFor = MfaRejectedException.class)
    public Enrollment prepareEnrollment(String token, String clientIp) {
        LockedChallenge locked = lockChallenge(token, Purpose.ENROLL, null, clientIp);
        // 유효한 도전을 가진 요청에만 꺼짐을 알린다 — 먼저 판정하면 로그인하지 않은 호출이 응답 차이로 사이트 설정을 읽는다.
        assertSiteEnabled();
        assertPendingEnrollment(locked.credential());
        return enrollment(locked.user(), locked.credential(), token, instant(locked.challenge().getExpiresAt()));
    }

    @Transactional(noRollbackFor = MfaRejectedException.class)
    public Completion confirmEnrollment(String token, String code, String clientIp) {
        LockedChallenge locked = lockChallenge(token, Purpose.ENROLL, null, clientIp);
        // 끄기 전에 시작한 등록도 꺼진 뒤에는 마치지 못한다 — 시작만 막으면 유효 시간이 남은 등록이 꺼진 동안 자격을 만든다.
        //   도전을 확인한 뒤에 판정하는 이유는 등록 준비와 같다.
        assertSiteEnabled();
        MfaCredential credential = locked.credential();
        assertPendingEnrollment(credential);
        verifyTotp(locked.user(), credential, locked.challenge(), code, locked.oidc());
        locked.challenge().consume(storedNow());
        credential.activate();
        // 확인 전에 발급한 일반 세션/다른 도전은 새 버전과 맞지 않게 한다.
        rotateCredential(credential);
        challenges.deleteForCredential(credential.getId());
        refreshTokens.deleteAllByEsntlIdIn(List.of(credential.getSubject()));
        List<String> codes = replaceRecoveryCodes(locked.user(), credential);
        sensitiveAudit.recordMutation("MFA_ENROLL", credential.getSubject());
        return completed(credential, codes, locked.oidc());
    }

    @Transactional(noRollbackFor = MfaRejectedException.class)
    public Completion verifyLogin(String token, String code, String recoveryCode, String clientIp) {
        if ((code == null) == (recoveryCode == null)) throw new MfaRejectedException();
        LockedChallenge locked = lockChallenge(token, Purpose.LOGIN, null, clientIp);
        MfaCredential credential = locked.credential();
        if (!credential.isActive()) throw new MfaRejectedException();
        if (recoveryCode != null) {
            return verifyRecoveryCode(locked, recoveryCode);
        }
        verifyTotp(locked.user(), credential, locked.challenge(), code, locked.oidc());
        locked.challenge().consume(storedNow());
        return completed(credential, List.of(), locked.oidc());
    }

    private Completion verifyRecoveryCode(LockedChallenge locked, String recoveryCode) {
        // 복구 코드는 인증앱 등록과 남은 복구 코드를 폐기한다. 꺼진 동안에는 비밀번호만으로 로그인할 수 있으므로 보존할 자격을
        //   지우지 않는다. 인증앱 코드 확인은 자격을 바꾸지 않아 꺼지기 전에 받은 도전을 그대로 마치게 둔다.
        //   도전을 확인한 뒤에 판정하는 이유는 등록 준비와 같다.
        assertSiteEnabled();
        MfaCredential credential = locked.credential();
        String digest;
        try {
            digest = MfaOpaqueTokens.recoveryDigest(credential.getSubject(), credential.getCredentialVersion(), recoveryCode);
        } catch (IllegalArgumentException invalid) {
            fail(credential, locked.challenge());
            throw new MfaRejectedException(locked.user().getUserId(), locked.oidc());
        }
        MfaRecoveryCode stored = recoveryCodes.findByCredentialIdAndCodeDigest(credential.getId(), digest).orElse(null);
        if (stored == null || stored.getUsedAt() != null
                || !credential.getCredentialVersion().equals(stored.getCredentialVersion())) {
            fail(credential, locked.challenge());
            throw new MfaRejectedException(locked.user().getUserId(), locked.oidc());
        }
        stored.consume(storedNow());
        revoke(credential, true);
        Challenge enrollment = beginEnrollment(locked.user(), credential, locked.oidc());
        sensitiveAudit.recordMutation("MFA_RECOVERY_CODE_USED", credential.getSubject());
        return new Completion(credential.getSubject(), credential.getCredentialVersion(), null, List.of(), enrollment, locked.oidc());
    }

    @Transactional(propagation = Propagation.SUPPORTS, noRollbackFor = MfaRejectedException.class)
    public Reauthentication reauthenticate(String password, String code) {
        PreverifiedPassword preverified = preverifyPasswordForReauthentication(password);
        return executeWriteCommittingRejection(() -> {
            User user = lockUser(currentSubject());
            MfaCredential credential = lockCredential(user, false);
            if (credential == null || !credential.isActive()) throw new MfaRejectedException();
            assertNotLocked(credential);
            verifyPassword(user, credential, password, preverified);
            verifyTotp(user, credential, null, code);
            Challenge proof = issueChallenge(user, credential, Purpose.REAUTH, "REAUTH");
            return new Reauthentication(proof.token(), proof.expiresAt());
        });
    }

    /**
     * 로그인 수단을 바꾸기 전에 본인인지 확인한다. 비밀번호를 보고, 인증앱을 등록했으면 그 코드도 본다. 틀린 횟수는 다른 재확인과 함께 센다.
     */
    @Transactional(propagation = Propagation.SUPPORTS, noRollbackFor = MfaRejectedException.class)
    public void confirmOwner(String password, String code) {
        PreverifiedPassword preverified = preverifyPasswordOfUsableAccount(password);
        executeWriteCommittingRejection(() -> {
            User user = lockUser(currentSubject());
            MfaCredential credential = lockCredential(user, true);
            assertNotLocked(credential);
            verifyPassword(user, credential, password, preverified);
            if (credential.isActive()) verifyTotp(user, credential, null, code);
            else credential.clearFailures();
            return null;
        });
    }

    /** 인증앱이 없는 계정도 할 수 있는 일이라 자격의 등록 상태를 묻지 않는다. */
    private PreverifiedPassword preverifyPasswordOfUsableAccount(String password) {
        return preverifyPassword(password, subject -> {
            User user = users.findById(subject).orElseThrow(MfaRejectedException::new);
            MfaCredential existing = credentials.findBySubject(subject).orElse(null);
            if (isUserIneligible(user) || (existing != null && isCredentialLocked(existing))) {
                throw new MfaRejectedException();
            }
            return user.getPswd();
        });
    }

    private PreverifiedPassword preverifyPasswordForEnrollment(String password) {
        return preverifyPassword(password, subject -> {
            // 꺼져 있으면 비밀번호를 검증하기 전에 거부한다 — 실패 횟수를 세거나 해시를 계산할 이유가 없다.
            assertSiteEnabled();
            User user = users.findById(subject).orElseThrow(MfaRejectedException::new);
            if (isUserIneligible(user)) {
                throw new MfaRejectedException();
            }
            MfaCredential existing = credentials.findBySubject(subject).orElse(null);
            if (existing != null) {
                if (isCredentialLocked(existing)) {
                    throw new MfaRejectedException();
                }
                if (existing.isActive()) {
                    throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                            "이미 등록되어 있습니다. 인증 수단을 잃었다면 복구 절차를 이용해 주세요.");
                }
            }
            return user.getPswd();
        });
    }

    private PreverifiedPassword preverifyPasswordForReauthentication(String password) {
        return preverifyPassword(password, subject -> {
            User user = users.findById(subject).orElseThrow(MfaRejectedException::new);
            if (isUserIneligible(user)) {
                throw new MfaRejectedException();
            }
            MfaCredential existing = credentials.findBySubject(subject).orElse(null);
            if (existing == null || !existing.isActive() || isCredentialLocked(existing)) {
                throw new MfaRejectedException();
            }
            return user.getPswd();
        });
    }

    private PreverifiedPassword preverifyPassword(String password, Function<String, String> passwordHashLoader) {
        if (!isStandaloneTransaction()) {
            return null;
        }
        String subject = currentSubject();
        String observedHash = readOnlyTx(status -> passwordHashLoader.apply(subject));
        boolean matched = password != null && passwordEncoder.matches(password, observedHash);
        return new PreverifiedPassword(observedHash, matched);
    }

    private boolean isUserIneligible(User user) {
        return !"P".equals(user.getUserSttsCd()) || isActiveFailureLock(user);
    }

    private boolean isCredentialLocked(MfaCredential credential) {
        return MfaChallengePolicy.isAccountLocked(instant(credential.getLockedAt()), clock.instant());
    }

    @Transactional(noRollbackFor = MfaRejectedException.class)
    public Completion regenerateRecoveryCodes(String proof, String clientIp) {
        assertSiteEnabled();
        LockedChallenge locked = lockChallenge(proof, Purpose.REAUTH, currentSubject(), clientIp);
        if (!locked.credential().isActive()) throw new MfaRejectedException();
        locked.challenge().consume(storedNow());
        rotateCredential(locked.credential());
        challenges.deleteForCredential(locked.credential().getId());
        refreshTokens.deleteAllByEsntlIdIn(List.of(locked.user().getEsntlId()));
        List<String> codes = replaceRecoveryCodes(locked.user(), locked.credential());
        sensitiveAudit.recordMutation("MFA_RECOVERY_CODES", locked.user().getEsntlId());
        return completed(locked.credential(), codes);
    }

    @Transactional(noRollbackFor = MfaRejectedException.class)
    public void disable(String proof, String clientIp) {
        assertSiteEnabled();
        LockedChallenge locked = lockChallenge(proof, Purpose.REAUTH, currentSubject(), clientIp);
        // 종전 OTP 표시 계정은 해제해도 다음 로그인에서 다시 등록해야 한다 — 받아 주면 쓰던 인증앱만 잃는다.
        if (enrollmentEnforced(locked.user().getEsntlId()) || loginPolicies.legacyOtpRequired(locked.user().getUserId())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
        locked.challenge().consume(storedNow());
        revoke(locked.credential(), false);
        sensitiveAudit.recordMutation("MFA_DISABLE", locked.user().getEsntlId());
    }

    @Transactional(noRollbackFor = MfaRejectedException.class)
    public void recoverAccount(String proof, String targetSubject, String verificationReference, String clientIp) {
        administration.lockAndAuthorize("MFA_RECOVER");
        administration.authorizeProtectedAccountChange(targetSubject);
        String actor = currentSubject();
        if (actor.equals(targetSubject) || verificationReference == null || verificationReference.isBlank()
                || !verificationReference.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,199}")) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        // 복구 연산끼리 actor/target을 반대 순서로 잠그지 않는다.
        List.of(actor, targetSubject).stream().sorted().forEach(this::lockUser);
        LockedChallenge approval = lockChallenge(proof, Purpose.REAUTH, actor, clientIp);
        User target = lockUser(targetSubject);
        MfaCredential credential = lockCredential(target, true);
        approval.challenge().consume(storedNow());
        revoke(credential, true);
        sensitiveAudit.recordMfaRecovery(targetSubject, verificationReference);
    }

    /** 비밀번호를 바꾼 트랜잭션이 이미 사용자 행을 잠근 뒤 동기로 호출한다. MFA 자체는 끄지 않는다. */
    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void passwordChanged(UserCredentialsChangedEvent event) {
        credentials.findBySubjectForUpdate(event.esntlId())
                .ifPresent(credential -> challenges.deleteForCredential(credential.getId()));
    }

    private User lockUser(String subject) {
        User user = users.findByEsntlIdForUpdate(subject).orElseThrow(MfaRejectedException::new);
        users.refreshForUpdate(user);
        if (!"P".equals(user.getUserSttsCd()) || failureLockActive(user)) throw new MfaRejectedException();
        return user;
    }

    /**
     * 연속 실패 잠금은 잠금 시간 동안만 MFA 의 비밀번호·코드 대조를 막는다. 지났으면 로그인 인증처럼 여기서 푼다. 잠금은 이미
     * 받은 세션을 끊지 않아, 다시 로그인하지 않은 세션은 잠금 표시가 남은 채 잠금 시간을 넘길 수 있다 — 표시만 보면 그 세션의
     * 재인증·등록이 다음 로그인이나 관리자 해제 전까지 계속 거부된다.
     */
    private boolean failureLockActive(User user) {
        if (!user.isLocked()) return false;
        if (user.hasLockExpired(Duration.ofMinutes(lockMinutes))) {
            user.unlockAccount();
            return false;
        }
        return true;
    }

    private MfaCredential lockCredential(User user, boolean create) {
        MfaCredential credential = credentials.findBySubjectForUpdate(user.getEsntlId()).orElse(null);
        if (credential != null) {
            credentials.refreshForUpdate(credential);
            return credential;
        }
        if (!create) return null;
        credential = MfaCredential.create(user.getEsntlId());
        audit(credential, user);
        return credentials.saveAndFlush(credential);
    }

    private LockedChallenge lockChallenge(String token, Purpose purpose, String expectedSubject, String clientIp) {
        String digest;
        try { digest = MfaOpaqueTokens.challengeDigest(token); }
        catch (IllegalArgumentException invalid) { throw new MfaRejectedException(); }
        boolean oidc = false;
        String subject = challenges.findSubjectByDigest(digest).orElse(null);
        if (subject == null && (purpose == Purpose.LOGIN || purpose == Purpose.ENROLL)) {
            String oidcDigest = MfaOpaqueTokens.oidcChallengeDigest(token);
            subject = challenges.findSubjectByDigest(oidcDigest).orElse(null);
            if (subject != null) {
                digest = oidcDigest;
                oidc = true;
            }
        }
        if (subject == null) throw new MfaRejectedException();
        if (expectedSubject != null && !expectedSubject.equals(subject)) throw new MfaRejectedException();
        User user = lockUser(subject);
        loginPolicies.validateLoginPolicy(user.getUserId(), clientIp);
        MfaCredential credential = lockCredential(user, false);
        if (credential == null) throw new MfaRejectedException();
        assertNotLocked(credential);
        MfaChallenge challenge = challenges.findByTokenDigest(digest).orElseThrow(MfaRejectedException::new);
        challenges.refresh(challenge);
        if (!Objects.equals(credential.getId(), challenge.getCredentialId())
                || !MfaChallengePolicy.isUsable(challenge.getPurpose(), purpose, challenge.getCredentialVersion(),
                        credential.getCredentialVersion(), instant(challenge.getIssuedAt()), instant(challenge.getExpiresAt()),
                        instant(challenge.getUsedAt()), challenge.failures(), clock.instant())) {
            throw new MfaRejectedException();
        }
        return new LockedChallenge(user, credential, challenge, oidc);
    }

    private Challenge beginEnrollment(User user, MfaCredential credential) {
        return beginEnrollment(user, credential, false);
    }

    private Challenge beginEnrollment(User user, MfaCredential credential, boolean oidc) {
        String version = UUID.randomUUID().toString();
        String encrypted = settings.cipher().encrypt(totp.generateSecret(), user.getEsntlId(), version);
        credential.beginEnrollment(encrypted, version);
        challenges.deleteForCredential(credential.getId());
        return issueChallenge(user, credential, Purpose.ENROLL, "ENROLLMENT_REQUIRED", oidc);
    }

    private Enrollment enrollment(User user, MfaCredential credential, String token, Instant expiresAt) {
        String secret = decrypt(credential);
        String label = URLEncoder.encode("eGov Enterprise:" + user.getUserId(), StandardCharsets.UTF_8).replace("+", "%20");
        String uri = "otpauth://totp/" + label + "?secret=" + secret
                + "&issuer=eGov%20Enterprise&algorithm=SHA1&digits=6&period=30";
        return new Enrollment(secret, uri, token, expiresAt);
    }

    private Challenge issueChallenge(User user, MfaCredential credential, Purpose purpose, String stage) {
        return issueChallenge(user, credential, purpose, stage, false);
    }

    private Challenge issueChallenge(User user, MfaCredential credential, Purpose purpose, String stage, boolean oidc) {
        String token = tokens.challenge();
        Instant now = clock.instant();
        String digest = oidc ? MfaOpaqueTokens.oidcChallengeDigest(token) : MfaOpaqueTokens.challengeDigest(token);
        MfaChallenge challenge = MfaChallenge.create(credential.getId(), digest, purpose,
                credential.getCredentialVersion(), ServiceTime.toLocal(now), ServiceTime.toLocal(now.plus(MfaChallengePolicy.LIFETIME)));
        audit(challenge, user);
        challenges.save(challenge);
        return new Challenge(stage, token, now.plus(MfaChallengePolicy.LIFETIME));
    }

    private void verifyPassword(User user, MfaCredential credential, String password, PreverifiedPassword preverified) {
        boolean matched = preverified != null && Objects.equals(preverified.observedHash(), user.getPswd())
                ? preverified.matched()
                : (password != null && passwordEncoder.matches(password, user.getPswd()));
        if (!matched) {
            fail(credential, null);
            throw new MfaRejectedException();
        }
    }

    private void verifyTotp(User user, MfaCredential credential, MfaChallenge challenge, String code) {
        verifyTotp(user, credential, challenge, code, false);
    }

    private void verifyTotp(User user, MfaCredential credential, MfaChallenge challenge, String code, boolean oidc) {
        var accepted = totp.verify(decrypt(credential), code, clock.instant(),
                credential.getLastAcceptedStep() == null ? -1 : credential.getLastAcceptedStep());
        if (accepted.isEmpty()) {
            fail(credential, challenge);
            throw new MfaRejectedException(user.getUserId(), oidc);
        }
        credential.accept(accepted.getAsLong(), storedNow());
    }

    private void assertNotLocked(MfaCredential credential) {
        if (MfaChallengePolicy.isAccountLocked(instant(credential.getLockedAt()), clock.instant())) {
            throw new MfaRejectedException();
        }
        if (credential.getLockedAt() != null) credential.releaseExpiredLock();
    }

    private void fail(MfaCredential credential, MfaChallenge challenge) {
        credential.recordFailure(storedNow());
        if (challenge != null) challenge.fail();
    }

    private String decrypt(MfaCredential credential) {
        try {
            return settings.cipher().decrypt(credential.getEncryptedSecret(), credential.getSubject(), credential.getCredentialVersion());
        } catch (IllegalArgumentException invalid) {
            throw new BusinessException(MfaErrorCode.UNAVAILABLE);
        }
    }

    private void rotateCredential(MfaCredential credential) {
        String secret = decrypt(credential);
        String version = UUID.randomUUID().toString();
        credential.rotate(version, settings.cipher().encrypt(secret, credential.getSubject(), version));
    }

    private List<String> replaceRecoveryCodes(User user, MfaCredential credential) {
        recoveryCodes.deleteForCredential(credential.getId());
        List<String> codes = new ArrayList<>();
        for (int i = 0; i < 10; i++) {
            String raw = tokens.recoveryCode();
            MfaRecoveryCode code = MfaRecoveryCode.create(credential.getId(), credential.getCredentialVersion(),
                    MfaOpaqueTokens.recoveryDigest(credential.getSubject(), credential.getCredentialVersion(), raw));
            audit(code, user);
            recoveryCodes.save(code);
            codes.add(raw);
        }
        return List.copyOf(codes);
    }

    private void revoke(MfaCredential credential, boolean recoveryRequired) {
        credential.revoke(recoveryRequired);
        challenges.deleteForCredential(credential.getId());
        recoveryCodes.deleteForCredential(credential.getId());
        refreshTokens.deleteAllByEsntlIdIn(List.of(credential.getSubject()));
    }

    private Completion completed(MfaCredential credential, List<String> codes) {
        return completed(credential, codes, false);
    }

    private Completion completed(MfaCredential credential, List<String> codes, boolean oidc) {
        return new Completion(credential.getSubject(), credential.getCredentialVersion(), clock.instant(), codes, null, oidc);
    }

    private static void assertPendingEnrollment(MfaCredential credential) {
        if (!("PENDING".equals(credential.getState()) || credential.requiresEnrollment())
                || credential.getEncryptedSecret() == null) throw new MfaRejectedException();
    }

    private boolean required(String subject, MfaCredential credential) {
        return (credential != null && (credential.isActive() || credential.requiresEnrollment()))
                || enrollmentEnforced(subject);
    }

    /** 배포 설정이 등록을 강제하는 보호 계정인지. 이 계정은 등록한 인증앱을 스스로 해제할 수 없다. */
    private boolean enrollmentEnforced(String subject) {
        return settings.requireProtected() && protectedAccount(subject);
    }

    /**
     * 꺼져 있는 동안에는 자격을 만들거나 지우는 동작(등록 시작·확인, 해제, 복구 코드 재발급·사용)을 받지 않는다. 그동안은
     * 비밀번호만으로 로그인하므로, 비밀번호만 아는 사람이 자기 인증앱을 등록해 두면 다시 켠 뒤 그 계정의 두 번째 인증 수단을 쥐게 된다.
     */
    private void assertSiteEnabled() {
        if (!sitePolicy.enabled()) throw new BusinessException(MfaErrorCode.SITE_DISABLED);
    }

    private boolean protectedAccount(String subject) {
        return snapshots.load(subject).permissions().stream().anyMatch(ProtectedPermissions.CODES::contains);
    }

    private static String currentSubject() {
        return SecurityUtil.getCurrentEsntlId().orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }

    private static void audit(BaseEntity entity, User user) {
        entity.setFrstRgtrId(user.getUserId());
        entity.setLastMdfrId(user.getUserId());
    }

    private boolean isActiveFailureLock(User user) {
        return user.isLocked() && !user.hasLockExpired(Duration.ofMinutes(lockMinutes));
    }

    private boolean isStandaloneTransaction() {
        return transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive();
    }

    private <T> T readOnlyTx(TransactionCallback<T> action) {
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setReadOnly(true);
        return template.execute(action);
    }

    private <T> T executeWriteCommittingRejection(Supplier<T> action) {
        if (!isStandaloneTransaction()) {
            return action.get();
        }
        AtomicReference<MfaRejectedException> rejected = new AtomicReference<>();
        T result = new TransactionTemplate(transactionManager).execute(status -> {
            try {
                return action.get();
            } catch (MfaRejectedException ex) {
                rejected.set(ex);
                return null;
            }
        });
        if (rejected.get() != null) {
            throw rejected.get();
        }
        return result;
    }

    private LocalDateTime storedNow() { return ServiceTime.toLocal(clock.instant()); }
    private static Instant instant(LocalDateTime value) { return value == null ? null : ServiceTime.toInstant(value); }
    private record PreverifiedPassword(String observedHash, boolean matched) {}
    private record LockedChallenge(User user, MfaCredential credential, MfaChallenge challenge, boolean oidc) {}
}
