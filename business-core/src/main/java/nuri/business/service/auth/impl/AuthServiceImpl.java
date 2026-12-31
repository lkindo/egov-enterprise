package nuri.business.service.auth.impl;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.auth.RefreshToken;
import nuri.business.domain.auth.RefreshTokenDigest;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.login.LoginPolicyRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.iam.EgovAuthenticationProvider;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.auth.AuthService;
import nuri.business.service.auth.LoginFailureReason;
import nuri.business.service.auth.LoginRejectedException;
import nuri.business.service.auth.dto.LoginRequest;
import nuri.business.service.auth.dto.TokenResponse;
import nuri.business.service.auth.mfa.MfaRejectedException;
import nuri.business.service.auth.mfa.MfaResults.Completion;
import nuri.business.service.auth.mfa.MfaService;
import nuri.business.service.log.LogService;
import nuri.business.service.login.LoginPolicyManageService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.jwt.JwtTokenProvider;
import nuri.foundation.security.service.CustomUserDetails;
import org.jspecify.annotations.Nullable;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.authentication.AccountStatusUserDetailsChecker;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.AuthenticationServiceException;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.CredentialsExpiredException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;


@Slf4j
@Service
@Transactional(readOnly = true)
public class AuthServiceImpl implements AuthService {

    private final AuthenticationManager authenticationManager;
    private final JwtTokenProvider jwtTokenProvider;
    private final UserDetailsService userDetailsService;
    private final RefreshTokenRepository refreshTokenRepository;
    private final LoginPolicyManageService loginPolicyManageService;
    private final LoginPolicyRepository loginPolicyRepository;
    /** 로그인 감사 기록(tb_login_log). */
    private final LogService logService;
    private final MfaService mfaService;
    /** 로그아웃 시각과 세션차수 기록(access/refresh token 무효화 기준). */
    private final UserRepository userRepository;
    private final @Nullable EgovAuthenticationProvider authenticationProvider;
    private final PlatformTransactionManager transactionManager;

    /** 로그인 인증과 같은 연속 실패 잠금 시간(분). A010 판정 시 실제 잠금 행의 만료 여부를 대조한다. */
    @org.springframework.beans.factory.annotation.Value("${nuri.security.login.lock-minutes:15}")
    private long lockMinutes = 15;

    /**
     * 회전 뒤 옛 refresh token 을 경합으로 보는 시간. 여러 탭이나 느린 응답이 같은 토큰으로 거의 동시에 재발급하면 진 쪽은 회전된
     * 토큰을 들고 온다 — 이 시간 안에는 거부만 하고 세션을 끊지 않는다. 그 뒤에 온 옛 토큰은 재사용(탈취 의심)으로 본다.
     */
    static final Duration REUSE_GRACE = Duration.ofSeconds(60);

    /** 로그인 기록의 접속 방법. 비밀번호 로그인과 OIDC 통합로그인을 MFA 완료 뒤에도 구분한다. */
    private static final String PASSWORD_LOGIN = "WEB";
    private static final String OIDC_LOGIN = "OIDC";

    public AuthServiceImpl(
            AuthenticationManager authenticationManager,
            JwtTokenProvider jwtTokenProvider,
            UserDetailsService userDetailsService,
            RefreshTokenRepository refreshTokenRepository,
            LoginPolicyManageService loginPolicyManageService,
            LoginPolicyRepository loginPolicyRepository,
            LogService logService,
            MfaService mfaService,
            UserRepository userRepository,
            @Nullable EgovAuthenticationProvider authenticationProvider,
            PlatformTransactionManager transactionManager) {
        this.authenticationManager = authenticationManager;
        this.jwtTokenProvider = jwtTokenProvider;
        this.userDetailsService = userDetailsService;
        this.refreshTokenRepository = refreshTokenRepository;
        this.loginPolicyManageService = loginPolicyManageService;
        this.loginPolicyRepository = loginPolicyRepository;
        this.logService = logService;
        this.mfaService = mfaService;
        this.userRepository = userRepository;
        this.authenticationProvider = authenticationProvider;
        this.transactionManager = transactionManager;
    }

