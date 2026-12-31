package nuri.business.service.deptjob;

import nuri.business.domain.deptjob.DeptJobBox;
import nuri.business.domain.deptjob.DeptJobBoxRepository;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.deptjob.dto.DeptJobBoxDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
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
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.Collections;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("DeptJobBoxService 단위 테스트")
class DeptJobBoxServiceTest {

    @Mock
    private DeptJobBoxRepository deptJobBoxRepository;

    @Mock
    private nuri.business.domain.deptjob.DeptJobRepository deptJobRepository;

    @Mock
    private nuri.business.domain.user.repository.DeptManageRepository deptManageRepository;

    @InjectMocks
    private DeptJobBoxService deptJobBoxService;

    private DeptJobBox deptJobBox;

    @BeforeEach
    void setUp() {
        deptJobBox = DeptJobBox.builder()
                .deptTaskBoxSn(1L)
                .deptTaskBoxNm("Test Box")
                .deptId("DEPT1")
                .sortOrdr(1L)
                .build();
        // 저장된 행은 버전 0 에서 시작한다(V2_168 DEFAULT 0). 수정 요청은 읽은 버전을 함께 보낸다.
        org.springframework.test.util.ReflectionTestUtils.setField(deptJobBox, "version", 0);
        // 쓰기 경로는 SecurityUtil.assertPermission(DEPT_BOX_*) 2차 가드를 통과해야 하므로 그 권한을 기본 배정받는
        // ROLE_ADMIN 컨텍스트를 심는다.
        setAuthorities("ROLE_ADMIN");
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private void setAuthorities(String authority) {
        SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("tester", "ESNTL_tester", authority));
    }

    private void setPermissions(String esntlId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder()
                .userId("tester").esntlId(esntlId).userNm("테스터").password("test")
                .groups(List.of("ROLE_USER")).permissions(List.of(permissions))
                .enabled(true).lockAt("N").authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @Test
    @DisplayName("부서함 목록 조회 - 키워드")
    void getDeptJobBoxList() {
        Page<DeptJobBox> page = new PageImpl<>(Collections.singletonList(deptJobBox), PageRequest.of(0, 10), 1);
        when(deptJobBoxRepository.findByKeyword(anyString(), any(PageRequest.class))).thenReturn(page);

        Page<DeptJobBoxDto> result = deptJobBoxService.getDeptJobBoxList("keyword", PageRequest.of(0, 10));

        assertEquals(1, result.getTotalElements());
        assertEquals(1L, result.getContent().get(0).getDeptTaskBoxSn());
    }

    @Test
    @DisplayName("부서함 검색어의 % 와 _ 는 세 조회 모두 글자로 찾는 값으로 넘긴다")
    void keywordIsPassedAsLiteralText() {
        PageRequest page = PageRequest.of(0, 10);
        Page<DeptJobBox> empty = new PageImpl<>(List.of(), page, 0);
        when(deptJobBoxRepository.findByKeyword("10!%", page)).thenReturn(empty);
        when(deptJobBoxRepository.findByDeptIdAndKeyword("DEPT1", "10!%", page)).thenReturn(empty);
        deptJobBoxService.getDeptJobBoxList("10%", page);
        deptJobBoxService.getDeptJobBoxListByDept("DEPT1", "10%", true, page);

        setPermissions("ESNTL_USER", PermissionCodes.DEPT_BOX_READ);
        when(deptJobBoxRepository.findAccessibleByUserAndKeyword("ESNTL_USER", "a!_b", page)).thenReturn(empty);
        when(deptJobBoxRepository.findSameDeptByUserAndDeptIdAndKeyword("ESNTL_USER", "DEPT1", "a!_b", page)).thenReturn(empty);
        deptJobBoxService.getDeptJobBoxList("a_b", page);
        deptJobBoxService.getDeptJobBoxListByDept("DEPT1", "a_b", true, page);

        verify(deptJobBoxRepository).findByKeyword("10!%", page);
        verify(deptJobBoxRepository).findByDeptIdAndKeyword("DEPT1", "10!%", page);
        verify(deptJobBoxRepository).findAccessibleByUserAndKeyword("ESNTL_USER", "a!_b", page);
        verify(deptJobBoxRepository).findSameDeptByUserAndDeptIdAndKeyword("ESNTL_USER", "DEPT1", "a!_b", page);
    }

    @Test
    @DisplayName("부서함 목록 조회 - 부서ID")
    void getDeptJobBoxListByDept() {
        Page<DeptJobBox> page = new PageImpl<>(Collections.singletonList(deptJobBox), PageRequest.of(0, 10), 1);
        when(deptJobBoxRepository.findByDeptId(anyString(), any(PageRequest.class))).thenReturn(page);

        Page<DeptJobBoxDto> result = deptJobBoxService.getDeptJobBoxListByDept("DEPT1", PageRequest.of(0, 10));

        assertEquals(1, result.getTotalElements());
        assertEquals(1L, result.getContent().get(0).getDeptTaskBoxSn());
    }

    @Test
    @DisplayName("부서함 상세 조회")
    void getDeptJobBox() {
        when(deptJobBoxRepository.findById(1L)).thenReturn(Optional.of(deptJobBox));

        DeptJobBoxDto result = deptJobBoxService.getDeptJobBox(1L);

        assertNotNull(result);
        assertEquals(1L, result.getDeptTaskBoxSn());
    }

    @Test
    @DisplayName("부서함 상세 조회 - 없음")
    void getDeptJobBox_NotFound() {
        when(deptJobBoxRepository.findById(99L)).thenReturn(Optional.empty());

        BusinessException error = assertThrows(BusinessException.class,
                () -> deptJobBoxService.getDeptJobBox(99L));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, error.getErrorCode());
    }

