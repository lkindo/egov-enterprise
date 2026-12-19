package nuri.business.security.iam;

import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.authentication.DisabledException;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.service.EgovPasswordEncoder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.authentication.AccountStatusException;
import org.springframework.security.authentication.AuthenticationServiceException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDateTime;
import java.util.Optional;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("EgovAuthenticationProvider 인증 테스트")
class EgovAuthenticationProviderTest {

    @Mock
    private UserRepository userRepository;

    @Mock
    private UserDetailsService userDetailsService;

    @Mock
    private PasswordEncoder passwordEncoder;

    @Mock
    private EgovPasswordEncoder egovPasswordEncoder;

    /** 2단계 쓰기 트랜잭션 — 목은 경계만 흉내 낸다(실제 커밋·롤백 의미는 LoginLockoutPersistenceIntegrationTest 가 본다). */
    @Mock
    private org.springframework.transaction.PlatformTransactionManager transactionManager;

    private EgovAuthenticationProvider authenticationProvider;

    private User testUser;

    /** 잠금 정책: 연속 5회 실패 시 15분 잠금 (application.yml 기본값과 동일). */
    private static final int MAX_FAILURES = 5;
    private static final long LOCK_MINUTES = 15;

    @BeforeEach
    void setUp() {
        // EgovPasswordEncoder도 PasswordEncoder를 구현하므로 @InjectMocks 생성자 추론은 두 mock을
        // 모호하게 매칭할 수 있다. 의존성을 명시해 표준/레거시 인코더 경계를 실행 순서와 무관하게 고정한다.
        authenticationProvider = new EgovAuthenticationProvider(
                userRepository, userDetailsService, passwordEncoder, egovPasswordEncoder, transactionManager);
        lenient().when(userDetailsService.loadUserByUsername(anyString())).thenAnswer(invocation ->
                principal(invocation.getArgument(0), List.of("ROLE_USER"), List.of("PROFILE_READ")));
        testUser = User.builder()
                .userId("testuser")
                .esntlId("USR_0000000000001")
                .pswd("{egov}hashedPassword")
                .userNm("Test User")
                .lckYn("N")
                .build();
        // @Value 필드는 @InjectMocks 가 주입하지 않는다 (LogRetentionSchedulerTest 와 동일 관례).
        ReflectionTestUtils.setField(authenticationProvider, "maxLoginFailures", MAX_FAILURES);
        ReflectionTestUtils.setField(authenticationProvider, "lockMinutes", LOCK_MINUTES);
        ReflectionTestUtils.setField(authenticationProvider, "unknownIdentityPasswordHash", "{bcrypt}isolated-dummy");
    }

    /** 비밀번호 불일치로 1회 실패시킨다. */
    private void attemptWithWrongPassword(String userId) {
        Authentication auth = new UsernamePasswordAuthenticationToken(userId, "wrongpassword");
        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(BadCredentialsException.class);
    }

    @Test
    @DisplayName("인증 성공 - Egov 패턴")
    void authenticate_success_egov() {
        // Given
        Authentication auth = new UsernamePasswordAuthenticationToken("testuser", "password");
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        when(egovPasswordEncoder.matches("password", "hashedPassword", "testuser")).thenReturn(true);
        when(passwordEncoder.encode("password")).thenReturn("{bcrypt}migrated");
        
        // When
        Authentication result = authenticationProvider.authenticate(auth);

        // Then
        assertThat(result).isNotNull();
        assertThat(result.getName()).isEqualTo("USR_0000000000001");
        assertThat(result.getAuthorities()).extracting("authority").containsExactly("PROFILE_READ");
        verify(userDetailsService).loadUserByUsername("USR_0000000000001");
        verify(userRepository).save(any(User.class)); // 재해시 + unlock 상태를 한 번에 저장
        assertThat(testUser.getPswd()).isEqualTo("{bcrypt}migrated");
        verify(passwordEncoder, never()).matches(anyString(), anyString());
        // [잠금 해제 검증] 성공 시 unlock() → lckYn='N', lckCnt=0.
        // (뮤턴트: unlock() 라인 삭제 시 lckCnt 는 초기 null 로 남아 이 어서션이 킬)
        assertThat(testUser.getLckYn()).isEqualTo("N");
        assertThat(testUser.getLckCnt()).isEqualTo(0);
    }