    /**
     * <b>[트랜잭션 경계] 로그인은 스스로 트랜잭션을 열지 않는다(SUPPORTS).</b>
     *
     * <p>비밀번호 해시 대조(bcrypt, 수백 ms)를 트랜잭션 안에서 하면 그동안 풀 연결을 붙잡는다. 로그인이 몰리면 연결 풀이
     * 바닥나 로그인과 상관없는 요청까지 연결 대기 시간 초과로 실패한다(2026-11-15 부하 시험, bcrypt 비용 12). 그래서
     * 호출자가 트랜잭션을 열지 않은 실제 경로(컨트롤러)에서는 단계마다 자기 트랜잭션을 쓴다 — 정책 검증·사용자 조회는 각자의
     * 읽기 트랜잭션, 해시 대조는 트랜잭션 밖, 실패 카운터·잠금과 인증 주체 계산은 {@code EgovAuthenticationProvider} 의 짧은
     * 쓰기 트랜잭션, MFA 시작은 그 서비스의 트랜잭션이다. 인증이 끝난 뒤에만 세션 발급 트랜잭션을 연다.
     *
     * <p>호출자가 이미 트랜잭션을 열었으면 거기에 참여한다(그 호출자의 연결로 해시를 대조한다 — 호출자의 선택이다).
     * 그때 비밀번호 불일치 예외가 이 인터셉터를 지나도 공유 트랜잭션을 롤백 전용으로 만들지 않도록 {@code noRollbackFor} 를 둔다
     * — 없으면 provider 가 올린 카운터와 잠금이 예외와 함께 통째로 롤백된다(잠금이 영원히 발동하지 않는 무음 결함).
     * NOT_SUPPORTED 로 호출자 트랜잭션을 멈춰 세우지 않는 이유도 같다 — 호출자가 같은 행을 쥔 채 로그인을 부르면 자기 자신을
     * 기다리게 된다.
     *
     * <p>회귀 방어: {@code LoginLockoutPersistenceIntegrationTest}(실제 경계에서 카운터·잠금 커밋),
     * {@code LoginFailureCounterConcurrencyIntegrationTest}(행 잠금 아래 횟수 증가·풀 교착 없음),
     * {@code UserSecurityStateConcurrencyIntegrationTest}(호출자 트랜잭션 안에서 프로필 변경과 겹친 로그인 실패 잠금).
     */
    @Override
    @Transactional(propagation = Propagation.SUPPORTS, noRollbackFor = BadCredentialsException.class)
    public TokenResponse login(LoginRequest request, String clientIp) {
        try {
            return authenticateAndIssue(request, clientIp);
        } catch (AuthenticationException rejected) {
            // 실패도 감사 기록에 남긴다. 사유는 응답이 아니라 이 기록에만 남는다.
            //   같은 예외 객체를 다시 던진다 — 비밀번호 불일치의 noRollbackFor(잠금 카운터 보존)가 그대로 적용된다.
            recordLoginFailure(request.getUserId(), clientIp, LoginFailureReason.of(rejected));
            throw rejected;
        }
    }

    private TokenResponse authenticateAndIssue(LoginRequest request, String clientIp) {
        // 1. 로그인 정책 검증 (인증 전 수행) — 비밀번호를 평가하기 전에 막아 정답 여부를 알려 주지 않는다.
        try {
            assertLoginPolicy(request.getUserId(), clientIp);
        } catch (LoginRejectedException rejected) {
            if (authenticationProvider != null) {
                authenticationProvider.padRejectedLoginAttempt(request.getPassword());
            }
            throw rejected;
        }

        Authentication authentication = authenticationManager.authenticate(
                new UsernamePasswordAuthenticationToken(request.getUserId(), request.getPassword()));
        
        // [정체성 경계] 인증 principal 의 이름(getName()==CustomUserDetails.getUsername()) 은 esntlId 이고,
        // 사용자가 입력한 로그인 ID 는 request.getUserId() 다. 둘은 서로 다른 식별자이므로 명시적으로 분리한다.
        // 인증 제공자는 입력을 로그인 ID 로만 해석하므로, 인증을 통과한 입력은 곧 그 사용자의 로그인 ID 다 —
        // 위 정책 검사와 아래 OTP 조회가 같은 키를 본다.
        String esntlId = authentication.getName();   // User @Id · JWT subject · RefreshToken key
        String loginId = request.getUserId();        // TB_LOGIN_POLICY @Id
        CustomUserDetails principal = requireCurrentPrincipal(authentication.getPrincipal(), esntlId);
        // 인증 주체를 읽은 뒤 로그인 정책을 다시 본다 — MFA 완료 경로(completeMfa)와 같다. 비밀번호를 대조하는 동안 관리자가
        //   접속 제한을 걸면 그 변경은 세션차수도 올리므로, 재확인이 없으면 그 뒤에 읽힌 인증 주체의 오른 차수로 토큰이 나가 차수
        //   검사까지 통과한다. 재확인 앞에 커밋된 제한은 여기서 막히고, 그 뒤에 커밋된 제한은 이미 읽은 차수의 토큰을 무효로 만든다.
        assertLoginPolicy(loginId, clientIp);

        // 과거 OTP 플래그는 제한 등록으로 이행한다. 평문 secret/inline Integer OTP로 업무 토큰을 발급하지 않는다.
        var challenge = mfaService.beginLogin(principal, legacyOtpRequired(loginId));
        if (challenge != null) return TokenResponse.challenge(challenge);
        return issueSession(principal, null, clientIp, true, PASSWORD_LOGIN);
    }

