package nuri.business.service.department;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import java.util.List;
import java.util.Map;
import nuri.business.core.bulk.BulkProblem;
import nuri.business.core.bulk.BulkRow;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.department.dto.DeptBulkCheckRow;
import nuri.business.service.department.dto.DeptBulkRegisterRequest.Item;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

@ExtendWith(MockitoExtension.class)
@DisplayName("부서 일괄 등록")
class DeptBulkServiceTest {

    @Mock private DeptManageRepository departments;
    @Mock private AuthorizationAdministrationService authorizationAdministration;
    private DeptBulkService service;

    @BeforeEach
    void setUp() {
        service = new DeptBulkService(departments, authorizationAdministration);
        signIn("DEPT_CREATE", "DEPT_READ");
        lenient().when(departments.findAll()).thenReturn(List.of(
                dept("HQ", "경영본부", null, 3), dept("HR", "인사팀", "HQ", 7),
                dept("T1", "지원팀", null, 1), dept("T2", "지원팀", null, 2)));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("검사는 저장하지 않고 새 부서·이미 있는 부서·고칠 칸을 가른다")
    void checksRows() {
        List<DeptBulkCheckRow> rows = service.check(List.of(
                row(2, "경영본부>총무팀"), row(3, "경영본부 > 인사팀"), row(4, "없는본부 > 팀"),
                row(5, "신설본부 > 기획팀"), row(6, "신설본부"), row(7, "지원팀 > 1파트"), row(8, "경영본부 > "),
                new BulkRow(9, Map.of(), Map.of("부서 경로", "숫자 칸입니다."))));

        assertThat(rows.get(0)).isEqualTo(new DeptBulkCheckRow(2, "경영본부 > 총무팀", "", "", "HQ", List.of()));
        assertThat(rows.get(1).ognzId()).isEqualTo("HR");
        assertThat(rows.get(1).problems()).isEmpty();
        assertThat(rows.get(2).problems()).singleElement().extracting(BulkProblem::message).asString().contains("상위 부서가 없습니다").doesNotContain("없는본부");
        assertThat(rows.get(3).problems()).as("상위가 같은 파일의 뒤 행이어도 된다").isEmpty();
        assertThat(rows.get(4).problems()).isEmpty();
        assertThat(rows.get(5).problems()).singleElement().extracting(BulkProblem::message).asString().contains("둘 이상");
        assertThat(rows.get(6).problems()).singleElement().extracting(BulkProblem::message).asString().contains("빈 단계");
        assertThat(rows.get(7).problems()).as("읽지 못한 칸은 그 이유만 보인다")
                .containsExactly(new BulkProblem("부서 경로", "숫자 칸입니다."));
        verify(departments, never()).save(any());
        verifyNoInteractions(authorizationAdministration);
    }

    @Test
    @DisplayName("상위 부서를 먼저 만들고 형제의 맨 뒤에 파일 순서대로 두며 이미 있는 부서는 건드리지 않는다")
    void registersParentsFirst() {
        int created = service.register(List.of(item("경영본부 > 총무팀 > 1파트", "파트"), new Item("경영본부 > 총무팀", null, "", "HQ"),
                new Item("경영본부 > 인사팀", "바꾸려는 설명", "HR", "HQ"), new Item("경영본부 > 감사팀", null, "", "HQ")));

        assertThat(created).isEqualTo(3);
        ArgumentCaptor<DeptManage> saved = ArgumentCaptor.forClass(DeptManage.class);
        var order = inOrder(authorizationAdministration, departments);
        order.verify(authorizationAdministration).lockAndAuthorize("DEPT_CREATE");
        order.verify(departments).findParentLinksForUpdate();
        order.verify(departments).findAll();
        verify(departments, org.mockito.Mockito.times(3)).save(saved.capture());
        assertThat(saved.getAllValues()).extracting(DeptManage::getOgnzNm).containsExactly("총무팀", "감사팀", "1파트");
        assertThat(saved.getAllValues()).extracting(DeptManage::getSortOrdr).containsExactly(8, 9, 1);
        assertThat(saved.getAllValues().get(0).getUpOgnzId()).isEqualTo("HQ");
        assertThat(saved.getAllValues().get(2).getUpOgnzId()).isEqualTo(saved.getAllValues().get(0).getOgnzId());
    }

    @Test
    @DisplayName("하나라도 어긋나면 그 행을 가리키며 아무것도 저장하지 않는다")
    void rejectsWholeRequest() {
        assertThatThrownBy(() -> service.register(List.of(item("신설본부", null), item("없는본부 > 팀", null))))
                .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getField()).isEqualTo("depts[1].path"));
        assertThatThrownBy(() -> service.register(List.of(item("신설본부", null), item("신설본부", null))))
                .isInstanceOf(BusinessException.class).hasMessageContaining("두 번");
        assertThatThrownBy(() -> service.register(List.of(new Item("경영본부", null, "HQ", ""))))
                .isInstanceOf(BusinessException.class).hasMessageContaining("새로 만들 부서가 없습니다");
        assertThatThrownBy(() -> service.register(List.of(item("신설본부", "가".repeat(4001)))))
                .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getField()).isEqualTo("depts[0].ognzExpln"));
        assertThatThrownBy(() -> service.register(List.of(item("가".repeat(201), null))))
                .isInstanceOf(BusinessException.class).hasMessageContaining("200자");
        assertThatThrownBy(() -> service.register(List.of(item(String.join(">", java.util.Collections.nCopies(52, "팀")), null))))
                .isInstanceOf(BusinessException.class).hasMessageContaining("51단계");
        assertThatThrownBy(() -> service.register(List.of(item(String.join(">", java.util.Collections.nCopies(20, "가".repeat(200))), null))))
                .as("검사와 등록 요청이 같은 길이를 본다").isInstanceOf(BusinessException.class).hasMessageContaining("너무 깁니다");
        verify(departments, never()).save(any());
    }

    @Test
    @DisplayName("검사한 뒤 부서가 옮겨지거나 지워지거나 생겼으면 다시 만들지 않고 거절하며 사유에 경로를 싣지 않는다")
    void rejectsWhenOrganizationChangedAfterCheck() {
        for (Item stale : List.of(
                new Item("옛본부", null, "GONE", ""), new Item("옛본부 > 총무팀", null, "", "GONE"),
                new Item("경영본부 > 인사팀", null, "", "HQ"), new Item("경영본부 > 총무팀", null, "", "OTHER"))) {
            assertThatThrownBy(() -> service.register(List.of(item("신설본부", null), stale)))
                    .isInstanceOfSatisfying(BusinessException.class, error -> {
                        assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION);
                        assertThat(error.getField()).isEqualTo("depts[1].path");
                        assertThat(error.getMessage()).doesNotContain("본부");
                    });
        }
        verify(departments, never()).save(any());
    }

    @Test
    @DisplayName("상위 경로가 둘을 가리키면 한쪽에만 있는 아래 부서도 이미 있다고 하지 않는다")
    void ambiguousParentIsAProblem() {
        given(departments.findAll()).willReturn(List.of(dept("T1", "지원본부", null, 1), dept("T2", "지원본부", null, 2),
                dept("C", "인사팀", "T1", 1), dept("D1", "같은팀", "C", 1), dept("D2", "같은팀", "C", 2)));
        List<DeptBulkCheckRow> rows = service.check(List.of(row(2, "지원본부 > 인사팀"), row(3, "지원본부")));
        assertThat(rows.get(0).ognzId()).isEmpty();
        assertThat(rows).allSatisfy(row -> assertThat(row.problems()).singleElement()
                .extracting(BulkProblem::message).asString().contains("둘 이상"));
    }

    @Test
    @DisplayName("부서 조회 권한이 없으면 등록 권한만으로 있는 부서를 알아낼 수 없다")
    void requiresReadPermission() {
        signIn("DEPT_CREATE");
        assertDenied(() -> service.check(List.of(row(2, "경영본부"))));
        assertDenied(() -> service.register(List.of(item("신설본부", null))));
        signIn("DEPT_READ");
        assertDenied(() -> service.check(List.of(row(2, "경영본부"))));
        assertDenied(() -> service.register(List.of(item("신설본부", null))));
        verifyNoInteractions(departments, authorizationAdministration);
    }

    @Test
    @DisplayName("경로 목록은 ID·이름·전체 경로로 찾고, 이름에 구분자가 있거나 상위가 도는 자료에서도 끝난다")
    void indexFindsDepartments() {
        DeptPathIndex index = DeptPathIndex.of(List.of(dept("HQ", "경영본부", null, 1), dept("HR", "인사팀", "HQ", 1),
                dept("T1", "지원팀", "HQ", 2), dept("T2", "지원팀", null, 2), dept("X", "A>B", null, 3),
                dept("L1", "순환1", "L2", 4), dept("L2", "순환2", "L1", 5)));

        assertThat(index.find("인사팀")).containsExactly("HR");
        assertThat(index.find("경영본부>인사팀")).containsExactly("HR");
        assertThat(index.find("HR")).containsExactly("HR");
        assertThat(index.find("지원팀")).containsExactlyInAnyOrder("T1", "T2");
        assertThat(index.find("경영본부 > 지원팀")).containsExactly("T1");
        assertThat(index.find("인사")).isEmpty();
        assertThat(index.find("A>B")).isEmpty();
        assertThat(index.find("X")).containsExactly("X");
        assertThat(index.pathOf("HR")).isEqualTo("경영본부 > 인사팀");
        assertThat(index.pathOf("L1")).isEqualTo("순환2 > 순환1");
    }

    private static void assertDenied(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
    }

    private static Item item(String path, String description) {
        return new Item(path, description, "", "");
    }

    private static BulkRow row(int rowNo, String path) {
        return new BulkRow(rowNo, Map.of("부서 경로", path), Map.of());
    }

    private static DeptManage dept(String id, String name, String parent, int order) {
        return DeptManage.builder().ognzId(id).ognzNm(name).upOgnzId(parent).sortOrdr(order).build();
    }

    private static void signIn(String... permissions) {
        var principal = CustomUserDetails.builder().userId("manager").esntlId("USR_MANAGER").enabled(true).lockAt("N")
                .permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
