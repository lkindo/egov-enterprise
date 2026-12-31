package nuri.business.service.user;

import nuri.business.domain.user.repository.UserListFilter;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.user.dto.UserDto;
import nuri.business.service.user.dto.UserSignupRequest;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.util.List;
import java.util.Optional;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("UserService 단위 테스트")
class UserServiceTest {
    @org.junit.jupiter.api.AfterEach
    void clearAuthorization() { org.springframework.security.core.context.SecurityContextHolder.clearContext(); }


    @Mock
    private UserRepository userRepository;

    @Mock
    private nuri.business.domain.auth.RefreshTokenRepository refreshTokenRepository;

    @Mock
    private nuri.business.domain.login.LoginPolicyRepository loginPolicyRepository;

    @Mock
    private nuri.business.domain.user.repository.UserAbsenceRepository userAbsenceRepository;

    @Mock
    private nuri.business.domain.log.UserLogRepository userLogRepository;

    // [V2_32 결속] UserService 가 사용자 삭제 시 부서업무 담당자 참조를 해제한다.
    // 생성자에 required() 가드가 있어 mock 이 없으면 @InjectMocks 가 null 을 넣어 전 테스트가 즉사한다.
    @Mock
    private nuri.business.domain.deptjob.DeptJobRepository deptJobRepository;

    @Mock
    private PasswordEncoder passwordEncoder;

    @Mock
    private org.springframework.context.ApplicationEventPublisher eventPublisher;

    @Mock private nuri.business.domain.user.repository.DeptManageRepository deptManageRepository;
    @Mock private nuri.business.domain.group.GroupManageRepository groupManageRepository;
    @Mock private nuri.business.domain.menu.BkmkMenuRepository bkmkMenuRepository;
    @Mock private nuri.business.security.authorization.AuthorizationSnapshotService authorizationSnapshots;
    @Mock private nuri.business.service.auth.AuthorizationAdministrationService authorizationAdministration;
    @Mock private nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;
    @Mock private nuri.business.domain.auth.mfa.MfaCredentialRepository mfaCredentials;
    @Mock private nuri.business.service.user.LoginIdReuseGuard loginIdReuseGuard;

    @InjectMocks
    private UserService userService;

    @Test
    @DisplayName("조회 뒤 삭제된 사용자는 새로 읽기에 실패해도 500 대신 사용자 없음으로 처리한다")
    void updateUserDeletedWhileWaitingReturnsNotFoundWithoutMutation() {
        User user = User.builder().esntlId("USR_TARGET").userId("target")
                .userNm("Original").pswd("fixture-hash").build();
        given(userRepository.findByUserId("target")).willReturn(Optional.of(user));
        doThrow(new org.springframework.orm.jpa.JpaObjectRetrievalFailureException(
                new jakarta.persistence.EntityNotFoundException("deleted fixture")))
                .when(userRepository).refreshForUpdate(user);
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("target", "USR_TARGET", "ROLE_USER"));

        BusinessException failure = assertThrows(BusinessException.class, () ->
                userService.updateUser("target", UserDto.builder().version(0).userNm("Changed").build()));