    /**
     * 사용자 행을 먼저 잠그고 상태를 읽는다. 인증 서버에 다녀오는 사이 관리자가 계정을 멈추거나 접속을 제한했으면 여기서 막힌다. 거부는 모두 같은
     * 응답이고 사유는 로그인 기록에만 남는다.
     */
    @Override
    @Transactional
    public TokenResponse loginWithExternalIdentity(String esntlId, String clientIp) {
        String loginId = null;
        try {
            User user = userRepository.findByEsntlIdForUpdate(esntlId).orElseThrow(() -> new LoginRejectedException(LoginFailureReason.OTHER));
            userRepository.refreshForUpdate(user);
            loginId = user.getUserId();
            if (user.isLocked() && !user.hasLockExpired(Duration.ofMinutes(lockMinutes))) throw new LoginRejectedException(LoginFailureReason.LOCKED);
            if (user.isLocked()) {
                user.unlockAccount();
                userRepository.saveAndFlush(user);
            }
            CustomUserDetails principal = requireCurrentPrincipal(userDetailsService.loadUserByUsername(esntlId), esntlId);
            assertLoginPolicy(loginId, clientIp);
            var challenge = mfaService.beginLogin(principal, legacyOtpRequired(loginId), true);
            if (challenge != null) return TokenResponse.challenge(challenge);
            return issueSession(principal, null, clientIp, true, OIDC_LOGIN);
        } catch (AuthenticationException rejected) {
            recordLoginFailure(loginId, clientIp, LoginFailureReason.of(rejected), OIDC_LOGIN);
            throw rejected;
        }
    }

    private boolean legacyOtpRequired(String loginId) {
        return loginPolicyRepository.findById(loginId).map(policy -> "Y".equals(policy.getOtpUseYn())).orElse(false);
    }

    /** @param signIn 로그인으로 여는 세션인가. 로그인한 사람이 인증 수단을 바꿔 다시 받는 세션이면 거짓이다 */
    private TokenResponse issueSession(CustomUserDetails principal, Instant mfaVerifiedAt, String clientIp, boolean signIn, String method) {
        Integer current = principal.getSessionCycle();
        if (current == null) return persistSession(principal, mfaVerifiedAt, clientIp, null, method);
        // 비밀번호 대조 중에는 연결을 점유하지 않는다. MFA 완료 시에는 이미 진행 중인 트랜잭션에 참여한다.
        return new TransactionTemplate(transactionManager).execute(status -> {
            int advanced = signIn
                    ? userRepository.advanceSessionCycleForLogin(principal.getEsntlId(), current, ServiceTime.now())
                    : userRepository.advanceSessionCycleForReissue(principal.getEsntlId(), current);
            if (advanced != 1) {
                throw new CredentialsExpiredException("Login state changed");
            }
            return persistSession(principal, mfaVerifiedAt, clientIp, Math.incrementExact(current), method);
        });
    }

    private TokenResponse persistSession(CustomUserDetails principal, Instant mfaVerifiedAt, String clientIp,
                                         Integer sessionCycle, String method) {
        String esntlId = principal.getEsntlId();
        String loginId = principal.getLoginId();
        String version = principal.getMfaCredentialVersion();
        String accessToken = createAccessToken(esntlId, principal.getAuthorCode(), version, mfaVerifiedAt, sessionCycle);
        String refreshToken = createRefreshToken(esntlId, version, mfaVerifiedAt, sessionCycle);
        // JWT에 기록된 초 단위 절대 만료를 저장해야 설정 수명과 회전 후 exp가 일치한다.
        LocalDateTime refreshExpiry = ServiceTime.toLocal(jwtTokenProvider.getExpiration(refreshToken).toInstant());

        // Refresh Token 저장/갱신 (esntlId 로 키잉).
        // 원문이 아니라 SHA-256 해시를 저장한다 — DB 를 읽을 수 있는 사람이 저장된 값으로
        //   재발급할 수 없게 한다. 클라이언트에게는 원문을 쿠키로 준다.
        String storedDigest = RefreshTokenDigest.of(refreshToken);
        RefreshToken rt = refreshTokenRepository.findById(esntlId)
                .map(token -> {
                    token.updateToken(storedDigest, refreshExpiry);
                    return token;
                })
                .orElseGet(() -> RefreshToken.builder()
                        .userId(esntlId)
                        .rfshTkn(storedDigest)
                        .exprtnDt(refreshExpiry)
                        .build());
        try {
            refreshTokenRepository.save(rt);
        } catch (DataIntegrityViolationException raced) {
            // 세션차수 없는 주체의 트랜잭션 밖 저장만 재시도한다. 트랜잭션 안에서는 차수 증가까지 롤백해야 한다.
            if (TransactionSynchronizationManager.isActualTransactionActive()) throw raced;
            RefreshToken winner = refreshTokenRepository.findById(esntlId).orElseThrow(() -> raced);
            winner.updateToken(storedDigest, refreshExpiry);
            refreshTokenRepository.save(winner);
        }

        // 로그인 감사 기록 — 개인정보 열람 이력과 같은 계열의 법정 기록이다.
        //   비동기(logExecutor)이고 내부에서 예외를 흡수하므로 로그인 응답을 지연·차단하지 않는다.
        logService.logLogin(loginId, clientIp, method, "N", null);

        return TokenResponse.from(accessToken, refreshToken, principal);
    }