    @Test
    @DisplayName("표식 없는 레거시 해시도 호환 인증 후 BCrypt로 재해시")
    void authenticate_success_bareLegacyHash_rehashes() {
        java.time.LocalDateTime lastRealChange = java.time.LocalDateTime.of(2026, 1, 2, 3, 4, 5);
        User bareLegacyUser = User.builder()
                .userId("legacy")
                .esntlId("USR_0000000000009")
                .pswd("legacyHash")
                .userNm("Legacy User")
                .lckYn("N")
                .chgPswdLastDt(lastRealChange)
                .build();
        when(userRepository.findByUserId("legacy")).thenReturn(Optional.of(bareLegacyUser));
        when(egovPasswordEncoder.matches("password", "legacyHash", "legacy")).thenReturn(true);
        when(passwordEncoder.encode("password")).thenReturn("{bcrypt}migrated");

        Authentication result = authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("legacy", "password"));

        assertThat(result.isAuthenticated()).isTrue();
        assertThat(bareLegacyUser.getPswd()).isEqualTo("{bcrypt}migrated");
        // [2026-09-14] 해시 방식만 바뀌었다 — 변경 시각이 바뀌면 이 사용자의 다른 기기 세션이 끊긴다.
        assertThat(bareLegacyUser.getChgPswdLastDt()).isEqualTo(lastRealChange);
        verify(passwordEncoder, never()).matches(anyString(), anyString());
    }

    @Test
    @DisplayName("레거시 userId salt 불일치 시 esntlId salt를 호환 검증")
    void authenticate_success_legacyEsntlIdSalt_rehashes() {
        when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        when(egovPasswordEncoder.matches("password", "hashedPassword", "testuser")).thenReturn(false);
        when(egovPasswordEncoder.matches("password", "hashedPassword", "USR_0000000000001"))
                .thenReturn(true);
        when(passwordEncoder.encode("password")).thenReturn("{bcrypt}migrated");

        Authentication result = authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("testuser", "password"));

        assertThat(result.isAuthenticated()).isTrue();
        assertThat(testUser.getPswd()).isEqualTo("{bcrypt}migrated");
    }

    @Test
    @DisplayName("현재 BCrypt 정책이면 재해시하지 않음")
    void authenticate_success_currentStandardHash_doesNotRehash() {
        User standardUser = User.builder()
                .userId("standard")
                .esntlId("USR_0000000000010")
                .pswd("{bcrypt}current")
                .userNm("Standard User")
                .lckYn("N")
                .build();
        when(userRepository.findByUserId("standard")).thenReturn(Optional.of(standardUser));
        when(passwordEncoder.matches("password", "{bcrypt}current")).thenReturn(true);
        when(passwordEncoder.upgradeEncoding("{bcrypt}current")).thenReturn(false);

        Authentication result = authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("standard", "password"));

        assertThat(result.isAuthenticated()).isTrue();
        assertThat(standardUser.getPswd()).isEqualTo("{bcrypt}current");
        verify(passwordEncoder, never()).encode(anyString());
        verifyNoInteractions(egovPasswordEncoder);
    }

    /**
     * [2026-11-17 Codex 검토] 인증 주체(세션차수·권한)를 쓰기 트랜잭션을 커밋한 뒤에 읽으면, 그 사이 커밋된 비밀번호 변경의 새
     * 세션차수가 옛 비밀번호로 연 세션에 실린다. 해시 대조는 트랜잭션 밖이지만 주체 계산은 행 잠금을 쥔 트랜잭션 안이어야 한다.
     */
    @Test
    @DisplayName("[2026-11-17] 성공한 로그인의 인증 주체는 행 잠금을 쥔 쓰기 트랜잭션이 커밋되기 전에 계산한다")
    void principalIsLoadedBeforeTheRowLockTransactionCommits() {
        User standardUser = User.builder()
                .userId("standard")
                .esntlId("USR_0000000000010")
                .pswd("{bcrypt}current")
                .userNm("Standard User")
                .lckYn("N")
                .build();
        when(userRepository.findByUserId("standard")).thenReturn(Optional.of(standardUser));
        when(passwordEncoder.matches("password", "{bcrypt}current")).thenReturn(true);

        authenticationProvider.authenticate(new UsernamePasswordAuthenticationToken("standard", "password"));

        var order = inOrder(userRepository, userDetailsService, transactionManager);
        order.verify(userRepository).refreshForUpdate(standardUser);
        order.verify(userRepository).save(standardUser);
        order.verify(userDetailsService).loadUserByUsername("USR_0000000000010");
        // 첫 commit 은 1단계(읽기 트랜잭션), 둘째가 행 잠금을 쥔 2단계다 — 주체 계산은 그 앞이다.
        order.verify(transactionManager).commit(any());
        verify(transactionManager, times(2)).commit(any());
    }

    @Test
    @DisplayName("낮은 BCrypt 정책은 성공 로그인 시 현재 정책으로 재해시")
    void authenticate_success_outdatedStandardHash_rehashes() {
        User standardUser = User.builder()
                .userId("standard")
                .esntlId("USR_0000000000010")
                .pswd("{bcrypt}old-cost")
                .userNm("Standard User")
                .lckYn("N")
                .build();
        when(userRepository.findByUserId("standard")).thenReturn(Optional.of(standardUser));
        when(passwordEncoder.matches("password", "{bcrypt}old-cost")).thenReturn(true);
        when(passwordEncoder.upgradeEncoding("{bcrypt}old-cost")).thenReturn(true);
        when(passwordEncoder.encode("password")).thenReturn("{bcrypt}current-cost");

        authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("standard", "password"));

        assertThat(standardUser.getPswd()).isEqualTo("{bcrypt}current-cost");
        verify(userRepository).save(standardUser);
    }

    @Test
    @DisplayName("재해시 실패는 기존 검증 성공을 막지 않고 다음 로그인 재시도를 남김")
    void authenticate_success_rehashFailure_keepsCompatibleLogin() {
        when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        when(egovPasswordEncoder.matches("password", "hashedPassword", "testuser")).thenReturn(true);
        when(passwordEncoder.encode("password")).thenThrow(new IllegalStateException("encoder unavailable"));

        Authentication result = authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("testuser", "password"));

        assertThat(result.isAuthenticated()).isTrue();
        assertThat(testUser.getPswd()).isEqualTo("{egov}hashedPassword");
        verify(userRepository).save(testUser);
    }

    @Test
    @DisplayName("인증 실패 - 비밀번호 불일치")
    void authenticate_fail_wrongPassword() {
        // Given
        Authentication auth = new UsernamePasswordAuthenticationToken("testuser", "wrongpassword");
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(false);

        // When & Then
        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(BadCredentialsException.class);
        verify(userRepository).save(any(User.class)); // Lock count incremented
        // [잠금 카운터 검증] 실패 시 incrementLockCount() → null→1.
        // (뮤턴트: incrementLockCount() 라인 삭제 시 lckCnt 는 null 로 남아 이 어서션이 킬)
        assertThat(testUser.getLckCnt()).isEqualTo(1);
    }

    @Test
    @DisplayName("해시 작업 허가가 모두 쓰이면 429 로 끝내고 실패 횟수·쓰기 트랜잭션을 건드리지 않으며, 거절은 요청 제한 경보 카운터로 센다")
    void hashCapacityExhausted_rejectsWithoutCountingFailure() {
        var registry = new io.micrometer.core.instrument.simple.SimpleMeterRegistry();
        authenticationProvider.setMeterRegistry(registry);
        ReflectionTestUtils.setField(authenticationProvider, "hashPermits", new java.util.concurrent.Semaphore(0));
        ReflectionTestUtils.setField(authenticationProvider, "hashWaitMillis", 10L);
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));

        assertThatThrownBy(() -> authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("testuser", "wrongpassword")))
                .isInstanceOf(LoginCapacityExceededException.class);
        // 없는 계정의 작업량 맞춤도 같은 허가를 쥔다 — 이 경로가 상한을 피해 가면 상한이 의미가 없다.
        assertThatThrownBy(() -> authenticationProvider.padRejectedLoginAttempt("anything"))
                .isInstanceOf(LoginCapacityExceededException.class);

        verify(egovPasswordEncoder, never()).matches(anyString(), anyString(), anyString());
        verify(passwordEncoder, never()).matches(anyString(), anyString());
        verify(userRepository, never()).save(any(User.class));
        assertThat(testUser.getLckCnt()).isNull();
        // 기존 429 경보(EgovRateLimitRejectionsSustained)는 이 카운터를 bucket 별로 본다.
        assertThat(registry.counter(nuri.business.security.filter.RateLimitFilter.REJECTION_METRIC,
                nuri.business.security.filter.RateLimitFilter.REJECTION_BUCKET_TAG, "login-hash").count()).isEqualTo(2.0);
    }

    @Test
    @DisplayName("해시 작업이 끝나면 허가를 돌려준다 — 실패한 시도가 허가를 쥔 채 남지 않는다")
    void hashPermitIsReleasedAfterEachAttempt() {
        java.util.concurrent.Semaphore permits = new java.util.concurrent.Semaphore(1);
        ReflectionTestUtils.setField(authenticationProvider, "hashPermits", permits);
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(false);

        attemptWithWrongPassword("testuser");
        attemptWithWrongPassword("testuser");

        assertThat(permits.availablePermits()).isEqualTo(1);
        assertThat(testUser.getLckCnt()).isEqualTo(2);
    }

    @Test
    @DisplayName("레거시 비밀번호 불일치는 표준 인코더 오류로 위장하지 않고 인증 실패로 처리")
    void authenticate_legacyMismatch_doesNotFallThroughToStandardEncoder() {
        Authentication auth = new UsernamePasswordAuthenticationToken("testuser", "wrongpassword");
        when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        when(egovPasswordEncoder.matches("wrongpassword", "hashedPassword", "testuser")).thenReturn(false);
        when(egovPasswordEncoder.matches("wrongpassword", "hashedPassword", "USR_0000000000001"))
                .thenReturn(false);
        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(BadCredentialsException.class)
                .isNotInstanceOf(AuthenticationServiceException.class);

        // 표준 인코더로 레거시 해시를 검증하지 않는다. 대신 실패 작업량을 없는 계정과 맞추려고 더미 해시를 한 번 검증한다
        // (SHA-256 실패가 즉시 끝나 응답 시간만으로 미전환 활성 계정을 가려내지 못하게).
        verify(passwordEncoder, never()).matches(anyString(), org.mockito.ArgumentMatchers.eq("hashedPassword"));
        verify(passwordEncoder, never()).matches(anyString(), org.mockito.ArgumentMatchers.eq("{egov}hashedPassword"));
        verify(passwordEncoder).matches("wrongpassword", "{bcrypt}isolated-dummy");
        assertThat(testUser.getLckCnt()).isEqualTo(1);
    }

    @Test
    @DisplayName("[2026-11-14] 낮은 비용 bcrypt 계정의 실패는 현재 비용 한 번과 같은 작업량이 되도록 더미 검증을 더한다")
    void authenticate_lowerCostMismatch_padsVerificationWork() {
        User lowerCostUser = User.builder()
                .userId("lowcost")
                .esntlId("USR_0000000000009")
                .pswd("{bcrypt}" + new org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder(11).encode("password"))
                .userNm("Lower Cost")
                .lckYn("N")
                .build();
        when(userRepository.findByUserId("lowcost")).thenReturn(Optional.of(lowerCostUser));
        when(passwordEncoder.matches("wrongpassword", lowerCostUser.getPswd())).thenReturn(false);

        assertThatThrownBy(() -> authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("lowcost", "wrongpassword")))
                .isInstanceOf(BadCredentialsException.class);

        @SuppressWarnings("unchecked")
        java.util.Map<Integer, String> dummies = (java.util.Map<Integer, String>)
                ReflectionTestUtils.getField(authenticationProvider, "lowerCostDummies");
        assertThat(dummies).containsOnlyKeys(11);
        assertThat(lowerCostUser.getLckCnt()).isEqualTo(1);
    }

    @Test
    @DisplayName("[2026-11-14] 더미 검증 횟수는 비용 차이만큼 두 배씩 늘고, 현재 비용 이상·해석 불가 해시는 맞추지 않는다")
    void paddingVerificationsMatchCurrentStandardCost() {
        assertThat(nuri.business.security.service.PasswordEncoders.BCRYPT_STRENGTH).isEqualTo(12);
        assertThat(EgovAuthenticationProvider.paddingVerifications(10)).isEqualTo(3);
        assertThat(EgovAuthenticationProvider.paddingVerifications(11)).isEqualTo(1);
        assertThat(EgovAuthenticationProvider.paddingVerifications(4)).isEqualTo(255);
        assertThat(EgovAuthenticationProvider.paddingVerifications(12)).isZero();
        assertThat(EgovAuthenticationProvider.paddingVerifications(13)).isZero();
        assertThat(EgovAuthenticationProvider.paddingVerifications(3)).isZero();
        assertThat(EgovAuthenticationProvider.paddingVerifications(-1)).isZero();

        assertThat(EgovAuthenticationProvider.standardBcryptCost("{bcrypt}$2a$10$abcdefghijklmnopqrstuv")).isEqualTo(10);
        assertThat(EgovAuthenticationProvider.standardBcryptCost("{bcrypt}$2b$12$abcdefghijklmnopqrstuv")).isEqualTo(12);
        assertThat(EgovAuthenticationProvider.standardBcryptCost("{bcrypt}current")).isEqualTo(-1);
        assertThat(EgovAuthenticationProvider.standardBcryptCost("$2a$10$abcdefghijklmnopqrstuv")).isEqualTo(-1);
        assertThat(EgovAuthenticationProvider.standardBcryptCost(null)).isEqualTo(-1);
    }

    @Test
    @DisplayName("인증 실패 - 사용자 없음")
    void authenticate_fail_userNotFound() {
        // Given
        Authentication auth = new UsernamePasswordAuthenticationToken("nonexistent", "password");
        lenient().when(userRepository.findByUserId("nonexistent")).thenReturn(Optional.empty());

        // When & Then
        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(BadCredentialsException.class);
        verify(passwordEncoder).matches("password", "{bcrypt}isolated-dummy");
        verify(userRepository, never()).save(any());
        verifyNoInteractions(egovPasswordEncoder);
    }

    @Test
    void unknownIdentityNeverAuthenticatesEvenWhenDummyComparisonReturnsTrue() {
        when(passwordEncoder.matches("password", "{bcrypt}isolated-dummy")).thenReturn(true);
        assertThatThrownBy(() -> authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("absent", "password")))
                .isInstanceOf(BadCredentialsException.class);
        verify(userDetailsService, never()).loadUserByUsername(anyString());
    }

    @Test
    void dummyHashUsesCurrentEncoderAtStartupAndItsFailureIsNotDisguisedAsBadPassword() {
        when(passwordEncoder.encode(anyString())).thenReturn("{bcrypt}fresh-isolated-dummy");
        authenticationProvider.initializeUnknownIdentityPassword();
        when(passwordEncoder.matches("password", "{bcrypt}fresh-isolated-dummy"))
                .thenThrow(new IllegalStateException("isolated encoder failure"));
        assertThatThrownBy(() -> authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("absent", "password")))
                .isInstanceOf(AuthenticationServiceException.class);
        verify(passwordEncoder).encode(anyString());
        verify(userRepository, never()).save(any());
    }

    @Test
    @DisplayName("로그인 입력은 로그인 ID로만 찾는다 — esntlId를 넣으면 로그인 정책을 우회할 수 있어 거부한다")
    void authenticate_esntlIdInput_isNotAccepted() {
        // 로그인 정책·OTP 는 입력값을 로그인 ID 로 조회한다(AuthServiceImpl). 인증이 esntlId 로도 사용자를 찾으면
        // 비밀번호를 아는 사용자가 esntlId 를 넣어 IP·시간대·접속 제한을 빈 정책으로 통과한다.
        Authentication auth = new UsernamePasswordAuthenticationToken(testUser.getEsntlId(), "password");
        when(userRepository.findByUserId(testUser.getEsntlId())).thenReturn(Optional.empty());
        lenient().when(userRepository.findById(testUser.getEsntlId())).thenReturn(Optional.of(testUser));
        lenient().when(userRepository.findByEsntlId(testUser.getEsntlId())).thenReturn(Optional.of(testUser));
        lenient().when(passwordEncoder.matches(anyString(), anyString())).thenReturn(true);
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(true);

        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(BadCredentialsException.class);
        verify(userRepository, never()).findById(anyString());
        verify(userRepository, never()).findByEsntlId(anyString());
        verify(userRepository, never()).save(any(User.class));
    }

    @Test
    @DisplayName("인증 인프라 장애는 잘못된 자격증명으로 위장하지 않음")
    void authenticate_databaseFailure_isServiceFailure() {
        Authentication auth = new UsernamePasswordAuthenticationToken("testuser", "password");
        when(userRepository.findByUserId("testuser"))
                .thenThrow(new org.springframework.dao.DataAccessResourceFailureException("db unavailable"));

        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(AuthenticationServiceException.class)
                .isNotInstanceOf(BadCredentialsException.class)
                .hasMessage("Authentication service unavailable");

        verify(userRepository, never()).save(any(User.class));
    }

    @Test
    @DisplayName("저장 비밀번호 해시 파손은 계정 실패 횟수를 올리지 않음")
    void authenticate_brokenStoredHash_isServiceFailureNotMismatch() {
        User brokenUser = User.builder()
                .userId("testuser")
                .esntlId("USR_0000000000001")
                .pswd("{unknown}broken")
                .userNm("Test User")
                .lckYn("N")
                .build();
        Authentication auth = new UsernamePasswordAuthenticationToken("testuser", "password");
        when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(brokenUser));
        when(passwordEncoder.matches("password", "{unknown}broken"))
                .thenThrow(new IllegalArgumentException("unknown hash id"));

        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(AuthenticationServiceException.class)
                .isNotInstanceOf(BadCredentialsException.class);

        assertThat(brokenUser.getLckCnt()).isNull();
        verify(userRepository, never()).save(any(User.class));
    }

    @Test
    @DisplayName("인증 실패 - 계정 잠금")
    void authenticate_fail_accountLocked() {
        // Given
        testUser.lockAccount();
        Authentication auth = new UsernamePasswordAuthenticationToken("testuser", "password");
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));

        // When & Then
        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .hasMessageContaining("locked");
        // [2026-11-14] 잠긴 계정도 없는 계정과 같은 더미 해시를 한 번 계산한다 — 응답 시간으로 잠김을 가려내지 못하게.
        verify(passwordEncoder).matches("password", "{bcrypt}isolated-dummy");
        verifyNoInteractions(egovPasswordEncoder);
    }

    @Test
    @DisplayName("인증 성공 - 공통 principal의 복수 그룹과 기능 권한을 그대로 적용")
    void authenticate_success_dbAuthorityAdmin() {
        // webmaster '특수 처리'(하드코딩 자동 ADMIN)는 보안 하드닝으로 제거됨.
        // 표시 enum이나 로그인 ID가 아닌 공통 UserDetailsService의 현재 권한을 적용한다.
        // Given — [P2 키 규약] User.changeUserId 제거(loginId 불변 선언)에 따라 빌더로 직접 구성
        User webmasterUser = User.builder()
                .userId("webmaster")
                .esntlId("USR_0000000000001")
                .pswd("{egov}hashedPassword")
                .userNm("Test User")
                .lckYn("N")
                .build();
        Authentication auth = new UsernamePasswordAuthenticationToken("webmaster", "password");
        lenient().when(userRepository.findByUserId("webmaster")).thenReturn(Optional.of(webmasterUser));
        lenient().when(egovPasswordEncoder.matches("password", "hashedPassword", "webmaster")).thenReturn(true);
        lenient().when(passwordEncoder.encode("password")).thenReturn("{bcrypt}migrated");
        var current = principal("USR_0000000000001", List.of("ROLE_ADMIN", "SURVEY"),
                List.of("AUTH_ASSIGN", "SURVEY_EDIT"));
        when(userDetailsService.loadUserByUsername("USR_0000000000001")).thenReturn(current);
        var displayRoleBefore = webmasterUser.getRole();

        // When
        Authentication result = authenticationProvider.authenticate(auth);

        // Then
        assertThat(result.getPrincipal()).isSameAs(current);
        assertThat(result.getAuthorities()).extracting("authority").containsExactly("AUTH_ASSIGN", "SURVEY_EDIT");
        assertThat(webmasterUser.getRole()).isEqualTo(displayRoleBefore);
    }

    @Test
    void inactiveAccountIsRejectedBeforePasswordOrAuthorizationLookup() {
        testUser.updateStatus("D");
        when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        assertThatThrownBy(() -> authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("testuser", "password")))
                .isInstanceOf(DisabledException.class);
        // 저장된 해시와는 비교하지 않는다. 대신 없는 계정과 같은 더미 해시를 한 번 계산해 응답 시간을 맞춘다(2026-11-14).
        verify(passwordEncoder).matches("password", "{bcrypt}isolated-dummy");
        org.mockito.Mockito.verifyNoMoreInteractions(passwordEncoder);
        verifyNoInteractions(egovPasswordEncoder);
        verify(userDetailsService, never()).loadUserByUsername(anyString());
    }

    @Test
    void emptyCurrentGrantsDoNotAcquireFallbackAuthorities() {
        when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        when(egovPasswordEncoder.matches("password", "hashedPassword", "testuser")).thenReturn(true);
        when(passwordEncoder.encode("password")).thenReturn("{bcrypt}migrated");
        when(userDetailsService.loadUserByUsername(testUser.getEsntlId()))
                .thenReturn(principal(testUser.getEsntlId(), List.of(), List.of()));
        Authentication result = authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("testuser", "password"));
        assertThat(result.isAuthenticated()).isTrue();
        assertThat(result.getAuthorities()).isEmpty();
    }

    private static CustomUserDetails principal(String subject, List<String> groups, List<String> permissions) {
        return CustomUserDetails.builder().esntlId(subject).userId("testuser").enabled(true).lockAt("N")
                .groups(groups).permissions(permissions).authorizationVersion("version-1").build();
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 계정 잠금 정책 (연속 5회 실패 → 15분 잠금, 경과 후 자동 해제)
    // ──────────────────────────────────────────────────────────────────────────

    @Test
    @DisplayName("잠금 - 임계값 미만(4회) 실패는 잠기지 않는다")
    void lockout_belowThreshold_notLocked() {
        // Given
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(false);

        // When — 임계값 직전(4회)까지 실패
        for (int i = 0; i < MAX_FAILURES - 1; i++) {
            attemptWithWrongPassword("testuser");
        }

        // Then — 카운터만 오르고 잠기지 않는다 (정상 사용자 오타 4회는 서비스 차단이 아니다)
        assertThat(testUser.getLckCnt()).isEqualTo(MAX_FAILURES - 1);
        assertThat(testUser.isLocked()).isFalse();
        assertThat(testUser.getLckLastPnttm()).isNull();
    }

    @Test
    @DisplayName("잠금 - 임계값(5회)째 실패에서 잠기고 잠금 시각이 기록된다")
    void lockout_atThreshold_locks() {
        // Given
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(false);

        // When — 5회 실패 (5회째까지는 잠금 검사를 통과하므로 전부 BadCredentials)
        for (int i = 0; i < MAX_FAILURES; i++) {
            attemptWithWrongPassword("testuser");
        }

        // Then — 잠금 성립 + 자동 해제 기준 시각 존재
        // (뮤턴트: lock() 호출을 지우면 lckYn 이 'N' 으로 남아 이 어서션이 킬)
        assertThat(testUser.getLckCnt()).isEqualTo(MAX_FAILURES);
        assertThat(testUser.isLocked()).isTrue();
        assertThat(testUser.getLckLastPnttm()).isNotNull();
        // 잠금 상태가 반드시 영속되어야 한다 (@Transactional 롤백에 휩쓸리면 기능 자체가 무음 실패)
        verify(userRepository, times(MAX_FAILURES)).save(any(User.class));
        // 로그인 실패 잠금은 새 로그인만 막는다 — 세션차수를 올려 이미 로그인한 사람을 쫓아내지 않는다.
        //   (뮤턴트: 잠글 때 advanceSessionCycle 을 되살리면 킬 — 로그인 ID 만 아는 사람이 관리자를 계속 쫓아낼 수 있다)
        verify(userRepository, never()).advanceSessionCycle(org.mockito.ArgumentMatchers.anyList());

        // 그리고 이후 시도는 BadCredentials 가 아니라 잠금 예외로 전환된다
        Authentication next = new UsernamePasswordAuthenticationToken("testuser", "wrongpassword");
        assertThatThrownBy(() -> authenticationProvider.authenticate(next))
                .isInstanceOf(AccountStatusException.class)
                .hasMessageContaining("locked");
    }

    @Test
    @DisplayName("잠금 - 잠긴 계정은 '올바른' 비밀번호로도 거부된다")
    void lockout_locked_rejectsEvenCorrectPassword() {
        // Given — 방금 잠긴 계정 (잠금 시각 = now)
        User lockedUser = User.builder()
                .userId("lockeduser")
                .esntlId("USR_0000000000002")
                .pswd("{egov}hashedPassword")
                .userNm("Locked User")
                .lckYn("Y")
                .lckCnt(MAX_FAILURES)
                .lckLastPnttm(LocalDateTime.now())
                .build();
        lenient().when(userRepository.findByUserId("lockeduser")).thenReturn(Optional.of(lockedUser));
        // 비밀번호는 '정답'이지만 잠금 검사가 먼저다

        Authentication auth = new UsernamePasswordAuthenticationToken("lockeduser", "password");

        // When & Then
        assertThatThrownBy(() -> authenticationProvider.authenticate(auth))
                .isInstanceOf(AccountStatusException.class)
                .hasMessageContaining("locked");
        // 잠금 유지 + 재시도가 잠금 시각을 연장하지 않는다(연장하면 영구 DoS 가 성립)
        assertThat(lockedUser.isLocked()).isTrue();
        verify(userRepository, never()).save(any(User.class));
    }

    @Test
    @DisplayName("잠금 - 잠금기간(15분) 경과 후에는 자동 해제되어 인증에 성공한다")
    void lockout_afterDuration_autoUnlocksAndAuthenticates() {
        // Given — 16분 전에 잠긴 계정 (실제 sleep 대신 잠금 시각을 과거로 세팅)
        User expiredLockUser = User.builder()
                .userId("expireduser")
                .esntlId("USR_0000000000003")
                .pswd("{egov}hashedPassword")
                .userNm("Expired Lock User")
                .lckYn("Y")
                .lckCnt(MAX_FAILURES)
                .lckLastPnttm(LocalDateTime.now().minusMinutes(LOCK_MINUTES + 1))
                .build();
        lenient().when(userRepository.findByUserId("expireduser")).thenReturn(Optional.of(expiredLockUser));
        lenient().when(egovPasswordEncoder.matches("password", "hashedPassword", "expireduser")).thenReturn(true);
        lenient().when(passwordEncoder.encode(anyString())).thenReturn("{bcrypt}migrated");

        Authentication auth = new UsernamePasswordAuthenticationToken("expireduser", "password");

        // When — 관리자 개입 없이 스스로 풀려야 한다
        Authentication result = authenticationProvider.authenticate(auth);

        // Then
        assertThat(result).isNotNull();
        assertThat(result.getName()).isEqualTo("USR_0000000000003");
        // (뮤턴트: 자동 해제 분기를 지우면 AccountStatusException 이 나서 이 테스트가 킬)
        assertThat(expiredLockUser.isLocked()).isFalse();
        assertThat(expiredLockUser.getLckCnt()).isEqualTo(0);
        assertThat(expiredLockUser.getLckLastPnttm()).isNull();
    }

    @Test
    @DisplayName("잠금 - max-failures<=0 이면 잠금 비활성(가용성 탈출구)")
    void lockout_disabledWhenThresholdNotPositive() {
        // Given — 운영 긴급 회피 스위치
        ReflectionTestUtils.setField(authenticationProvider, "maxLoginFailures", 0);
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(false);

        // When — 임계값을 훌쩍 넘겨 실패
        for (int i = 0; i < MAX_FAILURES + 3; i++) {
            attemptWithWrongPassword("testuser");
        }

        // Then — 카운터는 오르되 잠기지 않는다
        assertThat(testUser.getLckCnt()).isEqualTo(MAX_FAILURES + 3);
        assertThat(testUser.isLocked()).isFalse();
    }

    @Test
    @DisplayName("[2026-10-18] 실패 횟수는 잠근 뒤 다시 읽은 값에서 올린다 — 동시 실패가 먼저 올린 횟수를 잃지 않는다")
    void failureCountsFromTheLockedCurrentRow() {
        // 처음 읽을 때는 0회였지만, 잠금을 얻는 사이 동시 요청 넷이 실패를 커밋했다(DB 의 현재 값 4).
        testUser.unlockAccount();
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(false);
        doAnswer(invocation -> {
            ReflectionTestUtils.setField((Object) invocation.getArgument(0), "lckCnt", MAX_FAILURES - 1);
            return null;
        }).when(userRepository).refreshForUpdate(testUser);

        attemptWithWrongPassword("testuser");

        var order = inOrder(userRepository);
        order.verify(userRepository).refreshForUpdate(testUser);
        order.verify(userRepository).save(testUser);
        assertThat(testUser.getLckCnt()).as("메모리의 낡은 0 에서 올리면 1 이 된다").isEqualTo(MAX_FAILURES);
        assertThat(testUser.isLocked()).as("현재 값으로 임계에 닿았으므로 잠겨야 한다").isTrue();
    }

    @Test
    @DisplayName("[2026-10-18] 잠금을 얻는 사이 다른 요청이 계정을 잠갔으면 횟수를 더 올리지 않고 잠김으로 거부한다")
    void concurrentLockWinsBeforeThisFailureCounts() {
        testUser.unlockAccount();
        lenient().when(userRepository.findByUserId("testuser")).thenReturn(Optional.of(testUser));
        lenient().when(egovPasswordEncoder.matches(anyString(), anyString(), anyString())).thenReturn(false);
        doAnswer(invocation -> {
            User current = invocation.getArgument(0);
            ReflectionTestUtils.setField(current, "lckCnt", MAX_FAILURES);
            current.lockAccount();
            return null;
        }).when(userRepository).refreshForUpdate(testUser);

        assertThatThrownBy(() -> authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("testuser", "wrongpassword")))
                .isInstanceOf(AccountStatusException.class)
                .hasMessageContaining("locked");
        assertThat(testUser.getLckCnt()).isEqualTo(MAX_FAILURES);
        verify(userRepository, never()).save(any(User.class));
    }

    @Test
    @DisplayName("[2026-10-18] 해시 검증과 잠금 사이에 비밀번호가 바뀌면 바뀐 해시로 다시 대조한다")
    void passwordChangedWhileWaitingForTheLockIsReverified() {
        User standardUser = User.builder().userId("std").esntlId("USR_0000000000010")
                .pswd("{bcrypt}old").userNm("Std").lckYn("N").lckCnt(0).build();
        lenient().when(userRepository.findByUserId("std")).thenReturn(Optional.of(standardUser));
        when(passwordEncoder.matches("secret", "{bcrypt}old")).thenReturn(true);
        when(passwordEncoder.matches("secret", "{bcrypt}new")).thenReturn(false);
        doAnswer(invocation -> {
            ReflectionTestUtils.setField((Object) invocation.getArgument(0), "pswd", "{bcrypt}new");
            return null;
        }).when(userRepository).refreshForUpdate(standardUser);

        assertThatThrownBy(() -> authenticationProvider.authenticate(
                new UsernamePasswordAuthenticationToken("std", "secret")))
                .as("옛 비밀번호와 맞았다는 결과로 바뀐 계정에 로그인시키면 안 된다")
                .isInstanceOf(BadCredentialsException.class);
        assertThat(standardUser.getLckCnt()).isEqualTo(1);
    }
}
