package nuri.business.service.department;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.service.department.dto.DeptManageDto;
import nuri.business.service.department.dto.DeptManageMapper;
import nuri.business.service.department.dto.DeptManageMapperImpl;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("DeptManageService 단위 테스트")
class DeptManageServiceTest {

    /** 쓰기 서비스는 현재 권한을 다시 본다(백엔드 헌법 제8조). 권한을 따로 쥐지 않은 시험은 관리자로 돈다. */
    @org.junit.jupiter.api.BeforeEach
    void authorizeServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
    }

    @org.junit.jupiter.api.AfterEach
    void clearServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Mock
    private DeptManageRepository deptManageRepository;

    @Mock
    private nuri.business.domain.user.repository.UserRepository userRepository;

    @Mock
    private nuri.business.domain.deptjob.DeptJobBoxRepository deptJobBoxRepository;

    @Mock
    private org.springframework.context.ApplicationEventPublisher eventPublisher;

    // 실제 MapStruct 생성 구현(DeptManageMapperImpl)을 spy 로 주입 — 수기 from() 과 동일 매핑 거동 보장
    @Spy
    private DeptManageMapper deptManageMapper = new DeptManageMapperImpl();

    @InjectMocks
    private DeptManageService deptManageService;

    @Test
    @DisplayName("부서 목록 조회 테스트")
    void getDeptManageListTest() {
        Page<DeptManage> page = new PageImpl<>(List.of(
                DeptManage.builder().ognzId("DEPT1").ognzNm("부서1").build()
        ));
        given(deptManageRepository.searchDeptManages(anyString(), any(Pageable.class))).willReturn(page);

        Page<DeptManageDto> result = deptManageService.getDeptManageList("부서", PageRequest.of(0, 10));

        assertEquals(1, result.getContent().size());
        assertEquals("DEPT1", result.getContent().get(0).getOgnzId());
    }

    @Test
    @DisplayName("부서 상세 조회 테스트 - 성공")
    void getDeptManageSuccessTest() {
        DeptManage entity = DeptManage.builder().ognzId("DEPT1").ognzNm("부서1").build();
        given(deptManageRepository.findById("DEPT1")).willReturn(Optional.of(versioned(entity)));

        DeptManageDto result = deptManageService.getDeptManage("DEPT1");

        assertNotNull(result);
        assertEquals("DEPT1", result.getOgnzId());
    }

    @Test
    @DisplayName("부서 상세 조회 테스트 - 실패")
    void getDeptManageFailTest() {
        given(deptManageRepository.findById("UNKNOWN")).willReturn(Optional.empty());

        assertThrows(BusinessException.class, () -> deptManageService.getDeptManage("UNKNOWN"));
    }

    @Test
    @DisplayName("부서 등록 테스트")
    void insertDeptManageTest() {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzId("NEW1")
                .ognzNm("신규부서")
                .build();

        deptManageService.insertDeptManage(dto);

        verify(deptManageRepository).save(any());
    }

    /**
     * [2026-09-17] V2_26 은 컬럼 주석에 "NULL 이면 최상위(루트)" 라고 못박았지만 쓰기 경로는
     * 빈 문자열을 그대로 저장할 수 있었다. 빈 문자열은 NULL 이 아니므로 V2_102 의
     * {@code fk_tb_ognz_info_up_ognz_id} 가 그것을 거부한다.
     */
    @Test
    @DisplayName("부서 등록 - 최상위(빈 문자열 상위)는 NULL 로 저장한다")
    void insertDeptManage_storesBlankParentAsNull() {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzNm("최상위부서")
                .upOgnzId("")
                .build();

        deptManageService.insertDeptManage(dto);

        org.mockito.ArgumentCaptor<DeptManage> saved =
                org.mockito.ArgumentCaptor.forClass(DeptManage.class);
        verify(deptManageRepository).save(saved.capture());
        org.assertj.core.api.Assertions.assertThat(saved.getValue().getUpOgnzId()).isNull();
    }

    @Test
    @DisplayName("순서를 정하지 않은 새 부서는 같은 상위 아래 형제의 맨 뒤에 둔다 (DIP C5)")
    void insertDeptManage_placesNewDeptLastAmongSiblings() {
        // 종전에는 0 으로 저장돼 정렬 순서로 읽는 목록에서 형제의 맨 앞으로 끼어들었다.
        // ID 채번도 existsById 를 부르므로 상위(PARENT)만 있다고 답한다.
        givenHierarchy(List.of(DeptManage.builder().ognzId("PARENT").build()));
        given(deptManageRepository.findMaxSortOrdrUnder("PARENT")).willReturn(4);
        given(deptManageRepository.findMaxSortOrdrOfRoots()).willReturn(2);
        org.mockito.ArgumentCaptor<DeptManage> saved = org.mockito.ArgumentCaptor.forClass(DeptManage.class);

        deptManageService.insertDeptManage(DeptManageDto.builder().ognzNm("하위").upOgnzId("PARENT").build());
        deptManageService.insertDeptManage(DeptManageDto.builder().ognzNm("최상위").sortOrdr(0).build());
        deptManageService.insertDeptManage(DeptManageDto.builder().ognzNm("지정").upOgnzId("PARENT").sortOrdr(2).build());

        verify(deptManageRepository, org.mockito.Mockito.times(3)).findParentLinksForUpdate();
        verify(deptManageRepository, org.mockito.Mockito.times(3)).save(saved.capture());
        org.assertj.core.api.Assertions.assertThat(saved.getAllValues())
                .extracting(DeptManage::getSortOrdr)
                .containsExactly(5, 3, 2);
    }

    @Test
    @DisplayName("부서 수정 테스트")
    void updateDeptManageTest() {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzId("DEPT1")
                .ognzNm("수정부서")
                .build();
        
        DeptManage entity = mock(DeptManage.class);

        org.mockito.Mockito.lenient().when(entity.getVersion()).thenReturn(0);
        given(deptManageRepository.findByIdForUpdate("DEPT1")).willReturn(Optional.of(versioned(entity)));

        updateVersioned(dto);

        verify(entity).update(eq("수정부서"), any());
        verify(deptManageRepository, never()).findById(anyString());
    }

    @Test
    @DisplayName("[2026-11-25 V2_155] 부서 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부하고 이름을 바꾸지 않는다")
    void updateDeptManage_RejectsMissingOrStaleVersion() {
        DeptManage entity = DeptManage.builder().ognzId("DEPT1").ognzNm("기존 부서").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 5);
        given(deptManageRepository.findByIdForUpdate("DEPT1")).willReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> deptManageService.updateDeptManage(
                        DeptManageDto.builder().ognzId("DEPT1").ognzNm("새 부서").build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> deptManageService.updateDeptManage(
                        DeptManageDto.builder().ognzId("DEPT1").ognzNm("새 부서").version(4).build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        org.assertj.core.api.Assertions.assertThat(entity.getOgnzNm()).isEqualTo("기존 부서");
    }

    @Test
    @DisplayName("부서 삭제 테스트")
    void deleteDeptManageTest() {
        given(deptManageRepository.findByIdForUpdate("DEPT1")).willReturn(Optional.of(versioned(mock(DeptManage.class))));
        deptManageService.deleteDeptManage("DEPT1", 0);
        // 부서 행을 먼저 잠근 뒤 담당 업무함을 센다 — 업무함 배정(DeptJobBoxService)이 같은 행을 잠그므로 동시 배정과 직렬화된다.
        //   부서를 가리키는 행을 가진 기능에는 지우기 전에 알린다. 뒤에 알리면 외래 키가 삭제를 막는다.
        var order = org.mockito.Mockito.inOrder(deptManageRepository, deptJobBoxRepository, eventPublisher);
        order.verify(deptManageRepository).findByIdForUpdate("DEPT1");
        order.verify(deptJobBoxRepository).countByDeptId("DEPT1");
        order.verify(eventPublisher).publishEvent(new nuri.business.service.department.event.DepartmentDeletionEvent("DEPT1"));
        verify(deptJobBoxRepository, never()).findByDeptId("DEPT1");
        order.verify(deptManageRepository).deleteById("DEPT1");
    }

    @Test
    @DisplayName("부서 삭제 — 버전 누락은 400, 조직도에서 읽은 뒤 바뀐 부서는 409 로 거부하고 참조를 세거나 지우지 않는다")
    void deleteDeptManage_RejectsMissingOrStaleVersion() {
        DeptManage entity = DeptManage.builder().ognzId("DEPT1").ognzNm("기존 부서").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 5);
        given(deptManageRepository.findByIdForUpdate("DEPT1")).willReturn(Optional.of(entity));

        BusinessException missing = assertThrows(BusinessException.class, () -> deptManageService.deleteDeptManage("DEPT1", null));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, missing.getErrorCode());
        BusinessException stale = assertThrows(BusinessException.class, () -> deptManageService.deleteDeptManage("DEPT1", 4));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION, stale.getErrorCode());

        verify(deptManageRepository, never()).deleteById(anyString());
        verifyNoInteractions(userRepository, deptJobBoxRepository);
    }

    @Test
    @DisplayName("[2026-11-24] 없는 부서 삭제는 성공으로 끝나지 않고 404 — 참조를 세거나 지우지 않는다")
    void deleteMissingDeptIsNotFound() {
        given(deptManageRepository.findByIdForUpdate("GHOST")).willReturn(Optional.empty());

        BusinessException missing = assertThrows(BusinessException.class, () -> deptManageService.deleteDeptManage("GHOST", 0));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, missing.getErrorCode());
        org.assertj.core.api.Assertions.assertThat(missing.getMessage()).doesNotContain("GHOST");
        verify(deptManageRepository, never()).deleteById(anyString());
        verifyNoInteractions(deptJobBoxRepository);
    }

    @Test
    void emptyHierarchyDoesNotWrite() {
        deptManageService.updateDeptHierarchy(null);
        deptManageService.updateDeptHierarchy(List.of());
        verifyNoInteractions(deptManageRepository);
    }

    @Test
    @DisplayName("조직도 일괄 저장 — 상한(500건) 초과 및 null 항목은 저장소 잠금 전에 400 으로 거부한다")
    void updateDeptHierarchyRejectsOversizedBatchAndNullItems() {
        List<DeptManageDto> tooMany = java.util.stream.IntStream.rangeClosed(1, 501)
                .mapToObj(i -> DeptManageDto.builder().ognzId("DEPT_" + i).build())
                .toList();
        BusinessException oversized = assertThrows(BusinessException.class,
                () -> deptManageService.updateDeptHierarchy(tooMany));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, oversized.getErrorCode());

        List<DeptManageDto> withNull = java.util.Collections.singletonList(null);
        BusinessException nullItem = assertThrows(BusinessException.class,
                () -> deptManageService.updateDeptHierarchy(withNull));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, nullItem.getErrorCode());

        verifyNoInteractions(deptManageRepository);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"members", "children", "jobBoxes"})
    void refusesDeletionWhileMembersOrChildrenRemain(String remaining) {
        given(deptManageRepository.findByIdForUpdate("D")).willReturn(Optional.of(versioned(mock(DeptManage.class))));
        switch (remaining) {
            case "members" -> given(userRepository.countByOgnzId("D")).willReturn(1L);
            case "children" -> given(deptManageRepository.countByUpOgnzId("D")).willReturn(1L);
            default -> given(deptJobBoxRepository.countByDeptId("D")).willReturn(2L);
        }
        BusinessException failure = assertThrows(BusinessException.class, () -> deptManageService.deleteDeptManage("D", 0));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE, failure.getErrorCode());
        if ("jobBoxes".equals(remaining)) {
            org.assertj.core.api.Assertions.assertThat(failure.getMessage()).contains("업무함이 2개");
        }
        verify(deptManageRepository, never()).deleteById(any());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullAndEmptySource
    void rootHierarchyPreservesNameAndDefaultsOrder(String parent) {
        var entity = DeptManage.builder().ognzId("D").ognzNm("keep").build();
        givenHierarchy(List.of(entity));
        given(deptManageRepository.findAllById(any())).willReturn(List.of(versioned(entity)));
        deptManageService.updateDeptHierarchy(List.of(DeptManageDto.builder().ognzId("D").upOgnzId(parent).ognzNm("forged").version(0).build()));
        assertEquals("keep", entity.getOgnzNm());
        assertEquals(0, entity.getSortOrdr());
        verify(deptManageRepository, times(1)).findAllById(any());
        verify(deptManageRepository, never()).findById(anyString());
    }

    @Test
    void missingAndSelfParentAreRejectedBeforeMutation() {
        var entity = DeptManage.builder().ognzId("D").build();
        givenHierarchy(List.of(entity));
        for (String parent : List.of("D", "missing")) {
            assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(
                    List.of(DeptManageDto.builder().ognzId("D").upOgnzId(parent).build())));
            assertNull(entity.getUpOgnzId());
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {true, false})
    void rejectsCycleThroughSelfOrExistingAncestor(boolean throughSelf) {
        var entity = DeptManage.builder().ognzId("D").build();
        givenHierarchy(List.of(entity, DeptManage.builder().ognzId("A").upOgnzId(throughSelf ? "D" : "A").build()));
        assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(
                List.of(DeptManageDto.builder().ognzId("D").upOgnzId("A").build())));
        assertNull(entity.getUpOgnzId());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(ints = {50, 51})
    void hierarchyDepthBoundary(int depth) {
        var entity = DeptManage.builder().ognzId("D").build();
        var hierarchy = new java.util.ArrayList<DeptManage>();
        hierarchy.add(entity);
        for (int i = 0; i < depth; i++) {
            hierarchy.add(DeptManage.builder().ognzId("A" + i)
                    .upOgnzId(i + 1 < depth ? "A" + (i + 1) : null).build());
        }
        givenHierarchy(hierarchy);
        var items = List.of(DeptManageDto.builder().ognzId("D").upOgnzId("A0").sortOrdr(3).version(0).build());
        if (depth == 50) {
            given(deptManageRepository.findAllById(any())).willReturn(List.of(versioned(entity)));
            deptManageService.updateDeptHierarchy(items);
            assertEquals("A0", entity.getUpOgnzId());
            assertEquals(3, entity.getSortOrdr());
        } else {
            assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(items));
            assertNull(entity.getUpOgnzId());
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {true, false})
    void validFinalHierarchyIsIndependentOfBatchOrder(boolean reverse) {
        var parent = DeptManage.builder().ognzId("P").ognzNm("parent").build();
        var child = DeptManage.builder().ognzId("C").upOgnzId("P").ognzNm("child").build();
        givenHierarchy(List.of(parent, child));
        given(deptManageRepository.findAllById(any())).willReturn(List.of(versioned(parent), versioned(child)));
        var parentMove = DeptManageDto.builder().ognzId("P").upOgnzId("C").sortOrdr(2).version(0).build();
        var childMove = DeptManageDto.builder().ognzId("C").upOgnzId(null).sortOrdr(1).version(0).build();

        deptManageService.updateDeptHierarchy(reverse ? List.of(childMove, parentMove) : List.of(parentMove, childMove));

        assertEquals("C", parent.getUpOgnzId());
        assertNull(child.getUpOgnzId());
        assertEquals("parent", parent.getOgnzNm());
        assertEquals("child", child.getOgnzNm());
        verify(deptManageRepository, times(1)).findAllById(any());
        verify(deptManageRepository, never()).findById(anyString());
    }

    @Test
    void hierarchySaveRejectsStaleOrMissingVersionBeforeChangingAnyEntity() {
        var moved = DeptManage.builder().ognzId("A").build();
        var renamedMeanwhile = DeptManage.builder().ognzId("B").build();
        givenHierarchy(List.of(moved, renamedMeanwhile, DeptManage.builder().ognzId("P").build()));
        org.springframework.test.util.ReflectionTestUtils.setField(renamedMeanwhile, "version", 1);
        given(deptManageRepository.findAllById(any())).willReturn(List.of(versioned(moved), renamedMeanwhile));
        var stale = List.of(DeptManageDto.builder().ognzId("A").upOgnzId("P").sortOrdr(1).version(0).build(),
                DeptManageDto.builder().ognzId("B").upOgnzId("P").sortOrdr(2).version(0).build());

        BusinessException conflict = assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(stale));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION, conflict.getErrorCode());
        BusinessException missing = assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(
                List.of(DeptManageDto.builder().ognzId("A").upOgnzId("P").sortOrdr(1).build())));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, missing.getErrorCode());
        // 앞 항목의 버전이 맞아도 뒤 항목이 낡았으면 아무것도 바꾸지 않는다.
        assertNull(moved.getUpOgnzId());
        assertNull(renamedMeanwhile.getUpOgnzId());
    }

    @Test
    void rejectsFinalCycleBeforeChangingAnyEntity() {
        var first = DeptManage.builder().ognzId("A").build();
        var second = DeptManage.builder().ognzId("B").build();
        givenHierarchy(List.of(first, second));

        assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(List.of(
                DeptManageDto.builder().ognzId("A").upOgnzId("B").build(),
                DeptManageDto.builder().ognzId("B").upOgnzId("A").build())));

        assertNull(first.getUpOgnzId());
        assertNull(second.getUpOgnzId());
        verify(deptManageRepository, never()).findById(anyString());
    }

    @Test
    void missingOrDuplicateDepartmentDoesNotChangeTheHierarchy() {
        givenHierarchy(List.of(DeptManage.builder().ognzId("D").build()));
        var existing = DeptManageDto.builder().ognzId("D").build();
        assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(
                List.of(DeptManageDto.builder().ognzId("missing").build())));
        assertThrows(BusinessException.class, () -> deptManageService.updateDeptHierarchy(List.of(existing, existing)));
        verify(deptManageRepository, never()).findById(anyString());
    }

    private void givenHierarchy(List<DeptManage> departments) {
        List<DeptManageRepository.ParentLink> links = departments.stream()
                .map(department -> (DeptManageRepository.ParentLink) new DeptManageRepository.ParentLink() {
                    public String getOgnzId() { return department.getOgnzId(); }
                    public String getUpOgnzId() { return department.getUpOgnzId(); }
                }).toList();
        given(deptManageRepository.findParentLinksForUpdate()).willReturn(links);
    }

    /** [V2_155] 버전을 싣지 않은 수정 요청에 저장된 행과 같은 버전(0)을 싣는다 — 버전 대조는 전용 시험이 본다. */
    private void updateVersioned(nuri.business.service.department.dto.DeptManageDto dto) {
        if (dto.getVersion() == null) dto.setVersion(0);
        deptManageService.updateDeptManage(dto);
    }

    /** [V2_155] 저장된 행처럼 버전(0)을 가진 엔티티. mock 은 선언 직후에 getVersion() 을 따로 스텁한다(다른 스텁 안에서 스텁하지 않는다). */
    private static <T> T versioned(T entity) {
        if (!org.mockito.Mockito.mockingDetails(entity).isMock() || org.mockito.Mockito.mockingDetails(entity).isSpy()) {
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        }
        return entity;
    }
}