    @Override
    @Transactional(noRollbackFor = MfaRejectedException.class)
    public TokenResponse confirmMfaEnrollment(String challenge, String code, String clientIp) {
        try {
            // 계정 메뉴에서 시작한 등록도 앞 세션을 이미 끊었고 비밀번호와 인증앱 코드를 확인해 새 세션을 연다. 로그인으로 센다.
            return completeMfa(mfaService.confirmEnrollment(challenge, code, clientIp), clientIp, true);
        } catch (MfaRejectedException rejected) {
            recordMfaCodeFailure(rejected, clientIp);
            throw rejected;
        }
    }

    @Override
    @Transactional(noRollbackFor = MfaRejectedException.class)
    public TokenResponse verifyMfaLogin(String challenge, String code, String recoveryCode, String clientIp) {
        try {
            return completeMfa(mfaService.verifyLogin(challenge, code, recoveryCode, clientIp), clientIp, true);
        } catch (MfaRejectedException rejected) {
            recordMfaCodeFailure(rejected, clientIp);
            throw rejected;
        }
    }

    /**
     * 인증앱·복구 코드가 틀린 거부만 로그인 실패로 남긴다. 비밀번호를 이미 맞힌 사람의 코드 대입이라, 남기지 않으면 실패 횟수
     * 잠금 외에는 아무 기록·경보에도 보이지 않는다. 만료·위조 도전처럼 계정을 모르는 거부는 남기지 않는다.
     */
    private void recordMfaCodeFailure(MfaRejectedException rejected, String clientIp) {
        if (rejected.getLoginId() != null) {
            recordLoginFailure(rejected.getLoginId(), clientIp, LoginFailureReason.OTP_INVALID,
                    rejected.isOidc() ? OIDC_LOGIN : PASSWORD_LOGIN);
        }
    }

    @Override
    @Transactional(noRollbackFor = MfaRejectedException.class)
    public TokenResponse regenerateMfaRecoveryCodes(String proof, String clientIp) {
        return completeMfa(mfaService.regenerateRecoveryCodes(proof, clientIp), clientIp, false);
    }

    private TokenResponse completeMfa(Completion completed, String clientIp, boolean signIn) {
        if (completed.nextChallenge() != null) return TokenResponse.challenge(completed.nextChallenge());
        CustomUserDetails principal = requireCurrentPrincipal(userDetailsService.loadUserByUsername(completed.subject()), completed.subject());
        if (!Objects.equals(principal.getMfaCredentialVersion(), completed.credentialVersion())
                || completed.verifiedAt() == null) throw new MfaRejectedException();
        assertLoginPolicy(principal.getLoginId(), clientIp);
        return issueSession(principal, completed.verifiedAt(), clientIp, signIn,
                completed.oidc() ? OIDC_LOGIN : PASSWORD_LOGIN).withRecoveryCodes(completed.recoveryCodes());
    }

    /**
     * 로그인 정책 거부를 인증 실패로 옮긴다.
     *
     * <p>이 검사는 비밀번호보다 먼저 돌기 때문에, 정책 거부를 403 과 사유 문구로 내보내면 비밀번호를 모르는 사람도
     * 로그인 ID 만 넣어 보고 계정 존재와 걸린 정책을 알 수 있다. 정책 검증기 자체의 오류 코드(A006~A008)는 그대로 두고
     * 경계에서만 바꾼다.
     */
    private void assertLoginPolicy(String loginId, String clientIp) {
        try {
            loginPolicyManageService.validateLoginPolicy(loginId, clientIp);
        } catch (BusinessException policyError) {
            LoginFailureReason reason = LoginFailureReason.ofPolicy(policyError);
            if (reason == null) {
                throw policyError;
            }
            throw new LoginRejectedException(reason);
        }
    }

    /** {@code tb_login_log.user_id} 는 20자다 — 입력된 로그인 ID 가 더 길면 잘라 기록한다. */
    private void recordLoginFailure(String loginId, String clientIp, LoginFailureReason reason) {
        recordLoginFailure(loginId, clientIp, reason, PASSWORD_LOGIN);
    }

    private void recordLoginFailure(String loginId, String clientIp, LoginFailureReason reason, String method) {
        String recorded = loginId != null && loginId.length() > 20 ? loginId.substring(0, 20) : loginId;
        logService.logLogin(recorded, clientIp, method, "Y", reason.code());
    }

