package nuri.business.service.user;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import jakarta.validation.Validation;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import nuri.business.core.bulk.BulkProblem;
import nuri.business.core.bulk.BulkRow;
import nuri.business.domain.group.GroupManageRepository;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.user.dto.UserBulkCheckRow;
import nuri.business.service.user.dto.UserDto;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;

@ExtendWith(MockitoExtension.class)
@DisplayName("사용자 일괄 등록")
class UserBulkRegistrationTest {

    private static final String PASSWORD = "Kx7#mPq2vL!w";

    @Mock private UserRepository userRepository;
    @Mock private DeptManageRepository deptManageRepository;
    @Mock private GroupManageRepository groupManageRepository;
    @Mock private PasswordEncoder passwordEncoder;
    @Mock private AuthorizationAdministrationService authorizationAdministration;
    @Mock private SensitiveAuditPort sensitiveAudit;
    @Mock private LoginIdReuseGuard loginIdReuseGuard;
    // 생성자가 모두 요구하지만 등록 경로는 쓰지 않는다.
    @Mock private nuri.business.domain.auth.RefreshTokenRepository refreshTokenRepository;
    @Mock private nuri.business.domain.login.LoginPolicyRepository loginPolicyRepository;
    @Mock private nuri.business.domain.user.repository.UserAbsenceRepository userAbsenceRepository;
    @Mock private nuri.business.domain.log.UserLogRepository userLogRepository;
    @Mock private nuri.business.domain.deptjob.DeptJobRepository deptJobRepository;
    @Mock private nuri.business.domain.menu.BkmkMenuRepository bkmkMenuRepository;
    @Mock private org.springframework.context.ApplicationEventPublisher eventPublisher;
    @Mock private nuri.business.security.authorization.AuthorizationSnapshotService authorizationSnapshots;
    @Mock private nuri.business.domain.auth.mfa.MfaCredentialRepository mfaCredentials;
    @InjectMocks private UserService users;
    private UserBulkCheckService checks;