        assertEquals(nuri.business.domain.user.exception.UserErrorCode.USER_NOT_FOUND, failure.getErrorCode());
        assertEquals("Original", user.getUserNm());
        verifyNoInteractions(passwordEncoder, eventPublisher, refreshTokenRepository, sensitiveAudit);
    }

    @Test
    void userReadAloneCannotInferAbsencesFromListOrCount() {
        var reader = nuri.foundation.security.service.CustomUserDetails.builder()
                .userId("reader").esntlId("USR_READER").enabled(true).lockAt("N")
                .groups(List.of("ROLE_USER")).permissions(List.of("USER_READ")).authorizationVersion("v1").build();
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                        reader, null, reader.getAuthorities()));
        var filter = UserListFilter.of(null, null, null, true);
        var failure = assertThrows(BusinessException.class, () ->
                userService.getPagedUserList(null, filter, org.springframework.data.domain.PageRequest.of(0, 10)));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED, failure.getErrorCode());
        verifyNoInteractions(userRepository, authorizationSnapshots);
    }

    @Test
    @DisplayName("사용자 목록 페이지의 권한 snapshot을 일괄 조회한다")
    void getPagedUserListLoadsAuthorization() {
        UserDto user = UserDto.builder()
                .userId("user1")
                .userNm("User 1")
                .esntlId("USR1")
                .build();
        var pageable = org.springframework.data.domain.PageRequest.of(0, 10);
        given(userRepository.getPagedUserList(null, UserListFilter.NONE, pageable))
                .willReturn(new org.springframework.data.domain.PageImpl<>(List.of(user), pageable, 1));
        given(authorizationSnapshots.loadAll(List.of("USR1"))).willReturn(java.util.Map.of("USR1",
                new nuri.business.security.authorization.AuthorizationSnapshotService.Snapshot(
                        List.of("ROLE_USER"), List.of("USER_READ"), "version")));

        Page<UserDto> result = userService.getPagedUserList(null, UserListFilter.NONE, pageable);

        assertThat(result.getContent()).extracting(UserDto::userId).containsExactly("user1");
        assertThat(result.getContent().getFirst().groups()).containsExactly("ROLE_USER");
        assertThat(result.getContent().getFirst().permissions()).containsExactly("USER_READ");
        verify(authorizationSnapshots).loadAll(List.of("USR1"));
    }

    @Test
    @DisplayName("사용자 상세 조회 테스트")
    void getUserByIdTest() {
        User user = User.builder()
                .userId("USR1")
                .userNm("User 1")
                .esntlId("USR1")
                .pswd("Kx7#mPq2vL!")
                .build();
        
        given(userRepository.findById("USR1")).willReturn(Optional.of(user));
        given(authorizationSnapshots.load("USR1")).willReturn(new nuri.business.security.authorization.AuthorizationSnapshotService.Snapshot(List.of(),List.of(),"empty"));

        UserDto result = userService.getUserById("USR1");

        assertNotNull(result);
    }

    @Test
    @DisplayName("사용자 등록 테스트 - 성공")
    void registerUserSuccessTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("testuser")).willReturn(Optional.empty());
            given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");
            
            String userId = userService.registerUser(UserDto.builder().userId("testuser").pswd("Kx7#mPq2vL!").userNm("홍길동").role("USER").build());

            assertEquals("testuser", userId);
            verify(userRepository).saveAndFlush(any());
            verify(authorizationAdministration).lockAndAuthorize("USER_CREATE");
            verify(authorizationAdministration).assignNewUser(anyString());
        }
    }

    @Test
    @DisplayName("등록 권한이 잠금 대기 중 회수되면 계정과 기본 그룹을 저장하지 않는다")
    void registerUserRejectsRevocationAfterAdministrationLock() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
        assertTrue(nuri.business.security.util.SecurityUtil.hasPermission("USER_CREATE"));
        var revoked = new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED);
        doThrow(revoked).when(authorizationAdministration).lockAndAuthorize("USER_CREATE");

        var actual = assertThrows(BusinessException.class, () -> userService.registerUser(
                UserDto.builder().userId("newuser").pswd("ValidPass123!").userNm("New user").role("USER").build()));

        assertSame(revoked, actual);
        verify(authorizationAdministration).lockAndAuthorize("USER_CREATE");
        verifyNoMoreInteractions(authorizationAdministration);
        verifyNoInteractions(userRepository, eventPublisher, sensitiveAudit);
    }

    /**
     * 🚨 [2026-08-11 회귀 방어] 등록이 입력값을 **버리지 않는지**.
     *
     * <p>종전 registerUser 는 User.builder() 에 계정 필드 일부만 넣었다. 그래서 관리자가 등록 폼에 채운
     * <b>이메일·연락처·소속 부서가 오류 없이 사라졌다</b> — 성공 토스트까지 뜬 채로.
     *
     * <p>⚠ 위 registerUserSuccessTest 가 이것을 잡지 못한 이유: {@code verify(userRepository).saveAndFlush(any())}
     * 는 "저장이 호출됐다"만 본다. <b>무엇을 저장했는지는 보지 않는다.</b> 그래서 필드를 통째로
     * 버려도 그린이었다. 여기서는 ArgumentCaptor 로 <b>저장된 엔티티의 값</b>을 직접 확인한다.
     *
     * <p>이 공백이 실제로 낳은 2차 피해: 갓 만든 사용자는 항상 이메일이 없었고, 그것이
     * {@code UserDto.emlAddr} 의 @Pattern 이 빈 문자열을 거부하던 문제와 겹쳐
     * "등록은 되는데 수정은 영원히 400" 이라는 증상을 만들었다(E2E 로 확인, 2026-08-11).
     */
    @Test
    @DisplayName("사용자 등록 - 폼이 보낸 이메일·연락처·소속 부서가 실제로 저장된다 (입력값 유실 회귀 방어)")
    void registerUser_persistsOptionalProfileFields() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("newuser")).willReturn(Optional.empty());
            given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");
            // 소속 부서는 실재해야 저장된다(2026-09-17) — tb_user_info.ognz_id 에 물리 FK 가 없어
            //   종전에는 존재하지 않는 부서도 그대로 저장됐다.
            given(deptManageRepository.findByIdForUpdate("ORGNZT_0000000000001"))
                    .willReturn(Optional.of(mock(nuri.business.domain.user.entity.DeptManage.class)));

            // 등록 폼(UserManageForm, create 모드)이 실제로 보내는 필드 집합이다.
            userService.registerUser(UserDto.builder()
                    .userId("newuser")
                    .pswd("ValidPass123!")
                    .userNm("홍길동")
                    .emlAddr("newuser@egov.kr")
                    .mblTelno("01012345678")
                    .ognzId("ORGNZT_0000000000001")
                    .role("USER")
                    .build());

            org.mockito.ArgumentCaptor<User> saved = org.mockito.ArgumentCaptor.forClass(User.class);
            verify(userRepository).saveAndFlush(saved.capture());

            assertEquals("newuser@egov.kr", saved.getValue().getEmlAddr(), "이메일이 저장되지 않았다");
            assertEquals("01012345678", saved.getValue().getMblTelno(), "연락처가 저장되지 않았다");
            assertEquals("ORGNZT_0000000000001", saved.getValue().getOgnzId(), "소속 부서가 저장되지 않았다");
        }
    }

    /**
     * [2026-09-17] "소속 없음" 은 빈 문자열이 아니라 NULL 로 저장돼야 한다.
     *
     * <p>등록 폼의 {@code <option value="">소속 없음 / GLOBAL</option>} 은 빈 문자열을 보내고,
     * E2E 가 캡처한 실제 요청 본문도 {@code "ognzId":""} 다. 빈 문자열은 NULL 이 아니므로
     * V2_102 가 추가한 {@code fk_tb_user_info_tb_ognz_info} 가 그것을 <b>거부한다</b> —
     * 정규화가 빠지면 소속 없는 사용자를 아예 등록할 수 없게 된다.
     */
    @Test
    @DisplayName("사용자 등록 - 소속 없음(빈 문자열)은 NULL 로 저장한다")
    void registerUser_storesBlankDepartmentAsNull() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("nodept")).willReturn(Optional.empty());
            given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");

            userService.registerUser(UserDto.builder()
                    .userId("nodept")
                    .pswd("ValidPass123!")
                    .userNm("무소속")
                    .ognzId("")
                    .role("USER")
                    .build());

            org.mockito.ArgumentCaptor<User> saved = org.mockito.ArgumentCaptor.forClass(User.class);
            verify(userRepository).saveAndFlush(saved.capture());
            assertNull(saved.getValue().getOgnzId(), "빈 문자열 소속이 그대로 저장되면 FK 가 등록을 거부한다");
        }
    }

    @Test
    @DisplayName("사용자 등록 테스트 - 실패 (ID 중복)")
    void registerUserDuplicateIdTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("testuser")).willReturn(Optional.of(mock(User.class)));
            
            assertThrows(BusinessException.class, () ->
                userService.registerUser(UserDto.builder().userId("testuser").pswd("Kx7#mPq2vL!").userNm("홍길동").role("USER").build()));
        }
    }

    /**
     * [2026-09-14] access token subject 는 esntlId 이고 인증 어댑터는 그 값을 로그인 ID 로 먼저 찾는다.
     * 기존 사용자의 esntlId 와 같은 로그인 ID 를 만들 수 있으면 그 사용자의 토큰이 새 계정으로 해석된다.
     * 초기 관리자 식별자는 관리자 등록 ID 규칙(영문·숫자·밑줄 4~20자)을 그대로 통과한다.
     */
    @Test
    @DisplayName("사용자 등록 - 기존 사용자의 내부 식별자와 같은 로그인 ID 는 중복으로 거부한다")
    void registerUserRejectsLoginIdEqualToExistingEsntlId() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            String adminEsntlId = nuri.foundation.constants.Constants.User.SYSTEM_ADMIN_ESNTL_ID;
            given(userRepository.findByUserId(adminEsntlId)).willReturn(Optional.empty());
            given(userRepository.existsById(adminEsntlId)).willReturn(true);

            var error = assertThrows(BusinessException.class, () -> userService.registerUser(
                    UserDto.builder().userId(adminEsntlId).pswd("Kx7#mPq2vL!").userNm("홍길동").role("USER").build()));

            assertEquals(nuri.business.domain.user.exception.UserErrorCode.DUPLICATE_USER_ID, error.getErrorCode());
            verify(userRepository, never()).saveAndFlush(any());
        }
    }

    /**
     * [2026-10-18] 사용자는 물리 삭제되지만 업무 보고·일정·부서 업무 등은 주인을 로그인 ID 로 판정한다. 지워진 계정의
     * 기록이 아직 그 로그인 ID 를 들고 있으면 새 계정이 그 기록을 물려받으므로, 일반 중복과 같은 오류로 거부한다.
     */
    @Test
    @DisplayName("사용자 등록 - 지워진 계정의 기록이 남은 로그인 ID 는 일반 중복과 같은 오류로 거부한다")
    void registerUserRejectsLoginIdStillCarriedByRecords() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("reused")).willReturn(Optional.empty());
            given(userRepository.existsById("reused")).willReturn(false);
            given(loginIdReuseGuard.isStillReferenced("reused")).willReturn(true);

            var error = assertThrows(BusinessException.class, () -> userService.registerUser(
                    UserDto.builder().userId("reused").pswd("Kx7#mPq2vL!").userNm("홍길동").role("USER").build()));

            assertEquals(nuri.business.domain.user.exception.UserErrorCode.DUPLICATE_USER_ID, error.getErrorCode());
            assertEquals(nuri.business.domain.user.exception.UserErrorCode.DUPLICATE_USER_ID.getMessage(), error.getMessage(),
                    "어느 기록이 남았는지 응답 문구로 드러내지 않는다");
            verify(userRepository, never()).saveAndFlush(any());
            verify(authorizationAdministration, never()).assignNewUser(any());
        }
    }

    @Test
    @DisplayName("가입 - 지워진 계정의 기록이 남은 로그인 ID 는 일반 중복과 같은 오류로 거부한다")
    void signupRejectsLoginIdStillCarriedByRecords() {
        authorizeSignup();
        given(userRepository.findByUserId("reused")).willReturn(Optional.empty());
        given(userRepository.existsById("reused")).willReturn(false);
        given(loginIdReuseGuard.isStillReferenced("reused")).willReturn(true);

        var error = assertThrows(BusinessException.class, () -> userService.signup(
                UserSignupRequest.builder().userId("reused").pswd("Kx7#mPq2vL!").userNm("신규유저").build()));

        assertEquals(nuri.business.domain.user.exception.UserErrorCode.DUPLICATE_USER_ID, error.getErrorCode());
        verify(userRepository, never()).saveAndFlush(any());
    }

    @Test
    @DisplayName("비밀번호 변경 테스트 - 성공")
    void changePasswordSuccessTest() {
        User user = mock(User.class);
        given(user.getEsntlId()).willReturn("USR_ESNTL_1");
        given(userRepository.findById("user1")).willReturn(Optional.of(user));
        given(user.getPswd()).willReturn("oldEncoded");

        given(passwordEncoder.matches("old", "oldEncoded")).willReturn(true);
        given(passwordEncoder.encode("Fresh-k7Q#x92")).willReturn("newEncoded");

        assertDoesNotThrow(() -> userService.changePassword("user1", "old", "Fresh-k7Q#x92"));
        verify(user).updatePassword("newEncoded");
        verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("USR_ESNTL_1"));
    }

    @Test
    @DisplayName("추측하기 쉬운 비밀번호는 등록·가입·본인 변경은 해시 전에, 관리자 초기화는 대상을 읽은 뒤 저장 전에 입력 오류로 거부한다")
    void guessablePasswordsAreRejectedBeforeStoringOnEveryPath() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            authorizeSignup();
            User user = mock(User.class);
            lenient().when(user.getEsntlId()).thenReturn("USR_ESNTL_1");
            lenient().when(user.getUserId()).thenReturn("user1");
            lenient().when(user.getPswd()).thenReturn("oldEncoded");
            given(userRepository.findById("user1")).willReturn(Optional.of(user));

            assertGuessable(() -> userService.registerUser(
                    UserDto.builder().userId("guessy").pswd("Password1!").userNm("홍길동").role("USER").build()));
            assertGuessable(() -> userService.signup(
                    UserSignupRequest.builder().userId("guessy").pswd("Qwer1234!").userNm("신규유저").build()));
            // 아이디(user1)가 든 새 비밀번호 — 현재 비밀번호를 대조하기 전에 거부한다.
            assertGuessable(() -> userService.changePassword("user1", "old", "x7User1#q"));
            verify(passwordEncoder, never()).encode(anyString());
            verify(passwordEncoder, never()).matches(anyString(), anyString());

            // 관리자 초기화는 해시를 트랜잭션 밖에서 먼저 계산하고, 대상 아이디와의 대조는 대상을 읽은 뒤에 한다.
            assertGuessable(() -> userService.updatePasswordByAdmin("user1", "Welcome1!"));
            verify(authorizationAdministration).authorizeProtectedAccountChange("USR_ESNTL_1");
            verify(userRepository, never()).saveAndFlush(any());
            verify(user, never()).updatePassword(anyString());
            verify(user, never()).issueTemporaryPassword(anyString());
        }
    }

    private static void assertGuessable(org.junit.jupiter.api.function.Executable call) {
        var error = assertThrows(BusinessException.class, call);
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        assertEquals(PasswordPolicy.GUESSABLE_MESSAGE, error.getMessage());
    }

    @Test
    @DisplayName("🚨 현재 비밀번호와 같은 값으로는 바꾸지 못한다 — 임시 비밀번호 표시만 지워 강제 변경을 건너뛴다")
    void changePasswordRejectsTheSameValue() {
        User user = mock(User.class);
        given(userRepository.findById("user1")).willReturn(Optional.of(user));
        given(user.getPswd()).willReturn("oldEncoded");
        given(passwordEncoder.matches("temporary", "oldEncoded")).willReturn(true);

        BusinessException error = assertThrows(BusinessException.class,
                () -> userService.changePassword("user1", "temporary", "temporary"));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        verify(user, never()).updatePassword(any());
        verify(refreshTokenRepository, never()).deleteAllByEsntlIdIn(any());
    }

    @Test
    @DisplayName("비밀번호 변경 테스트 - 실패 (비밀번호 불일치)")
    void changePasswordFailTest() {
        User user = mock(User.class);
        given(userRepository.findById("user1")).willReturn(Optional.of(user));
        given(user.getPswd()).willReturn("oldEncoded");
        
        given(passwordEncoder.matches("wrong", "oldEncoded")).willReturn(false);

        assertThrows(BusinessException.class, () -> userService.changePassword("user1", "wrong", "Fresh-k7Q#x92"));
    }

    @Test
    @DisplayName("현재 비밀번호 실패 예산은 로그인 실패와 독립이며 로그인 성공으로 지워지지 않는다")
    void changePasswordFailuresKeepASeparateBudget() {
        org.springframework.test.util.ReflectionTestUtils.setField(userService, "maxLoginFailures", 2);
        User user = User.builder().esntlId("USR_ESNTL_1").userId("user1")
                .pswd("oldEncoded").lckCnt(1).build();
        given(userRepository.findById("user1")).willReturn(Optional.of(user));
        given(passwordEncoder.matches("wrong", "oldEncoded")).willReturn(false);

        assertThrows(nuri.business.domain.user.exception.CurrentPasswordMismatchException.class,
                () -> userService.changePassword("user1", "wrong", "Fresh-k7Q#x92"));
        assertThat(user.getLckCnt()).isEqualTo(1);
        assertThat(user.isLocked()).isFalse();
        verify(userRepository, never()).advanceSessionCycle(anyList());

        user.unlockAccount(); // Successful login or expiry of a login-only lock.

        assertThrows(nuri.business.domain.user.exception.CurrentPasswordMismatchException.class,
                () -> userService.changePassword("user1", "wrong", "Fresh-k7Q#x92"));
        assertThat(user.getLckCnt()).isZero();
        assertThat(user.isLocked()).isTrue();
        verify(userRepository).advanceSessionCycle(List.of("USR_ESNTL_1"));
    }

    @Test
    @DisplayName("사용자 정보 수정 테스트 - 본인 성공")
    void updateUserSelfSuccessTest() {
        User user = mock(User.class);
        given(userRepository.findById("user1")).willReturn(Optional.of(user));
        // 소유권 가드는 esntlId 축으로 비교한다. 대상 사용자의 esntlId 를 세워야 '본인' 이 성립한다.
        given(user.getEsntlId()).willReturn("user1");
        given(user.getEditVersion()).willReturn(0);

        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("user1"));
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            userService.updateUser("user1", UserDto.builder().version(0).build());
            verify(user).updateProfile(any(User.ProfileChange.class));
            verify(user).markProfileEdited();
            verify(authorizationAdministration, never()).lockAdministration();
        }
    }

    @Test
    @DisplayName("사용자 정보 수정 테스트 - 타인 실패")
    void updateUserOtherFailTest() {
        User user = mock(User.class);
        given(userRepository.findById("user2")).willReturn(Optional.of(user));
        
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("user1"));
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            assertThrows(BusinessException.class, () -> userService.updateUser("user2", UserDto.builder().build()));
            verify(authorizationAdministration, never()).lockAdministration();
        }
    }

    @Test
    @DisplayName("등록: 가입일자를 Asia/Seoul 오늘(yyyyMMdd)로 기록한다")
    void registerUserStampsSignupDate() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("dated")).willReturn(Optional.empty());
            given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");
            // 고정 시계는 CI 실행 시각과 무관하게 같은 값을 준다(e2e 날짜 폭탄과 같은 함정 방지).
            userService.useSignupClock(java.time.Clock.fixed(java.time.Instant.parse("2026-09-23T00:30:00Z"), java.time.ZoneId.of("Asia/Seoul")));

            userService.registerUser(UserDto.builder().userId("dated").pswd("Kx7#mPq2vL!").userNm("홍길동").role("USER").build());

            var saved = org.mockito.ArgumentCaptor.forClass(User.class);
            verify(userRepository).saveAndFlush(saved.capture());
            assertEquals("20260923", saved.getValue().getSbscrbYmd());
        }
    }

    @Test
    @DisplayName("가입: 가입일자는 시계의 시간대(Asia/Seoul) 기준 날짜다 — UTC 로 세면 하루 어긋나는 경계")
    void signupStampsSignupDateInSeoul() {
        authorizeSignup();
        UserSignupRequest request = UserSignupRequest.builder().userId("dated2").pswd("Kx7#mPq2vL!").userNm("신규유저").build();
        given(userRepository.findByUserId("dated2")).willReturn(Optional.empty());
        given(passwordEncoder.encode(anyString())).willReturn("encoded");
        // UTC 2026-09-22 20:00 = KST 2026-09-23 05:00 — 시간대를 무시하면 22일로 기록된다.
        userService.useSignupClock(java.time.Clock.fixed(java.time.Instant.parse("2026-09-22T20:00:00Z"), java.time.ZoneId.of("Asia/Seoul")));

        userService.signup(request);

        var saved = org.mockito.ArgumentCaptor.forClass(User.class);
        verify(userRepository).saveAndFlush(saved.capture());
        assertEquals("20260923", saved.getValue().getSbscrbYmd());
    }

    @Test
    @DisplayName("회원가입 테스트")
    void signupTest() {
        authorizeSignup();
        UserSignupRequest request = UserSignupRequest.builder()
                .userId("newuser")
                .pswd("Kx7#mPq2vL!")
                .userNm("신규유저")
                .build();

        given(userRepository.findByUserId("newuser")).willReturn(Optional.empty());
        given(passwordEncoder.encode(anyString())).willReturn("encoded");

        userService.signup(request);
        verify(userRepository).saveAndFlush(any());
    }

    @Test
    @DisplayName("사용자 목록 페이지 조회")
    void getPagedUserListTest() {
        Page<UserDto> page = Page.empty();
        given(userRepository.getPagedUserList(anyString(), any(), any())).willReturn(page);
        
        Page<UserDto> result = userService.getPagedUserList("search", UserListFilter.NONE, org.springframework.data.domain.PageRequest.of(0, 10));
        assertNotNull(result);
    }

    @Test
    @DisplayName("사용자 목록 페이지 조회 (검색어 없음)")
    void getPagedUserListWithoutKeywordTest() {
        Page<UserDto> page = Page.empty();
        given(userRepository.getPagedUserList(isNull(), any(), any())).willReturn(page);
        
        Page<UserDto> result = userService.getPagedUserList(null, UserListFilter.NONE, org.springframework.data.domain.PageRequest.of(0, 10));
        assertNotNull(result);
    }

    @Test
    @DisplayName("사용자 삭제 테스트 - 관리자 성공")
    void deleteUserSuccessTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user = mock(User.class);
            given(user.getEsntlId()).willReturn("USR_TEST_ESNTL_0001");
            given(user.getUserId()).willReturn("user1");
            given(userRepository.findByUserId("user1")).willReturn(Optional.of(user));

            userService.deleteUser("user1");
            verify(userRepository).findByUserId("user1");
            verify(userRepository, never()).findById(anyString());
            verify(userRepository, never()).existsById(anyString());
            // [V2_12] 종속 정리(권한매핑) 후 일괄 삭제로 전환됨
            verify(authorizationAdministration).removeDeletedUsers(List.of("USR_TEST_ESNTL_0001"));
            verify(userAbsenceRepository).deleteAllByIdInBatch(List.of("USR_TEST_ESNTL_0001"));
            verify(userAbsenceRepository).clearDelegationsBySubstituteIds(List.of("USR_TEST_ESNTL_0001"));
            verify(bkmkMenuRepository).deleteByUserIdIn(List.of("USR_TEST_ESNTL_0001"));
            verify(userRepository).deleteAllInBatch(List.of(user));
            // [2026-11-25] 삭제한 계정을 같은 트랜잭션에 커밋 사실로 남긴다(ADR-0025 D13).
            verify(sensitiveAudit).recordMutation("ADMIN_USER_DELETE", "USR_TEST_ESNTL_0001");
        }
    }

    @Test
    @DisplayName("사용자 삭제는 로그인 ID가 없으면 내부 ID를 한 번 조회한다")
    void deleteUserFallsBackToEsntlIdOnce() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
        User user = User.builder().userId("user1").esntlId("USR1").userNm("User 1").pswd("encoded").build();
        given(userRepository.findByUserId("USR1")).willReturn(Optional.empty());
        given(userRepository.findById("USR1")).willReturn(Optional.of(user));

        userService.deleteUser("USR1");

        var lookups = inOrder(userRepository);
        lookups.verify(userRepository).findByUserId("USR1");
        lookups.verify(userRepository).findById("USR1");
        verify(userRepository, never()).existsById(anyString());
        verify(authorizationAdministration).removeDeletedUsers(List.of("USR1"));
        verify(loginPolicyRepository).deleteAllByIdInBatch(List.of("user1"));
        verify(bkmkMenuRepository).deleteByUserIdIn(List.of("USR1"));
        verify(userRepository).deleteAllInBatch(List.of(user));
    }

    @Test
    @DisplayName("사용자 등록·수정은 빈 groupId를 null로 정규화하고 없는 groupId는 404로 거부한다")
    void registerAndUpdateUserValidateAndNormalizeGroupId() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
        given(userRepository.findByUserId("grpuser")).willReturn(Optional.empty());
        given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");

        userService.registerUser(UserDto.builder()
                .userId("grpuser").pswd("ValidPass123!").userNm("그룹시험").groupId("   ").role("USER").build());
        org.mockito.ArgumentCaptor<User> saved = org.mockito.ArgumentCaptor.forClass(User.class);
        verify(userRepository).saveAndFlush(saved.capture());
        assertNull(saved.getValue().getGroupId());
        verify(groupManageRepository, never()).existsById(anyString());

        given(groupManageRepository.existsById("MISSING_GRP")).willReturn(false);
        BusinessException missingOnCreate = assertThrows(BusinessException.class, () -> userService.registerUser(
                UserDto.builder().userId("grpuser").pswd("ValidPass123!").userNm("그룹시험").groupId("MISSING_GRP").role("USER").build()));
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, missingOnCreate.getErrorCode());

        User existing = User.builder().userId("edituser").esntlId("USR_EDIT").userNm("수정대상")
                .pswd("encoded").groupId("OLD_GRP").build();
        given(userRepository.findByUserId("edituser")).willReturn(Optional.of(existing));

        userService.updateUser("edituser", UserDto.builder().version(0).userNm("이름만수정").groupId(null).build());
        assertEquals("OLD_GRP", existing.getGroupId());
        assertEquals(1, existing.getEditVersion());

        BusinessException missingOnUpdate = assertThrows(BusinessException.class, () ->
                userService.updateUser("edituser", UserDto.builder().version(existing.getEditVersion()).userNm("없는그룹").groupId("MISSING_GRP").build()));
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, missingOnUpdate.getErrorCode());
        assertEquals("OLD_GRP", existing.getGroupId());
        assertEquals(1, existing.getEditVersion());

        userService.updateUser("edituser", UserDto.builder().version(existing.getEditVersion()).userNm("그룹해제").groupId("").build());
        assertNull(existing.getGroupId());
    }

    @Test
    @DisplayName("사용자 삭제 테스트 - 관리자 권한 없음")
    void deleteUserNoAuthTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            assertThrows(BusinessException.class, () -> userService.deleteUser("user1"));
            verifyNoInteractions(userRepository, authorizationAdministration, eventPublisher);
        }
    }

    @Test
    @DisplayName("사용자 삭제 테스트 - 존재하지 않음")
    void deleteUserNotFoundTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("user1")).willReturn(Optional.empty());
            given(userRepository.findById("user1")).willReturn(Optional.empty());

            BusinessException error = assertThrows(BusinessException.class, () -> userService.deleteUser("user1"));
            assertThat(error.getErrorCode()).isEqualTo(nuri.business.domain.user.exception.UserErrorCode.USER_NOT_FOUND);
            verify(userRepository).findByUserId("user1");
            verify(userRepository).findById("user1");
            verify(userRepository, never()).existsById(anyString());
            verifyNoInteractions(authorizationAdministration, eventPublisher);
        }
    }

    @Test
    @DisplayName("사용자 다중 삭제 - 성공")
    void deleteUserListSuccessTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user1 = mock(User.class);
            User user2 = mock(User.class);
            given(user1.getUserId()).willReturn("user1");
            given(user2.getUserId()).willReturn("user2");
            given(user1.getEsntlId()).willReturn("USR_TEST_ESNTL_0001");
            given(user2.getEsntlId()).willReturn("USR_TEST_ESNTL_0002");
            given(userRepository.findByUserIdIn(List.of("user1", "user2"))).willReturn(List.of(user1, user2));

            userService.deleteUserList(List.of("user1", "user2"));
            // [V2_12] loginId → 사용자 확정 후 종속 정리를 거쳐 일괄 삭제 (기존 PK 불일치 no-op 버그 수정)
            verify(refreshTokenRepository).deleteAllByEsntlIdIn(
                    List.of("USR_TEST_ESNTL_0001", "USR_TEST_ESNTL_0002"));
            verify(userAbsenceRepository).deleteAllByIdInBatch(
                    List.of("USR_TEST_ESNTL_0001", "USR_TEST_ESNTL_0002"));
            verify(userAbsenceRepository).clearDelegationsBySubstituteIds(
                    List.of("USR_TEST_ESNTL_0001", "USR_TEST_ESNTL_0002"));
            verify(userRepository).deleteAllInBatch(List.of(user1, user2));
            // 원장은 요청마다 커밋 기록을 한 행만 받는다(요청 ID·처리 상태 유일) — 일괄 삭제도 대상을 이은 한 행이다.
            verify(sensitiveAudit).recordMutation("ADMIN_USER_DELETE", "USR_TEST_ESNTL_0001,USR_TEST_ESNTL_0002");
            verifyNoMoreInteractions(sensitiveAudit);
        }
    }

    @Test
    @DisplayName("사용자 다중 삭제 - 최대 100개 ID의 종속 정리와 삭제를 허용한다")
    void deleteUserListAcceptsMaximumBatchSize() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
        List<User> users = IntStream.range(0, 100)
                .mapToObj(i -> User.builder().userId("user" + i).esntlId("USR_BATCH_" + i).build())
                .toList();
        List<String> userIds = users.stream().map(User::getUserId).toList();
        List<String> esntlIds = users.stream().map(User::getEsntlId).toList();
        given(userRepository.findByUserIdIn(userIds)).willReturn(users);

        userService.deleteUserList(userIds);

        verify(userRepository, never()).findByUserId(anyString());
        verify(userRepository, never()).findById(anyString());
        verify(userRepository, never()).findByEsntlIdIn(anyCollection());

        verify(authorizationAdministration).lockAndAuthorize("USER_DELETE");
        verify(refreshTokenRepository).deleteAllByEsntlIdIn(esntlIds);
        verify(loginPolicyRepository).deleteAllByIdInBatch(userIds);
        verify(userRepository).deleteAllInBatch(users);
    }

    @Test
    @DisplayName("사용자 다중 삭제 - 중복을 포함한 입력 101개는 DB 조회와 삭제 전에 거부한다")
    void deleteUserListRejectsOversizedBatchBeforeRepositoryAccess() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
        List<String> userIds = java.util.Collections.nCopies(101, "user1");

        BusinessException error = assertThrows(BusinessException.class, () -> userService.deleteUserList(userIds));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        verifyNoInteractions(userRepository, refreshTokenRepository, loginPolicyRepository,
                userAbsenceRepository, userLogRepository, deptJobRepository,
                authorizationAdministration, eventPublisher);
    }

    @Test
    @DisplayName("사용자 다중 삭제 - 빈 목록은 조회와 삭제 없이 성공한다")
    void deleteUserListPreservesEmptyBatchNoOp() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));

        userService.deleteUserList(List.of());

        verifyNoInteractions(userRepository, refreshTokenRepository, loginPolicyRepository,
                userAbsenceRepository, userLogRepository, deptJobRepository,
                authorizationAdministration, eventPublisher);
    }

    @Test
    @DisplayName("사용자 다중 삭제 - 초과 입력도 기존 삭제 권한 검사를 먼저 통과해야 한다")
    void deleteUserListPreservesAuthorizationBeforeSizeValidation() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));

        BusinessException error = assertThrows(BusinessException.class,
                () -> userService.deleteUserList(java.util.Collections.nCopies(101, "user1")));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verifyNoInteractions(userRepository, refreshTokenRepository, loginPolicyRepository,
                userAbsenceRepository, userLogRepository, deptJobRepository,
                authorizationAdministration, eventPublisher);
    }

    @Test
    @DisplayName("사용자 다중 삭제 - 시스템 관리자 계정이 섞이면 사유를 밝혀 전체를 거부한다")
    void deleteUserListRejectsSystemAdminWithReason() {
        // [2026-10-01] 종전에는 사유 없는 '접근 권한이 없습니다' 라, 삭제 권한이 있는 관리자가 왜 막혔는지 알 수 없었다.
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user1 = mock(User.class);
            User admin = mock(User.class);
            given(user1.getUserId()).willReturn("user1");
            given(admin.getUserId()).willReturn("webmaster");
            given(user1.getEsntlId()).willReturn("USR_TEST_ESNTL_0001");
            given(admin.getEsntlId()).willReturn(nuri.foundation.constants.Constants.User.SYSTEM_ADMIN_ESNTL_ID);
            given(userRepository.findByUserIdIn(List.of("user1", "webmaster"))).willReturn(List.of(user1, admin));

            var error = assertThrows(BusinessException.class,
                    () -> userService.deleteUserList(List.of("user1", "webmaster")));

            assertEquals(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
            assertEquals("시스템 관리자 계정은 삭제할 수 없습니다. 선택에서 빼고 다시 시도해 주세요.", error.getMessage());
            verify(userRepository, never()).deleteAllInBatch(anyList());
        }
    }

    @Test
    @DisplayName("사용자 상태 다중 변경 - 성공")
    void updateUsersStatusSuccessTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user = mock(User.class);
            given(user.getEsntlId()).willReturn("USR_STATUS_1");
            given(userRepository.findByUserIdIn(List.of("user1"))).willReturn(List.of(user));

            userService.updateUsersStatus(List.of("user1"), "ACTIVE");
            verify(user).updateStatus("ACTIVE");
            verify(userRepository).saveAllAndFlush(List.of(user));
            verify(userRepository, never()).findAllById(anyList());
            verify(sensitiveAudit).recordMutation("ADMIN_STATUS_CHANGE", "USR_STATUS_1");
        }
    }

    @Test
    @DisplayName("사용자 상태 다중 변경 - loginId 일부가 없으면 부분 성공하지 않는다")
    void updateUsersStatusRejectsUnknownLoginIdTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User existing = mock(User.class);
            given(userRepository.findByUserIdIn(List.of("user1", "missing"))).willReturn(List.of(existing));

            BusinessException error = assertThrows(BusinessException.class,
                    () -> userService.updateUsersStatus(List.of("user1", "missing"), "ACTIVE"));

            assertSame(nuri.business.domain.user.exception.UserErrorCode.USER_NOT_FOUND, error.getErrorCode());
            verify(existing, never()).updateStatus(anyString());
            verify(userRepository, never()).saveAll(anyList());
        }
    }

    @Test
    @DisplayName("사용자 부서 다중 변경 - 성공")
    void moveUsersToDeptSuccessTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user = mock(User.class);
            given(user.getEsntlId()).willReturn("USR_DEPT_1");
            given(userRepository.findByUserIdIn(List.of("user1"))).willReturn(List.of(user));
            given(deptManageRepository.findByIdForUpdate("DEPT1"))
                    .willReturn(Optional.of(mock(nuri.business.domain.user.entity.DeptManage.class)));

            userService.moveUsersToDept(List.of("user1"), "DEPT1");
            verify(authorizationAdministration).lockAndAuthorize("USER_DEPT");
            org.mockito.InOrder lockOrder = org.mockito.Mockito.inOrder(userRepository, deptManageRepository);
            lockOrder.verify(userRepository).refreshForUpdate(user);
            lockOrder.verify(deptManageRepository).findByIdForUpdate("DEPT1");
            verify(user).updateOrgnztId("DEPT1");
            verify(userRepository).saveAll(List.of(user));
            verify(sensitiveAudit).recordMutation("ADMIN_DEPT_MOVE", "USR_DEPT_1");
        }
    }

    @Test
    @DisplayName("부서 이동 권한이 잠금 대기 중 회수되면 사용자 조회와 변경을 시작하지 않는다")
    void moveUsersToDeptRejectsRevocationAfterAdministrationLock() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
        assertTrue(nuri.business.security.util.SecurityUtil.hasPermission("USER_DEPT"));
        var revoked = new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED);
        doThrow(revoked).when(authorizationAdministration).lockAndAuthorize("USER_DEPT");

        var actual = assertThrows(BusinessException.class,
                () -> userService.moveUsersToDept(List.of("user1"), "DEPT1"));

        assertSame(revoked, actual);
        verify(authorizationAdministration).lockAndAuthorize("USER_DEPT");
        verifyNoMoreInteractions(authorizationAdministration);
        verifyNoInteractions(userRepository, eventPublisher, sensitiveAudit);
    }

    @Test
    @DisplayName("관리자 비밀번호 변경 - 성공")
    void updatePasswordByAdminSuccessTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user = mock(User.class);
            given(user.getEsntlId()).willReturn("USR_ESNTL_1");
            given(userRepository.findById("user1")).willReturn(Optional.of(user));
            given(passwordEncoder.encode("newpwd")).willReturn("encoded");

            userService.updatePasswordByAdmin("user1", "newpwd");
            // [결정 18] 관리자가 정한 비밀번호는 임시다 — 본인이 바꾸기 전까지 다른 기능을 막는다.
            verify(user).issueTemporaryPassword("encoded");
            // [DIP B4 P7, D5] 초기화는 잠금도 푼다 — 잠긴 채면 새 비밀번호로도 잠금 시간이 지날 때까지 못 들어온다.
            verify(user).unlockAccount();
            // 관리자 초기화도 이전 자격으로 발급된 refresh token 을 남기지 않는다.
            verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("USR_ESNTL_1"));
            // [V2_153] 이미 발급된 access token 도 세션차수를 올려 끊는다.
            verify(userRepository).advanceSessionCycle(List.of("USR_ESNTL_1"));
        }
    }

    @Test
    @DisplayName("[V2_153] 강제 로그아웃은 USER_STATUS 권한자만 하고, 세션차수를 올리고 refresh token 을 지우며 민감 감사에 남긴다")
    void forceLogoutRevokesEverySessionOfTheTarget() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user = User.builder().userId("user1").esntlId("USR_ESNTL_1").userNm("대상").pswd("{bcrypt}x").build();
            given(userRepository.findByUserId("user1")).willReturn(Optional.of(user));

            userService.forceLogout("user1");

            var order = org.mockito.Mockito.inOrder(authorizationAdministration, userRepository, refreshTokenRepository, sensitiveAudit);
            order.verify(authorizationAdministration).lockAndAuthorize("USER_STATUS");
            order.verify(authorizationAdministration).authorizeProtectedAccountChange("USR_ESNTL_1");
            order.verify(userRepository).advanceSessionCycle(List.of("USR_ESNTL_1"));
            order.verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("USR_ESNTL_1"));
            order.verify(userRepository).recordLogout(eq("USR_ESNTL_1"), any(java.time.LocalDateTime.class));
            order.verify(sensitiveAudit).recordMutation("ADMIN_FORCE_LOGOUT", "USR_ESNTL_1");
            assertEquals("{bcrypt}x", user.getPswd());

            org.mockito.Mockito.clearInvocations(userRepository);
            org.mockito.Mockito.clearInvocations(refreshTokenRepository);
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            assertThrows(BusinessException.class, () -> userService.forceLogout("user1"));
            verify(userRepository, never()).advanceSessionCycle(any());
        }
    }

    @Test
    @DisplayName("[DIP B4 P7] 계정 잠금 해제는 USER_STATUS 권한자만 하고 비밀번호·세션은 건드리지 않는다")
    void unlockUserTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            User user = User.builder().userId("user1").esntlId("USR_ESNTL_1").userNm("잠긴 사용자").pswd("{bcrypt}x")
                    .lckYn("Y").lckCnt(5).build();
            given(userRepository.findByUserId("user1")).willReturn(Optional.of(user));

            userService.unlockUser("user1");

            assertFalse(user.isLocked());
            assertEquals(0, user.getLckCnt());
            verify(refreshTokenRepository, never()).deleteAllByEsntlIdIn(any());
            verify(sensitiveAudit).recordMutation("ADMIN_UNLOCK", "USR_ESNTL_1");

            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            assertThrows(BusinessException.class, () -> userService.unlockUser("user1"));
        }
    }

    @Test
    @DisplayName("ID 중복 체크는 활성 loginId·esntlId 충돌·재사용 금지 이력을 모두 차단한다")
    void checkIdDplctTest() {
        given(userRepository.findByUserId("user1")).willReturn(Optional.of(mock(User.class)));
        assertTrue(userService.checkIdDplct("user1"));

        given(userRepository.findByUserId("USRCNFRM_00000000001")).willReturn(Optional.empty());
        given(userRepository.existsById("USRCNFRM_00000000001")).willReturn(true);
        assertTrue(userService.checkIdDplct("USRCNFRM_00000000001"));

        given(userRepository.findByUserId("retired1")).willReturn(Optional.empty());
        given(userRepository.existsById("retired1")).willReturn(false);
        given(loginIdReuseGuard.isStillReferenced("retired1")).willReturn(true);
        assertTrue(userService.checkIdDplct("retired1"));

        given(userRepository.findByUserId("fresh1")).willReturn(Optional.empty());
        given(userRepository.existsById("fresh1")).willReturn(false);
        given(loginIdReuseGuard.isStillReferenced("fresh1")).willReturn(false);
        assertFalse(userService.checkIdDplct("fresh1"));
    }

    @Test
    @DisplayName("사용자 등록은 알 수 없는 역할 요청을 거부한다")
    void registerUserInvalidRoleTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("testuser")).willReturn(Optional.empty());
            given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");
            
            var error=assertThrows(BusinessException.class,() -> userService.registerUser(UserDto.builder().userId("testuser").pswd("Kx7#mPq2vL!").userNm("홍길동").role("INVALID_ROLE").build()));
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,error.getErrorCode());
            verify(userRepository,never()).saveAndFlush(any());
            verify(authorizationAdministration,never()).assignNewUser(anyString());
        }
    }

    @Test
    @DisplayName("사용자 등록 테스트 - 관리자 권한 없음")
    void registerUserNoAuthTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            assertThrows(BusinessException.class, () -> 
                userService.registerUser(UserDto.builder().userId("testuser").pswd("Kx7#mPq2vL!").userNm("홍길동").role("USER").build()));
        }
    }

    @Test
    @DisplayName("사용자 다중 삭제 - 관리자 권한 없음")
    void deleteUserListNoAuthTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            assertThrows(BusinessException.class, () -> userService.deleteUserList(List.of("user1", "user2")));
        }
    }

    @Test
    @DisplayName("관리자 비밀번호 변경 - 관리자 권한 없음")
    void updatePasswordByAdminNoAuthTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            assertThrows(BusinessException.class, () -> userService.updatePasswordByAdmin("user1", "newpwd"));
            verify(refreshTokenRepository, never()).deleteAllByEsntlIdIn(anyList());
        }
    }

    @Test
    @DisplayName("사용자 상태 다중 변경 - 관리자 권한 없음")
    void updateUsersStatusNoAuthTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            assertThrows(BusinessException.class, () -> userService.updateUsersStatus(List.of("user1"), "ACTIVE"));
        }
    }

    @Test
    @DisplayName("사용자 부서 다중 변경 - 관리자 권한 없음")
    void moveUsersToDeptNoAuthTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_USER"));
            
            assertThrows(BusinessException.class, () -> userService.moveUsersToDept(List.of("user1"), "DEPT1"));
        }
    }

    @Test
    @DisplayName("사용자 정보 조회 - 존재하지 않는 사용자 ID")
    void getUserByIdNotFoundTest() {
        given(userRepository.findByUserId("unknown")).willReturn(Optional.empty());
        given(userRepository.findById("unknown")).willReturn(Optional.empty());

        assertThrows(BusinessException.class, () -> userService.getUserById("unknown"));
    }

    @Test
    @DisplayName("사용자 등록 테스트 - 롤 파라미터가 null/empty인 경우")
    void registerUserEmptyRoleTest() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("testuser2")).willReturn(Optional.empty());
            given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");
            
            // roleName = ""
            String userId = userService.registerUser(UserDto.builder().userId("testuser2").pswd("Kx7#mPq2vL!").userNm("홍길동").role("").build());

            assertEquals("testuser2", userId);
            verify(userRepository).saveAndFlush(any());
        }
    }
    /**
     * 소속 부서 참조 무결성. [2026-09-17]
     *
     * <p>{@code tb_user_info.ognz_id} 에는 물리 FK 가 없다. 삭제 방향은 부서 삭제 가드가 닫고 있지만
     * 쓰기 방향은 열려 있어 존재하지 않는 부서를 그대로 저장할 수 있었다.
     *
     * <p>⚠ 검사 대상은 <b>요청이 실제로 보낸 값</b>이고, 그것도 <b>기존과 다를 때만</b>이다.
     * 해석된 결과값을 검사하면 이미 고아 소속을 가진 사용자가 이름·연락처조차 고치지 못한다 —
     * {@code /users/me} 경계는 소속을 역직렬화하지 않아 본인에게는 빠져나올 수단이 아예 없다.
     */
    @Test
    @DisplayName("존재하지 않는 부서로는 등록·일괄 이동이 거부되고, 기존 소속을 그대로 둔 수정은 통과한다")
    void departmentReferenceIsValidatedOnlyForChangedRequestValues() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(userRepository.findByUserId("newuser")).willReturn(Optional.empty());
            given(passwordEncoder.encode(anyString())).willReturn("encodedPassword");
            given(deptManageRepository.findByIdForUpdate("GHOST_DEPT")).willReturn(Optional.empty());

            // (가) 등록 — 없는 부서는 거부한다.
            var register = UserDto.builder().userId("newuser").pswd("ValidPass123!").userNm("홍길동")
                    .ognzId("GHOST_DEPT").role("USER").build();
            BusinessException rejected = assertThrows(BusinessException.class,
                    () -> userService.registerUser(register));
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, rejected.getErrorCode());
            verify(userRepository, never()).saveAndFlush(org.mockito.ArgumentMatchers.any());

            // (나) 일괄 이동 — 사용자 → 부서 순으로 잠근 뒤 없는 부서는 RESOURCE_NOT_FOUND 로 거부한다.
            User moveTarget = mock(User.class);
            given(userRepository.findByUserIdIn(List.of("user1"))).willReturn(List.of(moveTarget));
            BusinessException moveRejected = assertThrows(BusinessException.class,
                    () -> userService.moveUsersToDept(List.of("user1"), "GHOST_DEPT"));
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, moveRejected.getErrorCode());
            verify(userRepository, never()).saveAll(org.mockito.ArgumentMatchers.anyList());

            // (다) 대조군 — 기존 고아 소속을 그대로 왕복시키는 수정은 막지 않는다.
            //     이 단언이 깨지면 고아 소속 사용자가 이름조차 고치지 못하게 된 것이다.
            User existing = User.builder().userId("orphan").userNm("기존").esntlId("ESNTL_ORPHAN")
                    .ognzId("GHOST_DEPT").role(nuri.business.domain.user.entity.Role.USER).build();
            given(userRepository.findByUserId("orphan")).willReturn(Optional.of(existing));
            userService.updateUser("orphan", UserDto.builder().version(0).userNm("바뀐 이름")
                    .ognzId("GHOST_DEPT").build());
            assertEquals("바뀐 이름", existing.getUserNm(), "고아 소속 때문에 이름 수정이 막혔다");
        }
    }

    @Test
    @DisplayName("[H3] 정보 수정으로 소속 부서를 바꾸려면 USER_DEPT 를 확인하고, 거부되면 아무것도 바꾸지 않는다 — 소속을 그대로 둔 수정은 묻지 않는다")
    void updateUserDepartmentChangeRequiresDepartmentPermission() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
            given(deptManageRepository.findByIdForUpdate("DEPT_NEW"))
                    .willReturn(Optional.of(mock(nuri.business.domain.user.entity.DeptManage.class)));
            // 부서 변경 권한 판정을 한 번만 스텁하고(스텁 호출도 호출로 세므로 기록을 비운다) 거부 여부는 깃발로 바꾼다.
            BusinessException denied = new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED);
            java.util.concurrent.atomic.AtomicBoolean deny = new java.util.concurrent.atomic.AtomicBoolean(false);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.assertPermission("USER_DEPT"))
                    .thenAnswer(invocation -> { if (deny.get()) throw denied; return null; });
            mockedSecurity.clearInvocations();

            // (가) 소속을 그대로 둔 수정 — 부서 변경 권한을 묻지 않는다.
            User same = User.builder().userId("same").userNm("기존").esntlId("ESNTL_SAME")
                    .ognzId("DEPT_OLD").role(nuri.business.domain.user.entity.Role.USER).build();
            given(userRepository.findByUserId("same")).willReturn(Optional.of(same));
            userService.updateUser("same", UserDto.builder().version(0).userNm("새 이름").ognzId("DEPT_OLD").build());
            mockedSecurity.verify(() -> nuri.business.security.util.SecurityUtil.assertPermission("USER_DEPT"), never());
            assertEquals("새 이름", same.getUserNm());

            // (나) 소속을 바꾸는 수정 — USER_DEPT 가 없으면(거부) 이름도 소속도 그대로다.
            User moved = User.builder().userId("moved").userNm("기존").esntlId("ESNTL_MOVED")
                    .ognzId("DEPT_OLD").role(nuri.business.domain.user.entity.Role.USER).build();
            given(userRepository.findByUserId("moved")).willReturn(Optional.of(moved));
            deny.set(true);
            assertSame(denied, assertThrows(BusinessException.class, () -> userService.updateUser("moved",
                    UserDto.builder().version(0).userNm("바뀐 이름").ognzId("DEPT_NEW").build())));
            assertEquals("기존", moved.getUserNm());
            assertEquals("DEPT_OLD", moved.getOgnzId());
            // 소속을 그대로 둔 수정과 거부된 변경은 민감 작업 원장에 남기지 않는다.
            verify(sensitiveAudit, never()).recordMutation(anyString(), anyString());

            // (다) 허용되면 소속이 바뀌고, 일괄 이동과 같은 작업으로 원장에 남는다.
            deny.set(false);
            userService.updateUser("moved", UserDto.builder().version(0).ognzId("DEPT_NEW").build());
            assertEquals("DEPT_NEW", moved.getOgnzId());
            mockedSecurity.verify(() -> nuri.business.security.util.SecurityUtil.assertPermission("USER_DEPT"), org.mockito.Mockito.times(2));
            verify(sensitiveAudit).recordMutation("ADMIN_DEPT_MOVE", "ESNTL_MOVED");

            // (라) 소속 없는 사용자의 이름 수정 — 폼은 빈 소속을 "" 로 보낸다. 저장값 null 과 같은 상태라 부서 변경 권한을 묻지 않는다.
            User unassigned = User.builder().userId("unassigned").userNm("기존").esntlId("ESNTL_UNASSIGNED")
                    .role(nuri.business.domain.user.entity.Role.USER).build();
            given(userRepository.findByUserId("unassigned")).willReturn(Optional.of(unassigned));
            userService.updateUser("unassigned", UserDto.builder().version(0).userNm("새 이름").ognzId("").build());
            assertEquals("새 이름", unassigned.getUserNm());
            mockedSecurity.verify(() -> nuri.business.security.util.SecurityUtil.assertPermission("USER_DEPT"), org.mockito.Mockito.times(2));
            verify(sensitiveAudit, never()).recordMutation("ADMIN_DEPT_MOVE", "ESNTL_UNASSIGNED");

            // (마) 실제 소속을 "" 로 지우는 것은 소속 변경이다 — 부서 변경 권한을 다시 묻는다. (다)의 저장으로 편집 버전이 1 이 됐다.
            userService.updateUser("moved", UserDto.builder().version(1).ognzId("").build());
            assertNull(moved.getOgnzId());
            mockedSecurity.verify(() -> nuri.business.security.util.SecurityUtil.assertPermission("USER_DEPT"), org.mockito.Mockito.times(3));
            verify(sensitiveAudit, org.mockito.Mockito.times(2)).recordMutation("ADMIN_DEPT_MOVE", "ESNTL_MOVED");
            verify(sensitiveAudit, org.mockito.Mockito.times(2)).recordMutation(anyString(), anyString());
        }
    }

    @Test
    @DisplayName("[DIP B5 F5] 부서 소속 수신자 — 없는 부서는 404, 상한보다 하나 더 읽어 넘치면 상한만 담고 truncated 를 알린다")
    void departmentRecipientsRejectUnknownDepartmentAndReportTruncation() {
        given(deptManageRepository.existsById("GHOST_DEPT")).willReturn(false);
        BusinessException rejected = assertThrows(BusinessException.class,
                () -> userService.getDepartmentRecipients("GHOST_DEPT"));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, rejected.getErrorCode());
        assertThrows(BusinessException.class, () -> userService.getDepartmentRecipients(" "));
        verify(userRepository, never()).findActiveDepartmentMembers(anyString(), org.mockito.ArgumentMatchers.anyInt());

        int max = UserService.DEPARTMENT_RECIPIENT_MAX;
        List<nuri.business.service.user.dto.UserSearchDto> overflow = java.util.stream.IntStream.rangeClosed(1, max + 1)
                .mapToObj(i -> new nuri.business.service.user.dto.UserSearchDto("E" + i, "사용자" + i, "부서", false))
                .toList();
        given(deptManageRepository.existsById("DEPT1")).willReturn(true);
        given(userRepository.findActiveDepartmentMembers("DEPT1", max + 1)).willReturn(overflow);

        var result = userService.getDepartmentRecipients("DEPT1");
        assertEquals(max, result.members().size());
        assertTrue(result.truncated());
        assertEquals("E" + max, result.members().get(max - 1).esntlId());

        // 대조군 — 딱 상한이면 넘친 것이 아니다.
        given(userRepository.findActiveDepartmentMembers("DEPT1", max + 1)).willReturn(overflow.subList(0, max));
        var exact = userService.getDepartmentRecipients("DEPT1");
        assertEquals(max, exact.members().size());
        assertFalse(exact.truncated());
    }

    @Test
    @DisplayName("[결정 18] 관리자 초기화는 임시 비밀번호로 표시하고, 본인이 바꾸면 표시가 풀린다")
    void temporaryPasswordLifecycle() {
        User user = User.builder().userId("user1").esntlId("USR_ESNTL_1").userNm("대상").pswd("{bcrypt}old").build();
        assertThat(user.isTemporaryPassword()).as("새 계정은 바꿀 의무가 없다").isFalse();

        user.issueTemporaryPassword("{bcrypt}reset");
        assertThat(user.isTemporaryPassword()).isTrue();

        user.updatePassword("{bcrypt}mine");
        assertThat(user.isTemporaryPassword()).as("본인이 바꾸면 더 이상 임시가 아니다").isFalse();
    }

    @Test
    @DisplayName("[결정 18] 사용자 상세는 비밀번호 변경 필요와 추가 인증 사용 여부를 싣는다")
    void detailCarriesPasswordChangeAndMfaState() {
        User user = User.builder().userId("user1").esntlId("USR_ESNTL_1").userNm("대상").pswd("{bcrypt}old").build();
        user.issueTemporaryPassword("{bcrypt}reset");
        given(userRepository.findByUserId("user1")).willReturn(Optional.of(user));
        given(authorizationSnapshots.load("USR_ESNTL_1")).willReturn(
                new nuri.business.security.authorization.AuthorizationSnapshotService.Snapshot(List.of(), List.of(), "v1"));
        nuri.business.domain.auth.mfa.MfaCredential credential = mock(nuri.business.domain.auth.mfa.MfaCredential.class);
        given(credential.isActive()).willReturn(true);
        given(mfaCredentials.findBySubject("USR_ESNTL_1")).willReturn(Optional.of(credential));

        UserDto detail = userService.getUserById("user1");

        assertThat(detail.passwordChangeRequired()).isTrue();
        assertThat(detail.mfaEnabled()).isTrue();
    }

    @Test
    @DisplayName("사용자 상태·부서 다중 변경은 101개 초과 ID를 조회 전에 INVALID_INPUT_VALUE 로 거부한다")
    void bulkMutationsRejectOversizedBatchBeforeRepositoryLookup() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
        List<String> oversized = java.util.Collections.nCopies(101, "user1");

        BusinessException statusError = assertThrows(BusinessException.class,
                () -> userService.updateUsersStatus(oversized, "P"));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, statusError.getErrorCode());

        BusinessException deptError = assertThrows(BusinessException.class,
                () -> userService.moveUsersToDept(oversized, "DEPT1"));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, deptError.getErrorCode());

        verifyNoInteractions(userRepository, deptManageRepository);
    }

    /** 가입은 잠금 뒤 현재 권한을 다시 본다(서비스 가드) — 컨트롤러를 지나지 않는 시험도 권한을 쥐어야 한다. */
    private static void authorizeSignup() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
    }
}