    /**
     * 제시된 리프레시 토큰이 형식상 유효하고, 저장돼 있으며, 저장된 절대 만료가 지나지 않았는지 확인한다.
     * 어느 하나라도 아니면 {@code INVALID_TOKEN} 이다. 만료된 행은 별도 트랜잭션으로 지운다.
     */
    private RefreshToken requireLiveStoredToken(String refreshToken, String clientIp) {
        // 리프레시 자리에는 리프레시 토큰만. 액세스 토큰을 제시하면 거부한다.
        if (refreshToken == null || !jwtTokenProvider.validateRefreshToken(refreshToken)) {
            throw new BusinessException(CommonErrorCode.INVALID_TOKEN);
        }

        // DB에 저장된 토큰과 일치하는지 검증 — 저장값은 해시다.
        String presentedDigest = RefreshTokenDigest.of(refreshToken);
        Optional<RefreshToken> found = refreshTokenRepository.findByRfshTkn(presentedDigest);
        if (found.isEmpty()) {
            throw new BusinessException(classifyMissingStoredToken(refreshToken, clientIp));
        }
        RefreshToken storedToken = found.get();

        if (storedToken.getExprtnDt().isBefore(ServiceTime.now())) {
            // 별도 트랜잭션으로 지운다. 아래 예외가 RuntimeException 이라 같은 트랜잭션에서
            //   지우면 롤백이 삭제까지 되돌린다.
            refreshTokenRepository.deleteIfCurrent(storedToken.getUserId(), presentedDigest);
            throw new BusinessException(CommonErrorCode.INVALID_TOKEN);
        }

        return storedToken;
    }

    /**
     * [V2_153] refresh token 의 세션차수가 현재 차수와 같아야 재발급한다. 다르면(비밀번호 변경·상태 변경·잠금·권한 그룹 회수·강제
     * 로그아웃 뒤) 저장된 토큰을 지우고 {@code INVALID_TOKEN} 이다 — 무효화된 세션이 재발급으로 살아나지 않는다.
     */
    private void requireCurrentSessionCycle(CustomUserDetails principal, String refreshToken, String userId,
            String presentedDigest) {
        try {
            JwtTokenProvider.assertSessionCycle(principal, jwtTokenProvider.getSessionCycle(refreshToken));
        } catch (CredentialsExpiredException revoked) {
            log.warn(">>> [Reissue] Rejected: session was revoked after this refresh token was issued");
            refreshTokenRepository.deleteIfCurrent(userId, presentedDigest);
            throw new BusinessException(CommonErrorCode.INVALID_TOKEN);
        }
    }

    @Override
    @Transactional
    public TokenResponse reissue(String refreshToken, String clientIp) {
        // 제시된 토큰의 검증(형식·저장 여부·만료)은 헬퍼에 둔다. 이 메서드 본문에는 요청 값에 좌우되는 분기 없이
        //   정책 재검사까지 곧게 이어지게 한다 — 분기 뒤에 놓인 정책 검사는 정적 분석(CodeQL
        //   java/user-controlled-bypass)이 "요청이 검사를 건너뛸 수 있다" 로 읽는다.
        RefreshToken storedToken = requireLiveStoredToken(refreshToken, clientIp);
        String presentedDigest = RefreshTokenDigest.of(refreshToken);
        String userId = storedToken.getUserId();

        CustomUserDetails principal = requireCurrentPrincipal(
                userDetailsService.loadUserByUsername(userId), userId);
        var mfaEvidence = jwtTokenProvider.getMfaEvidence(refreshToken);
        JwtTokenProvider.assertMfaSession(principal, mfaEvidence);
        requireCurrentSessionCycle(principal, refreshToken, userId, presentedDigest);

        // 재발급도 현재 요청을 기준으로 로그인 정책을 다시 본다. 접속 제한을 걸거나 바꾸면 세션차수가 올라 위 차수 검사가
        //   옛 토큰을 거부하지만, 차수가 같아도 재발급 요청의 IP나 시각이 정책(허용 IP·접속 허용 시간)을 벗어날 수 있다.
        //   잠금·비활성은 위 requireCurrentPrincipal 이 이미 본다. 거부되면 저장된 토큰을 지워 세션을 끝낸다.
        try {
            loginPolicyManageService.validateLoginPolicy(principal.getUserId(), clientIp);
        } catch (BusinessException policyError) {
            if (LoginFailureReason.ofPolicy(policyError) == null) {
                throw policyError;
            }
            log.warn(">>> [Reissue] Rejected by login policy: {}", policyError.getErrorCode().getCode());
            refreshTokenRepository.deleteIfCurrent(userId, presentedDigest);
            throw new BusinessException(CommonErrorCode.INVALID_TOKEN);
        }

        String mfaVersion = principal.getMfaCredentialVersion();
        Instant verifiedAt = mfaEvidence == null ? null : mfaEvidence.verifiedAt();
        Integer sessionCycle = principal.getSessionCycle();
        String newAccessToken = createAccessToken(userId, principal.getAuthorCode(), mfaVersion, verifiedAt, sessionCycle);

        // 리프레시 토큰 회전 — 재발급 시점에 이전 토큰이 무효가 되어, 정상 사용자와 탈취한 쪽이 같은 토큰을 함께 쓸 수 있는
        //   창이 만료(최대 7일)에서 재발급 주기로 좁혀진다.
        //
        //   ⚠ **절대 만료를 유지한다** — 최초 로그인 시점에 정해진 exprtnDt 를 그대로 물려준다.
        //   회전할 때마다 7일을 새로 주면(슬라이딩 세션) 탈취된 토큰이 무기한 연장되어 회전의 목적이 사라진다.
        Instant absoluteExpiry = ServiceTime.toInstant(storedToken.getExprtnDt());
        // DB 만료와 제시된 JWT 만료 중 이른 쪽을 따른다 — 이전 버전이 저장한 행은 DB 만료가 7일로 고정돼 JWT 보다 늦을 수 있다.
        Instant presentedExpiry = jwtTokenProvider.getExpiration(refreshToken).toInstant();
        if (presentedExpiry.isBefore(absoluteExpiry)) {
            absoluteExpiry = presentedExpiry;
        }
        absoluteExpiry = absoluteExpiry.truncatedTo(ChronoUnit.SECONDS);
        String rotatedRefreshToken = createRefreshToken(
                userId, Date.from(absoluteExpiry), mfaVersion, verifiedAt, sessionCycle);

        //   ⚠ **회전은 원자적이어야 한다** — 제시된 토큰이 아직 저장값일 때만 바꾼다.
        //   읽어 온 엔티티를 덮어쓰면, 같은 토큰으로 동시에 재발급한 두 요청이 **둘 다 성공**하고
        //   마지막 저장만 남는다. 진 쪽은 서버가 이미 무효화한 리프레시 토큰을 받아 들고 있다가
        //   다음 재발급에서 이유 없이 로그아웃된다 — 실패가 최대 1시간 뒤에 드러나는 조용한 결함이다.
        if (refreshTokenRepository.rotateIfCurrent(userId, presentedDigest,
                RefreshTokenDigest.of(rotatedRefreshToken), ServiceTime.now(), ServiceTime.toLocal(absoluteExpiry)) != 1) {
            throw new BusinessException(CommonErrorCode.INVALID_TOKEN);
        }

        return TokenResponse.from(newAccessToken, rotatedRefreshToken, principal);
    }