    @BeforeEach
    void setUp() {
        checks = new UserBulkCheckService(users, deptManageRepository, Validation.buildDefaultValidatorFactory().getValidator());
        signIn("USER_CREATE", "DEPT_READ");
        lenient().when(passwordEncoder.encode(anyString())).thenReturn("encoded");
        lenient().when(deptManageRepository.findAll()).thenReturn(List.of(
                dept("HQ", "경영본부", null), dept("HR", "인사팀", "HQ"), dept("T1", "지원팀", null), dept("T2", "지원팀", "HQ")));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("검사는 부서를 경로와 ID 로 풀고 전화번호의 구분 글자를 빼며 아무것도 저장하지 않는다")
    void resolvesDepartmentAndPhones() {
        UserBulkCheckRow row = checks.check(List.of(row(2, Map.of("아이디", "kim01", "이름", "김하나", "부서", "인사팀",
                "휴대전화", "010-1234 5678", "이메일", "kim@example.go.kr")))).getFirst();

        assertThat(row).isEqualTo(new UserBulkCheckRow(2, "kim01", "김하나", "HR", "경영본부 > 인사팀", "", "",
                "kim@example.go.kr", "01012345678", "", List.of()));
        verify(userRepository, never()).saveAndFlush(any());
        verifyNoInteractions(authorizationAdministration, sensitiveAudit, passwordEncoder);
    }

    @Test
    @DisplayName("등록 창과 같은 제약·겹친 아이디·쓸 수 없는 아이디·찾지 못한 부서를 칸마다 한 가지 이유로 알린다")
    void reportsProblems() {
        given(loginIdReuseGuard.findStillReferenced(anyCollection())).willReturn(Set.of("ghost1"));
        given(userRepository.findByUserIdIn(anyCollection())).willReturn(List.of(user("USR_1", "taken1")));
        given(userRepository.findByEsntlIdIn(anyCollection())).willReturn(List.of(user("USRCNFRM_1", "other")));

        List<UserBulkCheckRow> rows = checks.check(List.of(
                row(2, Map.of("아이디", "taken1", "이름", "김하나")), row(3, Map.of("아이디", "ghost1", "이름", "김둘")),
                row(4, Map.of("아이디", "USRCNFRM_1", "이름", "김셋")), row(5, Map.of("아이디", "same01", "이름", "김넷")),
                row(6, Map.of("아이디", "same01", "이름", "김다섯")), row(7, Map.of("아이디", "ab", "이름", "김-여섯", "이메일", "없음")),
                row(8, Map.of("아이디", "kim08", "이름", "김여덟", "부서", "지원팀")),
                row(9, Map.of("아이디", "kim09", "이름", "김아홉", "부서", "없는팀")),
                new BulkRow(10, Map.of("이름", "김열"), Map.of("아이디", "숫자 칸입니다."))));

        assertThat(rows.subList(0, 3)).allSatisfy(row -> assertThat(row.problems()).singleElement()
                .satisfies(problem -> assertThat(problem).isEqualTo(new BulkProblem("아이디", "이미 쓰는 아이디입니다. 다른 아이디를 적어 주세요."))));
        assertThat(rows.subList(3, 5)).allSatisfy(row -> assertThat(row.problems()).singleElement()
                .extracting(BulkProblem::message).asString().contains("두 번 이상"));
        assertThat(rows.get(5).problems()).extracting(BulkProblem::column).containsExactlyInAnyOrder("아이디", "이름", "이메일");
        assertThat(rows.get(6).problems()).singleElement().extracting(BulkProblem::message).asString().contains("둘 이상");
        assertThat(rows.get(7).problems()).singleElement().extracting(BulkProblem::message).asString().contains("찾을 수 없습니다");
        assertThat(rows.get(7).ognzId()).isEmpty();
        assertThat(rows.get(8).problems()).containsExactly(new BulkProblem("아이디", "숫자 칸입니다."));
    }

    @Test
    @DisplayName("부서를 적은 파일은 부서 조회 권한도 있어야 검사하고, 적지 않은 파일은 등록 권한만으로 검사한다")
    void departmentLookupNeedsReadPermission() {
        signIn("USER_CREATE");
        assertDenied(() -> checks.check(List.of(row(2, Map.of("아이디", "kim01", "이름", "김하나", "부서", "인사팀")))));
        verifyNoInteractions(deptManageRepository);
        assertThat(checks.check(List.of(row(2, Map.of("아이디", "kim01", "이름", "김하나"))))).hasSize(1);
        signIn("DEPT_READ");
        assertDenied(() -> checks.check(List.of(row(2, Map.of("아이디", "kim01", "이름", "김하나")))));
    }

    @Test
    @DisplayName("해시를 모두 계산한 뒤 잠그고, 임시 비밀번호로 저장하고, 등록한 사람을 원장에 한 번 남긴다")
    void registersAll() {
        given(deptManageRepository.existsById("HR")).willReturn(true);
        given(deptManageRepository.findByIdForUpdate("HR"))
                .willReturn(Optional.of(DeptManage.builder().ognzId("HR").ognzNm("인사팀").build()));

        assertThat(users.registerUsers(List.of(dto("kim01", "HR"), dto("lee01", null)))).isEqualTo(2);

        ArgumentCaptor<User> saved = ArgumentCaptor.forClass(User.class);
        var order = inOrder(passwordEncoder, authorizationAdministration, deptManageRepository, userRepository, sensitiveAudit);
        order.verify(passwordEncoder, times(2)).encode(PASSWORD);
        order.verify(authorizationAdministration).lockAndAuthorize("USER_CREATE");
        order.verify(deptManageRepository).findParentLinksForUpdate();
        order.verify(userRepository).saveAndFlush(any());
        order.verify(sensitiveAudit).recordMutation(eq("ADMIN_USER_BULK_CREATE"), anyString());
        verify(userRepository, times(2)).saveAndFlush(saved.capture());
        assertThat(saved.getAllValues()).allSatisfy(user -> {
            assertThat(user.isTemporaryPassword()).isTrue();
            assertThat(user.getPswd()).isEqualTo("encoded");
        });
        assertThat(saved.getAllValues()).extracting(User::getOgnzId).containsExactly("HR", null);
        verify(authorizationAdministration, times(2)).assignNewUser(anyString());
    }

    @Test
    @DisplayName("쓸 수 없는 아이디·없는 부서·추측하기 쉬운 비밀번호·겹친 아이디는 그 사람을 가리키며 거절한다")
    void rejectsWithPosition() {
        given(userRepository.findByUserIdIn(anyCollection())).willReturn(List.of(user("USR_1", "taken1")));
        assertRejectedAt("users[1].userId", dto("kim01", null), dto("taken1", null));
        assertRejectedAt("users[0].ognzId", dto("kim01", "GONE"));
        assertRejectedAt("users[1].userId", dto("kim01", null), dto("kim01", null));
        assertRejectedAt("users[0].pswd", dto("kim01", null).toBuilder().pswd("Password1!").build());
        assertRejectedAt("users[1]", dto("kim01", null), dto("lee01", null).toBuilder().homeAddr("화면이 보여 주지 않은 주소").build());
        verify(sensitiveAudit, never()).recordMutation(anyString(), anyString());
    }

    @Test
    @DisplayName("한 요청은 1명부터 20명까지이고, 권한이 없으면 해시도 계산하지 않는다")
    void capsAndAuthorizes() {
        assertThatThrownBy(() -> users.registerUsers(List.of())).isInstanceOf(BusinessException.class);
        List<UserDto> tooMany = java.util.stream.IntStream.rangeClosed(1, 21).mapToObj(i -> dto("user" + i, null)).toList();
        assertThatThrownBy(() -> users.registerUsers(tooMany)).isInstanceOf(BusinessException.class).hasMessageContaining("20명");
        signIn("USER_READ");
        assertDenied(() -> users.registerUsers(List.of(dto("kim01", null))));
        verifyNoInteractions(passwordEncoder, authorizationAdministration);
    }

    private void assertRejectedAt(String field, UserDto... request) {
        assertThatThrownBy(() -> users.registerUsers(List.of(request)))
                .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getField()).isEqualTo(field));
    }

    private static void assertDenied(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
    }

    private static UserDto dto(String userId, String ognzId) {
        return UserDto.builder().userId(userId).userNm("시험 사용자").pswd(PASSWORD).ognzId(ognzId).build();
    }

    private static BulkRow row(int rowNo, Map<String, String> values) {
        return new BulkRow(rowNo, values, Map.of());
    }

    private static User user(String esntlId, String userId) {
        return User.builder().esntlId(esntlId).userId(userId).userNm("기존").pswd("hash").build();
    }

    private static DeptManage dept(String id, String name, String parent) {
        return DeptManage.builder().ognzId(id).ognzNm(name).upOgnzId(parent).sortOrdr(1).build();
    }

    private static void signIn(String... permissions) {
        var principal = CustomUserDetails.builder().userId("manager").esntlId("USR_MANAGER").enabled(true).lockAt("N")
                .permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