    @Test
    @DisplayName("부서함 생성")
    void createDeptJobBox() {
        DeptJobBoxDto dto = new DeptJobBoxDto();
        dto.setDeptTaskBoxNm("New Box");
        dto.setDeptId("DEPT2");
        dto.setSortOrdr(2L);

        when(deptManageRepository.findByIdForUpdate("DEPT2")).thenReturn(Optional.of(nuri.business.domain.user.entity.DeptManage.builder().ognzId("DEPT2").build()));
        when(deptJobBoxRepository.save(any(DeptJobBox.class))).thenReturn(deptJobBox);

        Long sn = deptJobBoxService.createDeptJobBox("user1", dto);

        assertEquals(1L, sn);
    }

    @Test
    @DisplayName("부서함 생성·수정 - 없는 담당 부서는 404 로 거부하고 저장하지 않는다. 부서 미지정과 기존 값 왕복은 묻지 않는다")
    void departmentMustExistWhenAssignedOrChanged() {
        DeptJobBoxDto ghost = new DeptJobBoxDto();
        ghost.setDeptTaskBoxNm("Ghost");
        ghost.setDeptId("GHOST");
        BusinessException created = assertThrows(BusinessException.class,
                () -> deptJobBoxService.createDeptJobBox("user1", ghost));
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, created.getErrorCode());
        verify(deptJobBoxRepository, never()).save(any(DeptJobBox.class));