    private String createAccessToken(String esntlId, String role, String mfaVersion,
            Instant verifiedAt, Integer sessionCycle) {
        if (sessionCycle != null) {
            return jwtTokenProvider.createAccessToken(esntlId, role, mfaVersion,
                    mfaVersion == null ? null : verifiedAt, sessionCycle);
        }
        return mfaVersion == null
                ? jwtTokenProvider.createAccessToken(esntlId, role)
                : jwtTokenProvider.createAccessToken(esntlId, role, mfaVersion, verifiedAt);
    }

    private String createRefreshToken(String esntlId, String mfaVersion,
            Instant verifiedAt, Integer sessionCycle) {
        if (sessionCycle != null) {
            return jwtTokenProvider.createRefreshToken(esntlId, mfaVersion,
                    mfaVersion == null ? null : verifiedAt, sessionCycle);
        }
        return mfaVersion == null
                ? jwtTokenProvider.createRefreshToken(esntlId)
                : jwtTokenProvider.createRefreshToken(esntlId, mfaVersion, verifiedAt);
    }

    private String createRefreshToken(String esntlId, Date expiresAt, String mfaVersion,
            Instant verifiedAt, Integer sessionCycle) {
        if (sessionCycle != null) {
            return jwtTokenProvider.createRefreshToken(esntlId, expiresAt, mfaVersion,
                    mfaVersion == null ? null : verifiedAt, sessionCycle);
        }
        return mfaVersion == null
                ? jwtTokenProvider.createRefreshToken(esntlId, expiresAt)
                : jwtTokenProvider.createRefreshToken(esntlId, expiresAt, mfaVersion, verifiedAt);
    }

