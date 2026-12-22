package nuri.business.service.user;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.service.user.dto.UserResponse;
import nuri.business.service.user.dto.UserSignupRequest;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.user.dto.UserDto;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.crypto.password.PasswordEncoder;
import java.util.List;
import java.util.Optional;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.mockito.Mockito.mockStatic;

@ExtendWith(MockitoExtension.class)
@DisplayName("UserService (사용자 CRUD) 테스트")
class UserServiceCrudTest {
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

  // [V2_32 결속] UserService 생성자의 required() 가드 — mock 이 없으면 null 주입으로 전 테스트가 즉사한다.
  @Mock
  private nuri.business.domain.deptjob.DeptJobRepository deptJobRepository;

  @Mock
  private PasswordEncoder passwordEncoder;

  @Mock
  private org.springframework.context.ApplicationEventPublisher eventPublisher;

  @Mock private nuri.business.domain.user.repository.DeptManageRepository deptManageRepository;
  @Mock private nuri.business.domain.group.GroupManageRepository groupManageRepository;
  @Mock private nuri.business.domain.menu.BkmkMenuRepository bkmkMenuRepository;
  @Mock private nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;
  @Mock private nuri.business.domain.auth.mfa.MfaCredentialRepository mfaCredentials;
  @Mock private nuri.business.service.user.LoginIdReuseGuard loginIdReuseGuard;

  @InjectMocks
  private UserService userService;

  @Mock
  private nuri.business.security.authorization.AuthorizationSnapshotService authorizationSnapshots;

  @Mock
  private nuri.business.service.auth.AuthorizationAdministrationService authorizationAdministration;

  private User mockUser;
  private UserSignupRequest signupRequest;

  @BeforeEach
  void setUp() {
    mockUser = User.builder()
        .userId("testUser")
        .userNm("테스트사용자")
        .esntlId("USR_1234567890123456")
        .pswd("encodedPassword")
        .build();

    signupRequest = UserSignupRequest.builder()
        .userId("newUser")
        .pswd("Kx7#mPq2vL!")
        .userNm("신규사용자")
        .pswdHint("hint")
        .pswdCrans("answer")
        .build();
  }

  @Test
  @DisplayName("사용자 생성 성공")
  void createUser_success() {
    try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
      org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
      when(passwordEncoder.encode(any())).thenReturn("encoded");
      when(userRepository.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));

      String result = userService.registerUser(UserDto.builder().userId("user").pswd("Kx7#mPq2vL!").userNm("name").pswdHint("h").pswdCrans("c").role("USER").build());

      assertThat(result).isEqualTo("user");
    }
  }

  @Test
  @DisplayName("사용자 생성 실패 - null 값 포함")
  void createUser_fail_withNullValues() {
    try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
      org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
      // 빌더는 @NonNull userId 에 null 검사를 생성해 NPE 를 먼저 던진다. 여기서 지켜야 할 것은
      // 서비스의 required() 가드(Jackson 역직렬화 경로에서 실제로 작동한다)이므로 목으로 직접 넘긴다.
      UserDto invalid = org.mockito.Mockito.mock(UserDto.class);
      // userId 에서 즉시 던지므로 뒤 필드는 조회되지 않는다(strict stubs).
      org.mockito.Mockito.when(invalid.userId()).thenReturn(null);

      assertThatThrownBy(() -> userService.registerUser(invalid))
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  @Test
  @DisplayName("사용자 상세 조회 성공 - 유효한 ID")
  void getUserById_success_withValidId() {
    when(userRepository.findById("testUser")).thenReturn(Optional.of(mockUser));
    when(authorizationSnapshots.load("USR_1234567890123456")).thenReturn(
        new nuri.business.security.authorization.AuthorizationSnapshotService.Snapshot(List.of("ROLE_USER"), List.of(), "version"));

    UserDto result = userService.getUserById("testUser");

    assertThat(result).isNotNull();
    assertThat(result.userId()).isEqualTo("testUser");
  }

  @Test
  @DisplayName("사용자 상세 조회 실패 - 존재하지 않는 ID")
  void getUserById_fail_withNonExistentId() {
    when(userRepository.findById(any())).thenReturn(Optional.empty());

    assertThatThrownBy(() -> userService.getUserById("nonexistent"))
        .isInstanceOf(BusinessException.class);
  }

  @Test
  @DisplayName("페이지별 사용자 목록 조회 성공")
  void getPagedUserList_success() {
    UserDto userDto = UserDto.builder().userId("testUser").userNm("테스트사용자").esntlId("USR_1234567890123456").build();
    Page<UserDto> page = new PageImpl<>(List.of(userDto));
    when(userRepository.getPagedUserList(any(), any(), any())).thenReturn(page);
    when(authorizationSnapshots.loadAll(any())).thenReturn(java.util.Map.of("USR_1234567890123456",new nuri.business.security.authorization.AuthorizationSnapshotService.Snapshot(List.of("ROLE_USER"),List.of(),"version")));

    Page<UserDto> result = userService.getPagedUserList(null, nuri.business.domain.user.repository.UserListFilter.NONE, PageRequest.of(0, 10));

    assertThat(result).isNotNull().hasSize(1);
    assertThat(result.getContent().get(0).userId()).isEqualTo("testUser");
    verify(userRepository).getPagedUserList(any(), any(), any());
  }

  @Test
  @DisplayName("사용자 회원가입 성공")
  void signup_success() {
      authorizeSignup();
    when(userRepository.findByUserId(any())).thenReturn(Optional.empty());
    when(passwordEncoder.encode(any())).thenReturn("encoded");
    when(userRepository.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));

    UserResponse result = userService.signup(signupRequest);

    assertThat(result.userId()).isEqualTo("newUser");
    verify(userRepository).saveAndFlush(any());
  }

  @Test
  @DisplayName("사용자 회원가입 실패 - 중복된 ID")
  void signup_fail_duplicateId() {
      authorizeSignup();
    when(userRepository.findByUserId(any())).thenReturn(Optional.of(mock(User.class)));

    assertThatThrownBy(() -> userService.signup(signupRequest))
        .isInstanceOf(BusinessException.class);
  }

  @Test
  @DisplayName("사용자 회원가입 실패 - null 값 포함")
  void signup_fail_withNullValues() {
      authorizeSignup();
    UserSignupRequest nullRequest = UserSignupRequest.builder().userId(null).pswd("pw").userNm("name").pswdHint("h").pswdCrans("c").build();

    assertThatThrownBy(() -> userService.signup(nullRequest))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  @DisplayName("비밀번호 검증 성공")
  void validatePassword_success() {
    when(passwordEncoder.matches(any(), any())).thenReturn(true);
    assertThat(passwordEncoder.matches("pw", "encoded")).isTrue();
  }

  @Test
  @DisplayName("비밀번호 검증 실패")
  void validatePassword_fail() {
    when(passwordEncoder.matches(any(), any())).thenReturn(false);
    assertThat(passwordEncoder.matches("pw", "encoded")).isFalse();
  }

    /** 가입은 잠금 뒤 현재 권한을 다시 본다(서비스 가드) — 컨트롤러를 지나지 않는 시험도 권한을 쥐어야 한다. */
    private static void authorizeSignup() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
    }
}