        when(deptJobBoxRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(deptJobBox));
        ghost.setVersion(0);
        BusinessException updated = assertThrows(BusinessException.class,
                () -> deptJobBoxService.updateDeptJobBox(1L, "user1", ghost));
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, updated.getErrorCode());
        assertEquals("DEPT1", deptJobBox.getDeptId());
        assertEquals("Test Box", deptJobBox.getDeptTaskBoxNm());

        DeptJobBoxDto unassigned = new DeptJobBoxDto();
        unassigned.setDeptTaskBoxNm("Shared");
        when(deptJobBoxRepository.save(any(DeptJobBox.class))).thenReturn(deptJobBox);
        deptJobBoxService.createDeptJobBox("user1", unassigned);
        verify(deptManageRepository, never()).findByIdForUpdate("");
        verify(deptManageRepository, times(2)).findByIdForUpdate("GHOST");
    }

    @Test
    @DisplayName("부서함 수정")
    void updateDeptJobBox() {
        when(deptJobBoxRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(deptJobBox));

        DeptJobBoxDto dto = new DeptJobBoxDto();
        dto.setDeptTaskBoxNm("Updated Box");
        dto.setDeptId("DEPT1");
        dto.setSortOrdr(2L);
        dto.setVersion(0);

        deptJobBoxService.updateDeptJobBox(1L, "user1", dto);

        assertEquals("Updated Box", deptJobBox.getDeptTaskBoxNm());
    }

    @Test
    @DisplayName("부서함 수정 - 읽은 뒤 다른 사람이 저장했으면 409, 버전 없이 보내면 400 이고 어느 쪽도 덮어쓰지 않는다")
    void updateDeptJobBoxRejectsStaleOrMissingVersion() {
        when(deptJobBoxRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(deptJobBox));
        org.springframework.test.util.ReflectionTestUtils.setField(deptJobBox, "version", 1);

        DeptJobBoxDto stale = new DeptJobBoxDto();
        stale.setDeptTaskBoxNm("Late Box");
        stale.setDeptId("DEPT1");
        stale.setVersion(0);
        BusinessException conflict = assertThrows(BusinessException.class,
                () -> deptJobBoxService.updateDeptJobBox(1L, "user1", stale));
        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, conflict.getErrorCode());

        stale.setVersion(null);
        BusinessException missing = assertThrows(BusinessException.class,
                () -> deptJobBoxService.updateDeptJobBox(1L, "user1", stale));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, missing.getErrorCode());

        assertEquals("Test Box", deptJobBox.getDeptTaskBoxNm());
    }

    @Test
    @DisplayName("부서함 수정 - 존재하지 않음")
    void updateDeptJobBox_NotFound() {
        when(deptJobBoxRepository.findByIdForUpdate(99L)).thenReturn(Optional.empty());

        DeptJobBoxDto dto = new DeptJobBoxDto();

        // [W1-F3] 미존재는 400 이 아니라 404 다.
        BusinessException notFound = assertThrows(BusinessException.class,
                () -> deptJobBoxService.updateDeptJobBox(99L, "user1", dto));
        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, notFound.getErrorCode());
    }

    /** 삭제도 수정처럼 업무함 행을 잠그고 읽는다 — 없으면 Optional.empty() 다. */
    private void lockedBox(long boxSn, DeptJobBox box) {
        when(deptJobBoxRepository.findByIdForUpdate(boxSn)).thenReturn(Optional.ofNullable(box));
    }

    @Test
    @DisplayName("부서함 삭제 - 산하 업무 없음")
    void deleteDeptJobBox() {
        org.springframework.test.util.ReflectionTestUtils.setField(deptJobBox, "version", 0);
        lockedBox(1L, deptJobBox);
        when(deptJobRepository.existsByDeptTaskBoxSn(1L)).thenReturn(false);

        deptJobBoxService.deleteDeptJobBox(1L, 0);

        verify(deptJobBoxRepository, times(1)).delete(deptJobBox);
    }

    @Test
    @DisplayName("부서함 삭제 - 버전 누락은 400, 읽은 버전 불일치는 409 로 차단한다")
    void deleteDeptJobBox_rejectsMissingOrStaleVersion() {
        org.springframework.test.util.ReflectionTestUtils.setField(deptJobBox, "version", 3);
        lockedBox(1L, deptJobBox);

        BusinessException missing = assertThrows(BusinessException.class,
                () -> deptJobBoxService.deleteDeptJobBox(1L, null));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, missing.getErrorCode());

        BusinessException stale = assertThrows(BusinessException.class,
                () -> deptJobBoxService.deleteDeptJobBox(1L, 2));
        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, stale.getErrorCode());
        verify(deptJobBoxRepository, never()).delete(any(DeptJobBox.class));
    }

    @Test
    @DisplayName("[2026-11-24] 부서함 삭제 - 없는 업무함(동시 삭제로 먼저 지워진 것 포함)은 성공으로 끝나지 않고 404")
    void deleteDeptJobBox_missingBoxIsNotFound() {
        lockedBox(99L, null);

        BusinessException ex = assertThrows(BusinessException.class, () -> deptJobBoxService.deleteDeptJobBox(99L, 0));

        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, ex.getErrorCode());
        verify(deptJobBoxRepository, never()).delete(any(DeptJobBox.class));
        verify(deptJobBoxRepository, never()).deleteById(anyLong());
    }

    /**
     * [V2_32 결속] 업무함과 업무는 별개 엔티티라 연쇄 삭제가 없다. 검사 없이 지우면 업무함 id 만
     * 들고 있는 업무가 고아로 남아 목록에서 업무함/부서가 빈 채 떠돈다 — 500 조차 나지 않아 더 조용하다.
     * 삭제를 막고 409 로 되돌리는 것이 이 가드의 존재 이유다.
     */
    @Test
    @DisplayName("부서함 삭제 - 산하 업무가 있으면 409(RESOURCE_IN_USE) 로 차단하고 삭제하지 않는다")
    void deleteDeptJobBox_conflictWhenTasksExist() {
        org.springframework.test.util.ReflectionTestUtils.setField(deptJobBox, "version", 0);
        lockedBox(1L, deptJobBox);
        when(deptJobRepository.existsByDeptTaskBoxSn(1L)).thenReturn(true);

        BusinessException ex = assertThrows(BusinessException.class,
                () -> deptJobBoxService.deleteDeptJobBox(1L, 0));

        assertEquals(CommonErrorCode.RESOURCE_IN_USE, ex.getErrorCode());
        verify(deptJobBoxRepository, never()).delete(any(DeptJobBox.class));
        verify(deptJobBoxRepository, never()).deleteById(anyLong());
    }

    // ── 서비스 2차 가드(assertPermission DEPT_BOX_*): 비관리자(USER)의 쓰기는 ACCESS_DENIED 로 차단, 저장소는 미접촉 ──
    @Test
    @DisplayName("부서함 생성 - 비관리자 차단")
    void createDeptJobBox_deniedForNonAdmin() {
        setAuthorities("ROLE_USER");
        DeptJobBoxDto dto = new DeptJobBoxDto();
        dto.setDeptTaskBoxNm("New Box");

        assertThrows(BusinessException.class, () -> deptJobBoxService.createDeptJobBox("user1", dto));
        verify(deptJobBoxRepository, never()).save(any(DeptJobBox.class));
    }

    @Test
    @DisplayName("부서함 수정 - 비관리자 차단")
    void updateDeptJobBox_deniedForNonAdmin() {
        setAuthorities("ROLE_USER");
        DeptJobBoxDto dto = new DeptJobBoxDto();

        assertThrows(BusinessException.class, () -> deptJobBoxService.updateDeptJobBox(1L, "user1", dto));
        verify(deptJobBoxRepository, never()).findById(anyLong());
    }

    @Test
    @DisplayName("부서함 삭제 - 비관리자 차단")
    void deleteDeptJobBox_deniedForNonAdmin() {
        setAuthorities("ROLE_USER");

        assertThrows(BusinessException.class, () -> deptJobBoxService.deleteDeptJobBox(1L, 0));
        verify(deptJobBoxRepository, never()).delete(any(DeptJobBox.class));
        verify(deptJobBoxRepository, never()).deleteById(anyLong());
    }

    @Test
    @DisplayName("일반 사용자는 본인 소속 부서 업무함만 목록·상세로 조회하고 타 부서·미지정 업무함은 차단된다")
    void regularUserBoxReadScopedToOwnDepartment() {
        setAuthorities("ROLE_USER");
        Page<DeptJobBox> page = new PageImpl<>(Collections.singletonList(deptJobBox), PageRequest.of(0, 10), 1);
        when(deptJobBoxRepository.findAccessibleByUserAndKeyword("ESNTL_tester", "kw", PageRequest.of(0, 10)))
                .thenReturn(page);
        when(deptManageRepository.findAllById(Set.of("DEPT1")))
                .thenReturn(List.of(DeptManage.builder().ognzId("DEPT1").ognzNm("기획부").build()));

        Page<DeptJobBoxDto> result = deptJobBoxService.getDeptJobBoxList("kw", PageRequest.of(0, 10));
        assertEquals(1, result.getTotalElements());
        assertEquals("기획부", result.getContent().get(0).getDeptNm());
        verify(deptJobBoxRepository, never()).findByKeyword(anyString(), any());

        when(deptJobBoxRepository.findAccessibleByUserAndDeptId("ESNTL_tester", "DEPT2", PageRequest.of(0, 10)))
                .thenReturn(Page.empty(PageRequest.of(0, 10)));
        Page<DeptJobBoxDto> otherDept = deptJobBoxService.getDeptJobBoxListByDept("DEPT2", PageRequest.of(0, 10));
        assertTrue(otherDept.isEmpty());
        verify(deptJobBoxRepository, never()).findByDeptId(eq("DEPT2"), any());

        when(deptJobBoxRepository.findAccessibleByIdAndUser(1L, "ESNTL_tester")).thenReturn(Optional.of(deptJobBox));
        when(deptManageRepository.findById("DEPT1"))
                .thenReturn(Optional.of(DeptManage.builder().ognzId("DEPT1").ognzNm("기획부").build()));
        assertEquals("기획부", deptJobBoxService.getDeptJobBox(1L).getDeptNm());
        verify(deptJobBoxRepository, never()).findById(anyLong());

        when(deptJobBoxRepository.findAccessibleByIdAndUser(2L, "ESNTL_tester")).thenReturn(Optional.empty());
        when(deptJobBoxRepository.existsById(2L)).thenReturn(true);
        when(deptJobBoxRepository.findAccessibleByIdAndUser(99L, "ESNTL_tester")).thenReturn(Optional.empty());
        when(deptJobBoxRepository.existsById(99L)).thenReturn(false);

        assertEquals(CommonErrorCode.ACCESS_DENIED,
                assertThrows(BusinessException.class, () -> deptJobBoxService.getDeptJobBox(2L)).getErrorCode());
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND,
                assertThrows(BusinessException.class, () -> deptJobBoxService.getDeptJobBox(99L)).getErrorCode());
    }

    @Test
    @DisplayName("부서 미배정 일반 사용자는 업무함 목록이 비고 상세 조회도 403 이다")
    void regularUserWithoutDepartmentGetsEmptyListAndDeniedDetail() {
        setAuthorities("ROLE_USER");
        when(deptJobBoxRepository.findAccessibleByUserAndKeyword("ESNTL_tester", "", PageRequest.of(0, 10)))
                .thenReturn(Page.empty(PageRequest.of(0, 10)));

        assertTrue(deptJobBoxService.getDeptJobBoxList("", PageRequest.of(0, 10)).isEmpty());
        verify(deptJobBoxRepository, never()).findByKeyword(anyString(), any());

        when(deptJobBoxRepository.findAccessibleByIdAndUser(1L, "ESNTL_tester")).thenReturn(Optional.empty());
        when(deptJobBoxRepository.existsById(1L)).thenReturn(true);
        assertEquals(CommonErrorCode.ACCESS_DENIED,
                assertThrows(BusinessException.class, () -> deptJobBoxService.getDeptJobBox(1L)).getErrorCode());
    }

    @Test
    @DisplayName("DEPT_BOX_CREATE 만 있고 DEPT_JOB_UPDATE_ALL 이 없으면 관리 조회만 전체이고 assignableOnly 는 본인 부서다")
    void assignableOnlyRestrictsBoxCreatorWithoutJobAdminOverride() {
        setPermissions("ESNTL_HR", PermissionCodes.DEPT_BOX_READ, PermissionCodes.DEPT_BOX_CREATE);
        when(deptJobBoxRepository.findByKeyword("", PageRequest.of(0, 10)))
                .thenReturn(new PageImpl<>(List.of(deptJobBox), PageRequest.of(0, 10), 1));
        when(deptJobBoxRepository.findAccessibleByUserAndKeyword("ESNTL_HR", "", PageRequest.of(0, 10)))
                .thenReturn(new PageImpl<>(List.of(deptJobBox), PageRequest.of(0, 10), 1));
        when(deptManageRepository.findAllById(Set.of("DEPT1")))
                .thenReturn(List.of(DeptManage.builder().ognzId("DEPT1").ognzNm("기획부").build()));

        assertEquals(1, deptJobBoxService.getDeptJobBoxList("", false, PageRequest.of(0, 10)).getTotalElements());
        assertEquals(1, deptJobBoxService.getDeptJobBoxList("", true, PageRequest.of(0, 10)).getTotalElements());
        verify(deptJobBoxRepository).findByKeyword("", PageRequest.of(0, 10));
        verify(deptJobBoxRepository).findAccessibleByUserAndKeyword("ESNTL_HR", "", PageRequest.of(0, 10));
    }

    @Test
    @DisplayName("부서함 상세 조회에서도 DEPT_JOB_UPDATE_ALL 없는 관리 권한자는 assignableOnly=true 시 본인 부서만 허용한다")
    void assignableOnlyRestrictsSingleBoxLookupToOwnDepartmentUnlessJobAdmin() {
        setPermissions("ESNTL_HR", PermissionCodes.DEPT_BOX_READ, PermissionCodes.DEPT_BOX_UPDATE);
        when(deptJobBoxRepository.findAccessibleByIdAndUser(1L, "ESNTL_HR")).thenReturn(Optional.of(deptJobBox));
        when(deptManageRepository.findById("DEPT1"))
                .thenReturn(Optional.of(DeptManage.builder().ognzId("DEPT1").ognzNm("기획부").build()));
        when(deptJobBoxRepository.findAccessibleByIdAndUser(2L, "ESNTL_HR")).thenReturn(Optional.empty());
        when(deptJobBoxRepository.existsById(2L)).thenReturn(true);
        when(deptJobBoxRepository.findAccessibleByIdAndUser(99L, "ESNTL_HR")).thenReturn(Optional.empty());
        when(deptJobBoxRepository.existsById(99L)).thenReturn(false);

        assertEquals(1L, deptJobBoxService.getDeptJobBox(1L, true).getDeptTaskBoxSn());
        assertEquals(CommonErrorCode.ACCESS_DENIED,
                assertThrows(BusinessException.class, () -> deptJobBoxService.getDeptJobBox(2L, true)).getErrorCode());
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND,
                assertThrows(BusinessException.class, () -> deptJobBoxService.getDeptJobBox(99L, true)).getErrorCode());

        setPermissions("ESNTL_JADM", PermissionCodes.DEPT_BOX_READ, PermissionCodes.DEPT_JOB_UPDATE_ALL);
        DeptJobBox otherDeptBox = DeptJobBox.builder().deptTaskBoxSn(2L).deptTaskBoxNm("타부서").deptId("DEPT2").build();
        when(deptJobBoxRepository.findById(2L)).thenReturn(Optional.of(otherDeptBox));
        when(deptManageRepository.findById("DEPT2"))
                .thenReturn(Optional.of(DeptManage.builder().ognzId("DEPT2").ognzNm("재무부").build()));
        assertEquals(2L, deptJobBoxService.getDeptJobBox(2L, true).getDeptTaskBoxSn());
    }

    @Test
    @DisplayName("DEPT_JOB_UPDATE_ALL 보유자는 assignableOnly=true 여도 전체 업무함을 조회한다")
    void deptJobAdminReadsAllBoxesForAssignment() {
        setPermissions("ESNTL_JADM", PermissionCodes.DEPT_BOX_READ, PermissionCodes.DEPT_JOB_UPDATE_ALL);
        when(deptJobBoxRepository.findByKeyword("", PageRequest.of(0, 10)))
                .thenReturn(new PageImpl<>(List.of(deptJobBox), PageRequest.of(0, 10), 1));
        when(deptManageRepository.findAllById(Set.of("DEPT1")))
                .thenReturn(List.of(DeptManage.builder().ognzId("DEPT1").ognzNm("기획부").build()));

        assertEquals(1, deptJobBoxService.getDeptJobBoxList("", true, PageRequest.of(0, 10)).getTotalElements());
        verify(deptJobBoxRepository).findByKeyword("", PageRequest.of(0, 10));
    }

    @Test
    @DisplayName("인증 정보가 없으면 업무함 목록은 빈 페이지이고 상세 조회는 403 이다")
    void unauthenticatedBoxReadFailsClosed() {
        SecurityContextHolder.clearContext();
        assertTrue(deptJobBoxService.getDeptJobBoxList("", PageRequest.of(0, 10)).isEmpty());

        assertEquals(CommonErrorCode.ACCESS_DENIED,
                assertThrows(BusinessException.class, () -> deptJobBoxService.getDeptJobBox(1L)).getErrorCode());
        verify(deptJobBoxRepository, never()).existsById(anyLong());
        verify(deptJobBoxRepository, never()).findById(anyLong());
    }

    @Test
    @DisplayName("공백 담당 부서 ID 는 등록·수정 시 null 로 정규화해 저장한다")
    void blankDepartmentIdIsNormalizedToNullOnCreateAndUpdate() {
        setPermissions("ESNTL_ADM", PermissionCodes.DEPT_BOX_CREATE, PermissionCodes.DEPT_BOX_UPDATE);
        DeptJobBoxDto createDto = new DeptJobBoxDto();
        createDto.setDeptTaskBoxNm("미지정 함");
        createDto.setDeptId("   ");
        createDto.setSortOrdr(1L);
        when(deptJobBoxRepository.save(any(DeptJobBox.class))).thenAnswer(inv -> {
            DeptJobBox saved = inv.getArgument(0);
            org.springframework.test.util.ReflectionTestUtils.setField(saved, "deptTaskBoxSn", 10L);
            return saved;
        });

        deptJobBoxService.createDeptJobBox("admin", createDto);

        org.mockito.ArgumentCaptor<DeptJobBox> saved = org.mockito.ArgumentCaptor.forClass(DeptJobBox.class);
        verify(deptJobBoxRepository).save(saved.capture());
        assertNull(saved.getValue().getDeptId());

        DeptJobBox existing = DeptJobBox.builder().deptTaskBoxSn(10L).deptTaskBoxNm("기존 함").deptId("DEPT1").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        lockedBox(10L, existing);
        DeptJobBoxDto updateDto = new DeptJobBoxDto();
        updateDto.setDeptTaskBoxNm("변경 함");
        updateDto.setDeptId("  ");
        updateDto.setVersion(0);
        deptJobBoxService.updateDeptJobBox(10L, "admin", updateDto);
        assertNull(existing.getDeptId());
    }

    @Test
    @DisplayName("부서함 목록 조회 — 부서 ID 와 키워드를 함께 적용한다(관리자·일반 사용자 인가 유지)")
    void getDeptJobBoxListByDeptAndKeyword() {
        Page<DeptJobBox> page = new PageImpl<>(Collections.singletonList(deptJobBox), PageRequest.of(0, 10), 1);
        when(deptJobBoxRepository.findByDeptIdAndKeyword("DEPT1", "예산", PageRequest.of(0, 10))).thenReturn(page);

        Page<DeptJobBoxDto> adminResult = deptJobBoxService.getDeptJobBoxListByDept("DEPT1", "예산", true, PageRequest.of(0, 10));
        assertEquals(1, adminResult.getTotalElements());
        verify(deptJobBoxRepository).findByDeptIdAndKeyword("DEPT1", "예산", PageRequest.of(0, 10));

        setPermissions("ESNTL_USER", PermissionCodes.DEPT_BOX_READ);
        when(deptJobBoxRepository.findSameDeptByUserAndDeptIdAndKeyword("ESNTL_USER", "DEPT1", "예산", PageRequest.of(0, 10)))
                .thenReturn(page);

        Page<DeptJobBoxDto> userResult = deptJobBoxService.getDeptJobBoxListByDept("DEPT1", "예산", true, PageRequest.of(0, 10));
        assertEquals(1, userResult.getTotalElements());
        verify(deptJobBoxRepository).findSameDeptByUserAndDeptIdAndKeyword("ESNTL_USER", "DEPT1", "예산", PageRequest.of(0, 10));
    }
}