    /**
     * DB 에서 일치하는 해시를 찾지 못한 리프레시 토큰의 성격을 판정한다.
     *
     * <ul>
     *   <li>같은 절대 만료의 회전 토큰이 다시 온 경우: 탈취·재사용 가능성을 검증하고({@link #revokeReplayedFamily}) {@code INVALID_TOKEN} 을 돌려준다.</li>
     *   <li>활성 계정·동일 세션차수·동일 MFA 자격 상태에서 현재 유효한 더 늦은 만료 행(새 로그인)으로 대체된 경우: {@code SESSION_REPLACED} 로 구분한다.</li>
     *   <li>계정 잠금·비활성, 세션차수 불일치, MFA 버전 불일치, 이미 만료된 행 등 그 밖의 경우는 모두 {@code INVALID_TOKEN} 이다.</li>
     * </ul>
     */
    private CommonErrorCode classifyMissingStoredToken(String refreshToken, String clientIp) {
        String esntlId = jwtTokenProvider.getUserId(refreshToken);
        Date presentedExpDate = jwtTokenProvider.getExpiration(refreshToken);
        if (esntlId == null || presentedExpDate == null) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        RefreshToken stored = refreshTokenRepository.findById(esntlId).orElse(null);
        if (stored == null || stored.getExprtnDt() == null) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        CustomUserDetails principal;
        try {
            if (!(userDetailsService.loadUserByUsername(esntlId) instanceof CustomUserDetails loaded)) {
                return CommonErrorCode.INVALID_TOKEN;
            }
            principal = loaded;
        } catch (UsernameNotFoundException gone) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        Integer currentCycle = principal.getSessionCycle();
        int presentedCycle = jwtTokenProvider.getSessionCycle(refreshToken);
        if (currentCycle == null || presentedCycle < 0 || presentedCycle > currentCycle) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        LocalDateTime presentedExpiry = ServiceTime.toLocal(presentedExpDate.toInstant())
                .truncatedTo(ChronoUnit.SECONDS);
        LocalDateTime storedExpiry = stored.getExprtnDt().truncatedTo(ChronoUnit.SECONDS);
        if (currentCycle == presentedCycle) {
            if (presentedExpiry.equals(storedExpiry)) {
                revokeReplayedFamily(stored, esntlId, principal, currentCycle, clientIp);
            }
            // 같은 세션차수에서는 새 로그인이 발생하지 않았으므로 대체(SESSION_REPLACED)로 보고하지 않는다.
            return CommonErrorCode.INVALID_TOKEN;
        }
        // 여기부터는 presentedCycle < currentCycle 이다. 새 로그인은 세션차수를 올리므로(advanceSessionCycleForLogin)
        // 실제 중복 로그인의 이전 토큰은 항상 이 분기에 도달한다.
        if (!principal.isEnabled() || !principal.isAccountNonLocked() || principal.isPasswordChangeRequired()) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        // JpaUserAuthAdapter 는 기존 정상 세션 보호를 위해 lockAt='N' 을 고정하므로,
        //   A010 분류에 한해 저장 행의 실제 잠금 상태·만료 시각을 확인한다(fail-closed).
        if (isStoredUserLocked(esntlId)) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        if (!stored.getExprtnDt().isAfter(ServiceTime.now()) || !storedExpiry.isAfter(presentedExpiry)) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        Date presentedIssuedAt = jwtTokenProvider.getIssuedAt(refreshToken);
        if (isIssuedAtOrBeforeCutoff(presentedIssuedAt, principal.getLastLogoutAt())
                || isIssuedAtOrBeforeCutoff(presentedIssuedAt, principal.getCredentialsChangedAt())) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        try {
            loginPolicyManageService.validateLoginPolicy(principal.getUserId(), clientIp);
        } catch (BusinessException policyError) {
            if (LoginFailureReason.ofPolicy(policyError) == null) {
                throw policyError;
            }
            return CommonErrorCode.INVALID_TOKEN;
        }
        try {
            JwtTokenProvider.assertMfaSession(principal, jwtTokenProvider.getMfaEvidence(refreshToken));
        } catch (AuthenticationException mfaMismatch) {
            return CommonErrorCode.INVALID_TOKEN;
        }
        return CommonErrorCode.SESSION_REPLACED;
    }

    private boolean isStoredUserLocked(String esntlId) {
        return userRepository.findByEsntlId(esntlId)
                .map(user -> user.isLocked() && !user.hasLockExpired(Duration.ofMinutes(lockMinutes)))
                .orElse(true);
    }

    private static boolean isIssuedAtOrBeforeCutoff(Date issuedAt, @Nullable Instant cutoff) {
        if (cutoff == null) {
            return false;
        }
        Instant flooredCutoff = cutoff.truncatedTo(ChronoUnit.SECONDS);
        return issuedAt == null || !issuedAt.toInstant().isAfter(flooredCutoff);
    }

    /**
     * 회전으로 이미 바뀐 refresh token 이 유예 창 뒤에 다시 오면 그 계열의 세션을 끊는다. 서버는 정상 사용자와
     * 토큰을 훔친 쪽 가운데 누가 먼저 회전했는지 알 수 없으므로, 같은 계열의 토큰이 두 번 쓰였다는 사실만으로
     * 계열 전체를 폐기한다(세션차수를 올려 access token 까지 끊는다).
     *
     * <p>로그인·로그아웃과 동일한 {@code User → RefreshToken} 잠금 순서의 단일 {@code REQUIRES_NEW} 트랜잭션에서
     * 현재 차수 확인·토큰 행 삭제·차수 증가·폐기 시각 기록을 원자적으로 수행해, 중간 재로그인이 폐기 시각 기록만
     * 건너뛰게 만드는 경합을 차단한다.
     */
    private void revokeReplayedFamily(RefreshToken stored, String esntlId,
            CustomUserDetails principal, int currentCycle, String clientIp) {
        if (stored.getMdfcnDt() == null
                || stored.getMdfcnDt().isAfter(ServiceTime.now().minus(REUSE_GRACE))) {
            return;
        }
        TransactionTemplate requiresNew = new TransactionTemplate(transactionManager);
        requiresNew.setPropagationBehavior(
                org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        boolean revoked = Boolean.TRUE.equals(requiresNew.execute(status -> {
            var lockedUser = userRepository.findByEsntlIdForUpdate(esntlId).orElse(null);
            if (lockedUser == null || lockedUser.getSessionCycle() != currentCycle) {
                return false;
            }
            if (refreshTokenRepository.deleteIfCurrentInCurrentTransaction(esntlId, stored.getRfshTkn()) != 1) {
                return false;
            }
            if (userRepository.advanceSessionCycleIfCurrentInCurrentTransaction(
                    esntlId, currentCycle, ServiceTime.now()) != 1) {
                status.setRollbackOnly();
                return false;
            }
            return true;
        }));
        if (!revoked) {
            return;
        }
        log.warn(">>> [Reissue] Rotated refresh token was replayed after the grace window — session revoked");
        recordLoginFailure(principal.getLoginId(), clientIp, LoginFailureReason.REFRESH_REUSE);
    }

    private static CustomUserDetails requireCurrentPrincipal(Object candidate, String expectedId) {
        if (!(candidate instanceof CustomUserDetails principal)
                || expectedId == null || !expectedId.equals(principal.getUsername())) {
            throw new AuthenticationServiceException("Authentication principal contract is invalid");
        }
        new AccountStatusUserDetailsChecker().check(principal);
        return principal;
    }

    @Override
    @Transactional
    public void logout(String userId, String refreshToken) {
        // 예외를 삼키지 않는다 — 삼키면 세션차수 증가·로그아웃 시각 기록(이미 받은 access token 을 끊는 일)이 실패해도
        //   로그아웃이 성공처럼 끝난다. 이미 지워진 토큰은 아래 ifPresent·0행 삭제가 받으므로 예외가 아니다.
        if (userId != null) {
            log.info(">>> [Logout] Deleting refresh token for user: {}", userId);
            // 로그인과 같은 순서(사용자 → 재발급 행)로 잠가 동시 로그아웃과의 교착을 피한다.
            var locked = userRepository.findByEsntlIdForUpdate(userId);
            var authenticatedCycle = SecurityUtil.getCurrentSessionCycle();
            if (authenticatedCycle.isPresent() && locked.isPresent()
                    && locked.get().getSessionCycle() != authenticatedCycle.get()) return;
            refreshTokenRepository.findById(userId).ifPresent(this::deleteNow);
            recordLogout(userId);
            return;
        }
        // 액세스 토큰이 만료돼 신원이 없어도, 쿠키로 제시된 리프레시 토큰의 행은 지운다 — 지우지 않으면 만료 뒤 누른
        //   로그아웃이 서버 세션을 남겨, 그 토큰을 가진 다른 사람이 최대 7일 동안 계속 재발급할 수 있다.
        //   원문을 가진 것이 곧 증명이다.
        if (refreshToken != null && !refreshToken.isBlank()) {
            String digest = RefreshTokenDigest.of(refreshToken);
            refreshTokenRepository.findByRfshTkn(digest).ifPresent(token -> {
                userRepository.findByEsntlIdForUpdate(token.getUserId());
                // 사용자 잠금을 기다리는 동안 새 로그인으로 교체된 세션은 지우지 않는다.
                if (refreshTokenRepository.findByRfshTkn(digest).isEmpty()) return;
                deleteNow(token);
                recordLogout(token.getUserId());
            });
        }
    }

    private void deleteNow(RefreshToken token) {
        refreshTokenRepository.deleteAllByEsntlIdIn(List.of(token.getUserId()));
    }

    /**
     * 세션차수를 올려 같은 초에 발급된 토큰까지 끊고, 로그아웃 시각도 함께 남긴다(JwtTokenProvider).
     *
     * <p>refresh token 행만 지우면 이미 받은 access token 이 로그아웃 뒤에도 만료(기본 1시간)까지 통과한다.
     * 한 사용자는 세션이 하나(재발급 토큰 행이 사용자당 하나)이므로 그 사용자의 모든 access token 을 끊는다.
     * 차수 증가와 시각 기록은 로그아웃의 같은 트랜잭션에서 커밋한다. 시각은 토큰을 서명하는 이 애플리케이션의 시계로 남긴다 —
     * DB 시계로 남기면 두 시계의 차이만큼 로그아웃 직후 다시 받은 토큰까지 거부될 수 있다. 신원(쿠키의 재발급 토큰 또는
     * 인증 주체)이 확인된 사용자에게만 기록한다.
     */
    private void recordLogout(String esntlId) {
        if (esntlId != null && !esntlId.isBlank()) {
            userRepository.advanceSessionCycle(List.of(esntlId));
            userRepository.recordLogout(esntlId, LocalDateTime.now());
        }
    }
}
