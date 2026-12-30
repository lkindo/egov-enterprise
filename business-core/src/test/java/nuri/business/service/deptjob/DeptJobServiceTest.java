package nuri.business.service.deptjob;

import com.querydsl.core.types.Predicate;
import com.querydsl.core.types.Operation;
import com.querydsl.core.types.SubQueryExpression;
import com.querydsl.core.BooleanBuilder;
import nuri.business.domain.deptjob.DeptJob;
import nuri.business.domain.deptjob.DeptJobBox;
import nuri.business.domain.deptjob.DeptJobBoxRepository;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.organization.OrganizationManage;
import nuri.business.domain.organization.OrganizationManageRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.business.service.deptjob.dto.DeptJobMapper;
import nuri.business.service.deptjob.dto.DeptJobMapperImpl;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InjectMocks;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.ArgumentCaptor;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("DeptJobService 단위 테스트")
class DeptJobServiceTest {

    @Mock
    private DeptJobRepository deptJobRepository;

    @Mock
    private DeptJobBoxRepository deptJobBoxRepository;

    @Mock
    private UserRepository userRepository;

    @Mock
    private OrganizationManageRepository organizationManageRepository;

    @Mock
    private AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    @Mock
    private org.springframework.context.ApplicationEventPublisher eventPublisher;

    // 실제 MapStruct 생성 구현(DeptJobMapperImpl)을 spy 로 주입 — 수기 from() 과 동일 매핑 거동 보장
    @Spy
    private DeptJobMapper deptJobMapper = new DeptJobMapperImpl();

    @InjectMocks
    private DeptJobService deptJobService;

    private DeptJob deptJob;
    private DeptJobBox deptJobBox;

    @BeforeEach
    void setUp() {
        deptJobBox = DeptJobBox.builder()
                .deptTaskBoxSn(1L)
                .deptTaskBoxNm("Test Box")
                .deptId("DEPT1")
                .build();

        deptJob = DeptJob.builder()
                .deptTaskSn(1L)
                .deptTaskBoxSn(1L)
                .deptTaskNm("Test Job")
                .deptTaskCn("Content")
                .picId("USER1")
                .prrtyRnk("1")
                .atchFileSn(101L)
                .build();
        // [2026-10-18 V2_133] 수정은 화면이 읽은 버전을 대조한다. 저장된 행처럼 버전 0 으로 둔다.
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "version", 0);
        lenient().when(userRepository.findActiveEsntlIdsHoldingPermissionAmong(eq("DEPT_JOB_READ"), anyCollection()))
                .thenAnswer(invocation -> List.copyOf(invocation.<Collection<String>>getArgument(1)));
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    private static void authenticateAs(String loginId, String esntlId) {
        CustomUserDetails principal = nuri.business.support.AuthorizationTestPrincipal.principal(loginId, esntlId, "USER");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    /** 전체 부서를 보는 관리자(DEPT_JOB_UPDATE_ALL) — 필터 분기 테스트는 부서 범위 제한 없이 조건만 본다. */
    private static void authenticateAsAdmin() {
        CustomUserDetails principal = nuri.business.support.AuthorizationTestPrincipal.principal("admin", "ESNTL_ADMIN", "ADMIN");
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private void givenMemberOf(String esntlId, String ognzId) {
        when(userRepository.findByEsntlId(esntlId)).thenReturn(Optional.of(User.builder()
                .userId(esntlId.toLowerCase()).pswd("x").esntlId(esntlId).userNm(esntlId).ognzId(ognzId).build()));
    }

    private void givenActiveAssignee(String esntlId) {
        when(userRepository.findByEsntlIdForUpdate(esntlId)).thenReturn(Optional.of(User.builder()
                .userId(esntlId.toLowerCase()).pswd("x").esntlId(esntlId).userNm("담당자")
                .userSttsCd("P").build()));
    }

    private void givenActiveMember(String esntlId, String ognzId) {
        when(userRepository.findByEsntlIdForUpdate(esntlId)).thenReturn(Optional.of(User.builder()
                .userId(esntlId.toLowerCase()).pswd("x").esntlId(esntlId).userNm("담당자")
                .ognzId(ognzId).userSttsCd("P").build()));
    }

    private void givenLockedMember(String esntlId, String ognzId) {
        when(userRepository.findByEsntlIdForUpdate(esntlId)).thenReturn(Optional.of(User.builder()
                .userId(esntlId.toLowerCase()).pswd("x").esntlId(esntlId).userNm("담당자")
                .ognzId(ognzId).userSttsCd("P").build()));
        lenient().when(deptJobBoxRepository.findUserDeptId(esntlId))
                .thenReturn(ognzId == null || ognzId.isBlank() ? Optional.empty() : Optional.of(ognzId));
    }

    private void givenBox(DeptJobBox box) {
        when(deptJobBoxRepository.findDeptIdByBoxSn(box.getDeptTaskBoxSn()))
                .thenReturn(Collections.singletonList(box.getDeptId()));
        lenient().when(deptJobBoxRepository.findByIdForUpdate(box.getDeptTaskBoxSn()))
                .thenReturn(Optional.of(box));
    }

    private void mockToDtoDependencies() {
        // [DIP B5 F10] 이름 해석은 페이지 단위 일괄 조회다 — 행마다 findById 를 부르지 않는다.
        when(deptJobBoxRepository.findAllById(any())).thenReturn(List.of(deptJobBox));

        OrganizationManage org = OrganizationManage.builder()
                .ognzId("DEPT1")
                .ognzNm("Test Dept")
                .build();
        when(organizationManageRepository.findByOgnzIdIn(any())).thenReturn(List.of(org));

        User user = User.builder()
                .userId("TEST")
                .pswd("TEST")
                .esntlId("USER1")
                .userNm("Test User")
                .build();
        when(userRepository.findByEsntlIdIn(any())).thenReturn(List.of(user));
    }

    @Test
    @DisplayName("[DIP B5 F10] 목록은 업무함·부서·담당자 이름을 페이지 단위로 한 번씩만 읽는다")
    void getDeptJobList_resolvesNamesOncePerPage() {
        authenticateAsAdmin();
        DeptJob second = DeptJob.builder().deptTaskSn(2L).deptTaskBoxSn(1L).deptTaskNm("둘째").picId("USER1").build();
        DeptJob third = DeptJob.builder().deptTaskSn(3L).deptTaskBoxSn(1L).deptTaskNm("셋째").picId("USER1").build();
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(List.of(deptJob, second, third), PageRequest.of(0, 10), 3));
        mockToDtoDependencies();

        Page<DeptJobDto> result = deptJobService.getDeptJobList(null, null, null, null, false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        assertEquals(3, result.getContent().size());
        result.getContent().forEach(dto -> {
            assertEquals("Test Box", dto.getDeptTaskBoxNm());
            assertEquals("Test Dept", dto.getDeptNm());
            assertEquals("Test User", dto.getPicNm());
        });
        verify(deptJobBoxRepository, times(1)).findAllById(any());
        verify(organizationManageRepository, times(1)).findByOgnzIdIn(any());
        verify(userRepository, times(1)).findByEsntlIdIn(any());
        verify(deptJobBoxRepository, never()).findById(any());
        verify(userRepository, never()).findByEsntlId(any());
    }

    @Test
    @DisplayName("부서업무 목록은 정렬 없는 요청이면 최신순으로, 요청한 정렬은 그대로 조회한다 (DIP C7)")
    void getDeptJobList_defaultsToNewestFirst() {
        authenticateAsAdmin();
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class))).thenReturn(Page.empty());
        org.mockito.ArgumentCaptor<org.springframework.data.domain.Pageable> captor =
                org.mockito.ArgumentCaptor.forClass(org.springframework.data.domain.Pageable.class);

        deptJobService.getDeptJobList(null, 1L, null, null, false, DeptJobListStatus.ALL, PageRequest.of(2, 10));
        deptJobService.getDeptJobList(null, 1L, null, null, false, DeptJobListStatus.ALL, PageRequest.of(0, 10, org.springframework.data.domain.Sort.by("deptTaskNm")));

        verify(deptJobRepository, times(2)).findAll(any(Predicate.class), captor.capture());
        assertEquals(PageRequest.of(2, 10, org.springframework.data.domain.Sort.by(org.springframework.data.domain.Sort.Direction.DESC, "deptTaskSn")),
                captor.getAllValues().get(0));
        assertEquals(PageRequest.of(0, 10, org.springframework.data.domain.Sort.by("deptTaskNm")), captor.getAllValues().get(1));
    }

    @Test
    @DisplayName("부서업무 목록 조회 - boxId 있음, 조건 0")
    void getDeptJobList_withBoxIdAndCondition0() {
        authenticateAsAdmin();
        Page<DeptJob> page = new PageImpl<>(Collections.singletonList(deptJob), PageRequest.of(0, 10), 1);
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class))).thenReturn(page);
        mockToDtoDependencies();

        Page<DeptJobDto> result = deptJobService.getDeptJobList(null, 1L, "0", "keyword", false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        assertEquals(1, result.getTotalElements());
    }

    @Test
    @DisplayName("부서업무 목록 조회 - deptId 있고 박스 있음, 조건 1")
    void getDeptJobList_withDeptIdWithBoxesAndCondition1() {
        authenticateAsAdmin();
        when(deptJobBoxRepository.findByDeptId("DEPT1")).thenReturn(Collections.singletonList(deptJobBox));
        Page<DeptJob> page = new PageImpl<>(Collections.singletonList(deptJob), PageRequest.of(0, 10), 1);
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class))).thenReturn(page);
        mockToDtoDependencies();

        Page<DeptJobDto> result = deptJobService.getDeptJobList("DEPT1", null, "1", "keyword", false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        assertEquals(1, result.getTotalElements());
    }

    @Test
    @DisplayName("부서업무 목록 조회 - deptId 있지만 박스 없음, 조건 2")
    void getDeptJobList_withDeptIdNoBoxesAndCondition2() {
        authenticateAsAdmin();
        when(deptJobBoxRepository.findByDeptId("DEPT2")).thenReturn(Collections.emptyList());
        Page<DeptJobDto> result = deptJobService.getDeptJobList("DEPT2", null, "2", "keyword", false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        assertEquals(0, result.getTotalElements());
        verify(deptJobRepository, never()).findAll(any(Predicate.class), any(PageRequest.class));
    }

    @Test
    @DisplayName("[보안] '내 업무만' 조회는 신원을 확정할 수 없으면 전체로 승격되지 않고 빈 결과가 된다")
    void getDeptJobList_mineOnly_failsClosedWithoutIdentity() {
        // 조건을 붙이지 못했을 때 그냥 통과시키면 '내 업무만' 요청이 조용히 전체 목록이 되어
        // 소유 스코프가 이름만 남는다. fail-closed 여야 한다.
        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            Page<DeptJobDto> result = deptJobService.getDeptJobList(
                    null, null, "0", null, true, DeptJobListStatus.ALL, PageRequest.of(0, 10));

            assertEquals(0, result.getTotalElements());
        }
        verify(deptJobRepository, never()).findAll(any(Predicate.class), any(PageRequest.class));
    }

    @Test
    @DisplayName("부서업무 상세 조회")
    void getDeptJob() {
        authenticateAs("user1", "USER1"); // 담당자 본인
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        mockToDtoDependencies();

        DeptJobDto result = deptJobService.getDeptJob(1L);

        assertNotNull(result);
        assertEquals(1L, result.getDeptTaskSn());
        assertEquals("Test Dept", result.getDeptNm());
        assertEquals("Test User", result.getPicNm());
    }

    @Test
    @DisplayName("[DIP B4 P5] 수정·삭제 힌트는 담당자에게만 열리고 같은 부서의 다른 사람에게는 닫힌다")
    void detailCarriesEditHintsForPicOnly() {
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        mockToDtoDependencies();

        authenticateAs("user1", "USER1"); // 담당자 본인
        DeptJobDto mine = deptJobService.getDeptJob(1L);
        assertEquals(Boolean.TRUE, mine.getEditable());
        assertEquals(Boolean.TRUE, mine.getDeletable());

        authenticateAs("user2", "USER2"); // 같은 부서 동료 — 볼 수는 있지만 고칠 수는 없다
        givenMemberOf("USER2", "DEPT1");
        when(deptJobBoxRepository.findById(1L)).thenReturn(Optional.of(deptJobBox)); // 열람 가드의 부서 판정
        DeptJobDto colleague = deptJobService.getDeptJob(1L);
        assertEquals(Boolean.FALSE, colleague.getEditable());
        assertEquals(Boolean.FALSE, colleague.getDeletable());

        authenticateAsAdmin();
        assertEquals(Boolean.TRUE, deptJobService.getDeptJob(1L).getEditable());
    }

    @Test
    @DisplayName("🚨 '부서 전체' 는 내 소속 부서의 업무함과 내 업무로 좁힌다 — 다른 부서 업무가 보이지 않는다 (DIP I5)")
    void getDeptJobList_deptScopeLimitedToOwnDepartment() {
        authenticateAs("member", "ESNTL_MEMBER");
        givenMemberOf("ESNTL_MEMBER", "DEPT1");
        when(deptJobBoxRepository.findByDeptId("DEPT1")).thenReturn(Collections.singletonList(deptJobBox));
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(Collections.emptyList(), PageRequest.of(0, 10), 0));

        deptJobService.getDeptJobList(null, null, null, null, false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        ArgumentCaptor<Predicate> captor = ArgumentCaptor.forClass(Predicate.class);
        verify(deptJobRepository).findAll(captor.capture(), any(PageRequest.class));
        String p = String.valueOf(captor.getValue());
        assertTrue(p.contains("deptJob.deptTaskBoxSn = 1"), "내 부서 업무함(1번)으로 좁혀야 한다: " + p);
        assertTrue(p.contains("picId = ESNTL_MEMBER"), "내가 담당인 업무는 함께 보여야 한다: " + p);
    }

    @Test
    @DisplayName("'부서 전체' 는 내가 등록해 남에게 맡긴 업무도 보인다 — '내 업무' 에는 넣지 않는다")
    void getDeptJobList_deptScopeIncludesJobsIRegistered() {
        // 업무함을 정하지 않고 다른 사람을 담당자로 등록하면 담당자·내 부서 업무함 어느 조건에도 들지 않는다.
        //   등록자는 그 상세를 열 수 있으므로(assertCanViewDeptJob) 목록에서도 찾을 수 있어야 한다.
        authenticateAs("member", "ESNTL_MEMBER");
        givenMemberOf("ESNTL_MEMBER", "DEPT1");
        when(deptJobBoxRepository.findByDeptId("DEPT1")).thenReturn(Collections.singletonList(deptJobBox));
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(Collections.emptyList(), PageRequest.of(0, 10), 0));
        String registeredByMe = "|| deptJob.frstRgtrId = member";

        deptJobService.getDeptJobList(null, null, null, null, false, DeptJobListStatus.ALL, PageRequest.of(0, 10));
        deptJobService.getDeptJobList(null, null, null, null, true, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        ArgumentCaptor<Predicate> captor = ArgumentCaptor.forClass(Predicate.class);
        verify(deptJobRepository, org.mockito.Mockito.times(2)).findAll(captor.capture(), any(PageRequest.class));
        String deptScope = String.valueOf(captor.getAllValues().get(0));
        String mineScope = String.valueOf(captor.getAllValues().get(1));
        assertTrue(deptScope.contains(registeredByMe), "담당자와 무관하게 내가 등록한 업무가 보여야 한다: " + deptScope);
        // '내 업무' 는 담당자 기준이다 — 등록자 조건은 담당자가 공석일 때만 붙는다.
        assertTrue(mineScope.contains("deptJob.picId is null && deptJob.frstRgtrId = member"), mineScope);
        assertFalse(mineScope.contains(registeredByMe), "'내 업무' 에 남에게 맡긴 업무가 섞이면 안 된다: " + mineScope);
    }

    @Test
    @DisplayName("소속 부서가 없으면 '부서 전체' 도 내 업무와 내가 등록한 업무만 보인다 — 조직 전체로 승격되지 않는다 (DIP I5)")
    void getDeptJobList_deptScopeWithoutDepartmentShowsOnlyMine() {
        authenticateAs("member", "ESNTL_MEMBER");
        givenMemberOf("ESNTL_MEMBER", null);
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(Collections.emptyList(), PageRequest.of(0, 10), 0));

        deptJobService.getDeptJobList(null, null, null, null, false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        ArgumentCaptor<Predicate> captor = ArgumentCaptor.forClass(Predicate.class);
        verify(deptJobRepository).findAll(captor.capture(), any(PageRequest.class));
        String p = String.valueOf(captor.getValue());
        assertTrue(p.contains("picId = ESNTL_MEMBER"), p);
        assertFalse(p.contains("deptTaskBoxSn"), "부서가 없으면 업무함 조건이 붙지 않는다: " + p);
        verify(deptJobBoxRepository, never()).findByDeptId(anyString());
    }

    @Test
    @DisplayName("신원이 없으면 '부서 전체' 도 빈 결과다 (DIP I5)")
    void getDeptJobList_deptScopeFailsClosedWithoutIdentity() {
        Page<DeptJobDto> result = deptJobService.getDeptJobList(null, null, null, null, false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        assertTrue(result.isEmpty());
        verify(deptJobRepository, never()).findAll(any(Predicate.class), any(PageRequest.class));
    }

    @Test
    @DisplayName("같은 부서 구성원은 남이 담당인 업무 상세를 연다 (DIP I5)")
    void getDeptJob_sameDepartmentMemberAllowed() {
        authenticateAs("colleague", "ESNTL_COLLEAGUE");
        givenMemberOf("ESNTL_COLLEAGUE", "DEPT1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        when(deptJobBoxRepository.findById(1L)).thenReturn(Optional.of(deptJobBox)); // 열람 가드의 부서 판정
        mockToDtoDependencies();

        assertEquals(1L, deptJobService.getDeptJob(1L).getDeptTaskSn());
    }

    @Test
    @DisplayName("🔐 다른 부서 사용자는 번호만 바꿔 업무 상세를 열 수 없다 (DIP I5)")
    void getDeptJob_otherDepartmentDenied() {
        authenticateAs("outsider", "ESNTL_OUTSIDER");
        givenMemberOf("ESNTL_OUTSIDER", "DEPT9");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        when(deptJobBoxRepository.findById(1L)).thenReturn(Optional.of(deptJobBox));

        BusinessException ex = assertThrows(BusinessException.class, () -> deptJobService.getDeptJob(1L));

        assertEquals(CommonErrorCode.ACCESS_DENIED, ex.getErrorCode());
    }

    @Test
    @DisplayName("🚨 업무를 맡긴 등록자는 다른 부서여도 상세를 연다 (2026-10-01 결정 22)")
    void getDeptJob_registrarAllowed() {
        authenticateAs("outsider", "ESNTL_OUTSIDER");
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "frstRgtrId", "outsider");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        mockToDtoDependencies();

        assertEquals(1L, deptJobService.getDeptJob(1L).getDeptTaskSn());
    }

    @Test
    @DisplayName("🚨 등록자는 담당자만 다시 지정하고 새 담당자와 이전 담당자에게 알린다 — 내용은 바꾸지 않는다 (2026-10-01 결정 22)")
    void reassignDeptJob_registrarChangesAssigneeOnly() {
        authenticateAs("outsider", "ESNTL_OUTSIDER");
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "frstRgtrId", "outsider");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        givenActiveAssignee("USER1");
        givenActiveAssignee("USER2");

        deptJobService.reassignDeptJob(1L, "USER2", 0);

        assertEquals("USER2", deptJob.getPicId());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
        assertEquals("Content", deptJob.getDeptTaskCn());
        assertEquals(101L, deptJob.getAtchFileSn());
        verify(eventPublisher, times(2)).publishEvent(any(Object.class));
    }

    @Test
    @DisplayName("🔐 등록자가 업무를 자기에게 되돌리면 이전 담당자에게 알린다 — 맡았던 사람이 모르는 사이 내용이 바뀌지 않는다")
    void reassignDeptJob_registrarTakingBackNotifiesThePreviousAssignee() {
        authenticateAs("outsider", "ESNTL_OUTSIDER");
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "frstRgtrId", "outsider");
        String previous = deptJob.getPicId();
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        givenActiveAssignee("ESNTL_OUTSIDER");

        deptJobService.reassignDeptJob(1L, "ESNTL_OUTSIDER", 0);

        org.mockito.ArgumentCaptor<nuri.foundation.core.event.NotificationRequestedEvent> notice =
                org.mockito.ArgumentCaptor.forClass(nuri.foundation.core.event.NotificationRequestedEvent.class);
        verify(eventPublisher, times(1)).publishEvent(notice.capture());
        assertEquals("ESNTL_OUTSIDER", deptJob.getPicId());
        org.assertj.core.api.Assertions.assertThat(notice.getValue().toString()).contains(previous, "담당자가 변경되었습니다");
    }

    @Test
    @DisplayName("🔐 담당자도 등록자도 관리자도 아니면 담당자를 바꿀 수 없다 (2026-10-01 결정 22)")
    void reassignDeptJob_strangerDenied() {
        authenticateAs("stranger", "ESNTL_STRANGER");
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "frstRgtrId", "someone");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        BusinessException ex = assertThrows(BusinessException.class,
                () -> deptJobService.reassignDeptJob(1L, "USER2", 0));

        assertEquals(CommonErrorCode.ACCESS_DENIED, ex.getErrorCode());
        assertReassignmentUnchanged(0);
    }

    @Test
    @DisplayName("담당자 재지정은 버전 누락보다 인가 거절을 먼저 판정한다")
    void reassignDeptJob_strangerDeniedBeforeMissingVersion() {
        authenticateAs("stranger", "ESNTL_STRANGER");
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "frstRgtrId", "someone");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        BusinessException ex = assertThrows(BusinessException.class,
                () -> deptJobService.reassignDeptJob(1L, "USER2", null));

        assertEquals(CommonErrorCode.ACCESS_DENIED, ex.getErrorCode());
        assertReassignmentUnchanged(0);
    }

    @Test
    @DisplayName("담당자 재지정은 버전이 없으면 변경과 알림 없이 거절한다")
    void reassignDeptJob_missingVersionRejectedWithoutChanges() {
        authenticateAs("user1", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        BusinessException ex = assertThrows(BusinessException.class,
                () -> deptJobService.reassignDeptJob(1L, "USER2", null));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, ex.getErrorCode());
        assertReassignmentUnchanged(0);
    }

    @Test
    @DisplayName("담당자 재지정은 낡은 버전이면 변경과 알림 없이 충돌을 알린다")
    void reassignDeptJob_staleVersionRejectedWithoutChanges() {
        authenticateAs("user1", "USER1");
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "version", 1);
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        BusinessException ex = assertThrows(BusinessException.class,
                () -> deptJobService.reassignDeptJob(1L, "USER2", 0));

        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, ex.getErrorCode());
        assertReassignmentUnchanged(1);
    }

    @Test
    @DisplayName("같은 담당자 재지정도 낡은 버전이면 무변경 성공으로 숨기지 않는다")
    void reassignDeptJob_sameAssigneeStillRejectsStaleVersion() {
        authenticateAs("user1", "USER1");
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "version", 1);
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        BusinessException ex = assertThrows(BusinessException.class,
                () -> deptJobService.reassignDeptJob(1L, "USER1", 0));

        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, ex.getErrorCode());
        assertReassignmentUnchanged(1);
    }

    @Test
    @DisplayName("같은 담당자와 최신 버전이면 업무와 알림을 바꾸지 않는다")
    void reassignDeptJob_sameAssigneeAndCurrentVersionIsNoOp() {
        authenticateAs("user1", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        deptJobService.reassignDeptJob(1L, "USER1", 0);

        assertReassignmentUnchanged(0);
    }

    private void assertReassignmentUnchanged(Integer expectedVersion) {
        assertAll(
                () -> assertEquals("USER1", deptJob.getPicId()),
                () -> assertEquals("Test Job", deptJob.getDeptTaskNm()),
                () -> assertEquals("Content", deptJob.getDeptTaskCn()),
                () -> assertEquals(1L, deptJob.getDeptTaskBoxSn()),
                () -> assertEquals("1", deptJob.getPrrtyRnk()),
                () -> assertEquals(101L, deptJob.getAtchFileSn()),
                () -> assertEquals(expectedVersion, deptJob.getVersion()));
        verifyNoInteractions(userRepository, eventPublisher);
    }

    @Test
    @DisplayName("관리자는 어느 부서의 업무 상세든 연다 (DIP I5)")
    void getDeptJob_adminAllowed() {
        authenticateAsAdmin();
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        mockToDtoDependencies();

        assertEquals(1L, deptJobService.getDeptJob(1L).getDeptTaskSn());
    }

    @Test
    @DisplayName("부서업무 상세 조회 실패 - 존재하지 않음")
    void getDeptJob_NotFound() {
        when(deptJobRepository.findById(99L)).thenReturn(Optional.empty());

        assertThrows(BusinessException.class, () -> deptJobService.getDeptJob(99L));
    }

    @Test
    @DisplayName("부서업무 생성 - PK 는 DB가 채번하고 클라이언트 값은 무시한다")
    void createDeptJob() {
        givenLockedMember("USR_TESTER", "DEPT1");
        givenBox(deptJobBox);
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskSn(999L); // 위조 시도: 신규 엔티티 생성에는 사용하지 않는다
        dto.setDeptTaskBoxSn(1L);
        dto.setDeptTaskNm("Test Job");

        DeptJob persisted = DeptJob.builder().deptTaskSn(2L).deptTaskNm("Test Job").build();
        when(deptJobRepository.save(any(DeptJob.class))).thenReturn(persisted);
        authenticateAs("tester", "USR_TESTER");

        Long result = deptJobService.createDeptJob(dto);

        ArgumentCaptor<DeptJob> captor = ArgumentCaptor.forClass(DeptJob.class);
        verify(deptJobRepository, times(1)).save(captor.capture());
        DeptJob saved = captor.getValue();

        assertNull(saved.getDeptTaskSn(), "INSERT 전 PK는 DB identity가 채우도록 비워야 한다");
        assertEquals(2L, result, "반환값은 DB가 생성한 PK 여야 한다");
    }

    @Test
    @DisplayName("부서업무 생성 - 담당자 미지정 시 등록자를 담당자로 둔다")
    void createDeptJob_defaultsPicToCreator() {
        givenActiveAssignee("USR_TESTER");
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("담당자 미지정 업무");

        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(inv -> inv.getArgument(0));
        authenticateAs("tester", "USR_TESTER");

        deptJobService.createDeptJob(dto);

        ArgumentCaptor<DeptJob> captor = ArgumentCaptor.forClass(DeptJob.class);
        verify(deptJobRepository).save(captor.capture());
        assertEquals("USR_TESTER", captor.getValue().getPicId());
    }

    @Test
    @DisplayName("부서업무 생성 - 담당자를 지정하면 그 값을 유지한다")
    void createDeptJob_keepsExplicitPic() {
        givenActiveAssignee("USR_OTHER");
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("담당자 지정 업무");
        dto.setPicId("USR_OTHER");

        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(inv -> inv.getArgument(0));
        authenticateAs("tester", "USR_TESTER");

        deptJobService.createDeptJob(dto);

        ArgumentCaptor<DeptJob> captor = ArgumentCaptor.forClass(DeptJob.class);
        verify(deptJobRepository).save(captor.capture());
        assertEquals("USR_OTHER", captor.getValue().getPicId());
    }

    @ParameterizedTest
    @ValueSource(strings = {"missing", "A", "D"})
    @DisplayName("존재하지 않거나 활성 상태가 아닌 신규 담당자는 저장·알림 전에 거부한다")
    void createDeptJob_rejectsUnavailableAssigneeBeforeSave(String state) {
        authenticateAs("creator", "CREATOR");
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("새 업무");
        dto.setPicId("ASSIGNEE");
        // 이전 구현은 사용자 조회를 하지 않는다. red에서도 저장 성공 경로가 끝나도록 fixture만 둔다.
        lenient().when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(invocation -> invocation.getArgument(0));
        lenient().when(userRepository.findByEsntlIdForUpdate("ASSIGNEE"))
                .thenReturn("missing".equals(state) ? Optional.empty() : Optional.of(User.builder()
                        .userId("assignee").pswd("x").esntlId("ASSIGNEE").userNm("담당자")
                        .userSttsCd(state).build()));

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(dto));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        verify(deptJobRepository, never()).save(any(DeptJob.class));
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("담당자를 생략해 등록자에게 배정할 때도 현재 DB의 사용 중 상태를 확인한다")
    void createDeptJob_rechecksDefaultAssigneesCurrentStatus() {
        authenticateAs("creator", "CREATOR");
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("새 업무");
        lenient().when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(invocation -> invocation.getArgument(0));
        lenient().when(userRepository.findByEsntlIdForUpdate("CREATOR"))
                .thenReturn(Optional.of(User.builder().userId("creator").pswd("x").esntlId("CREATOR")
                        .userNm("등록자").userSttsCd("D").build()));

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(dto));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        verify(deptJobRepository, never()).save(any(DeptJob.class));
        verifyNoInteractions(eventPublisher);
    }

    @ParameterizedTest
    @ValueSource(strings = {"missing", "A", "D"})
    @DisplayName("변경할 담당자가 없거나 비활성이면 업무 내용·담당자·알림이 바뀌지 않는다")
    void updateDeptJob_rejectsUnavailableNewAssigneeWithoutMutatingJob(String state) {
        authenticateAsAdmin();
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        lenient().when(userRepository.findByEsntlIdForUpdate("NEW_ASSIGNEE"))
                .thenReturn("missing".equals(state) ? Optional.empty() : Optional.of(User.builder()
                        .userId("new-assignee").pswd("x").esntlId("NEW_ASSIGNEE").userNm("새 담당자")
                        .userSttsCd(state).build()));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("바뀌면 안 되는 제목");
        dto.setDeptTaskCn("바뀌면 안 되는 내용");
        dto.setPicId("NEW_ASSIGNEE");
        dto.setVersion(0);

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, dto));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        assertEquals("USER1", deptJob.getPicId());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
        assertEquals("Content", deptJob.getDeptTaskCn());
        verifyNoInteractions(eventPublisher);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"  ", "USER1"})
    @DisplayName("기존 비활성 담당자를 그대로 두거나 생략한 본문 수정은 허용한다")
    void updateDeptJob_keepsInactiveAssigneeWhenUnchanged(String requestedPicId) {
        authenticateAsAdmin();
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        lenient().when(userRepository.findByEsntlId("USER1"))
                .thenReturn(Optional.of(User.builder().userId("inactive").pswd("x").esntlId("USER1")
                        .userNm("기존 담당자").userSttsCd("D").build()));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("정정된 제목");
        dto.setPicId(requestedPicId);
        dto.setVersion(0);

        assertDoesNotThrow(() -> deptJobService.updateDeptJob(1L, dto));

        assertEquals("USER1", deptJob.getPicId());
        assertEquals("정정된 제목", deptJob.getDeptTaskNm());
        verifyNoInteractions(userRepository, eventPublisher);
    }

    @Test
    @DisplayName("[DIP B5 F1] 다른 사람을 담당자로 두고 등록하면 그 사람에게 알리고, 스스로 맡으면 알리지 않는다")
    void createDeptJob_notifiesAssigneeButNotSelf() {
        givenActiveAssignee("USR_OTHER");
        givenActiveAssignee("USR_TESTER");
        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(inv -> inv.getArgument(0));
        authenticateAs("tester", "USR_TESTER");

        DeptJobDto other = new DeptJobDto();
        other.setDeptTaskNm("보고서 작성");
        other.setPicId("USR_OTHER");
        deptJobService.createDeptJob(other);

        ArgumentCaptor<Object> events = ArgumentCaptor.forClass(Object.class);
        verify(eventPublisher, times(1)).publishEvent(events.capture());
        var event = (nuri.foundation.core.event.NotificationRequestedEvent) events.getValue();
        assertEquals("USR_OTHER", event.receiverEsntlId());
        assertEquals("JOB_CHANGE", event.topic().code());
        assertEquals("업무가 배정되었습니다", event.title());
        assertEquals("보고서 작성", event.content());

        DeptJobDto self = new DeptJobDto();
        self.setDeptTaskNm("내 업무");
        deptJobService.createDeptJob(self);
        verify(eventPublisher, times(1)).publishEvent(any(Object.class));
    }

    @Test
    @DisplayName("[DIP B5 F1] 수정에서 담당자가 바뀔 때만 새 담당자에게 알린다")
    void updateDeptJob_notifiesOnlyWhenAssigneeChanges() {
        givenActiveAssignee("USR_A");
        givenActiveAssignee("USR_B");
        authenticateAsAdmin();
        DeptJob job = DeptJob.builder().deptTaskSn(7L).deptTaskNm("점검").picId("USR_A").build();
        org.springframework.test.util.ReflectionTestUtils.setField(job, "version", 0);
        when(deptJobRepository.findById(7L)).thenReturn(java.util.Optional.of(job));

        DeptJobDto same = new DeptJobDto();
        same.setDeptTaskNm("점검");
        same.setPicId("USR_A");
        same.setVersion(0);
        deptJobService.updateDeptJob(7L, same);
        verify(eventPublisher, never()).publishEvent(any(Object.class));

        DeptJobDto moved = new DeptJobDto();
        moved.setDeptTaskNm("점검");
        moved.setPicId("USR_B");
        moved.setVersion(0);
        deptJobService.updateDeptJob(7L, moved);
        ArgumentCaptor<Object> events = ArgumentCaptor.forClass(Object.class);
        verify(eventPublisher, times(2)).publishEvent(events.capture());
        var event = (nuri.foundation.core.event.NotificationRequestedEvent) events.getAllValues().get(0);
        assertEquals("USR_B", event.receiverEsntlId());
        var previous = (nuri.foundation.core.event.NotificationRequestedEvent) events.getAllValues().get(1);
        assertEquals("USR_A", previous.receiverEsntlId());
        assertEquals("JOB_CHANGE", previous.topic().code());
        assertEquals("/smart-toolkit/dept-job/7", event.linkUrl());
    }

    @Test
    @DisplayName("부서업무 생성 - 인증 정보가 없으면 저장하지 않는다")
    void createDeptJob_rejectsMissingAuthentication() {
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("인증 없는 업무");

        BusinessException error = assertThrows(BusinessException.class,
                () -> deptJobService.createDeptJob(dto));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verify(deptJobRepository, never()).save(any());
    }

    @Test
    @DisplayName("부서업무 생성 - 인증되지 않은 CustomUserDetails token은 actor로 신뢰하지 않는다")
    void createDeptJob_rejectsUnauthenticatedCustomPrincipal() {
        CustomUserDetails principal = nuri.business.support.AuthorizationTestPrincipal.principal("tester", "USR_TESTER", "USER");
        SecurityContextHolder.getContext().setAuthentication(
                UsernamePasswordAuthenticationToken.unauthenticated(principal, "N/A"));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("미인증 token 업무");

        BusinessException error = assertThrows(BusinessException.class,
                () -> deptJobService.createDeptJob(dto));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verify(deptJobRepository, never()).save(any());
    }

    @Test
    @DisplayName("부서업무 생성 - CustomUserDetails가 아닌 문자열 principal은 actor로 신뢰하지 않는다")
    void createDeptJob_rejectsStringPrincipal() {
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                "USR_STRING", "N/A", List.of(new SimpleGrantedAuthority("ROLE_USER"))));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("문자열 principal 업무");

        BusinessException error = assertThrows(BusinessException.class,
                () -> deptJobService.createDeptJob(dto));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verify(deptJobRepository, never()).save(any());
    }

    @Test
    @DisplayName("부서업무 생성 - 첨부는 저장 전에 연결 권한을 검증한다")
    void createDeptJob_checksAttachmentBeforeSave() {
        givenActiveAssignee("USR_TESTER");
        authenticateAs("tester", "USR_TESTER");
        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(inv -> inv.getArgument(0));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("첨부 업무");
        dto.setAtchFileSn(202L);

        deptJobService.createDeptJob(dto);

        InOrder order = inOrder(attachmentAssignmentPolicy, deptJobRepository);
        order.verify(attachmentAssignmentPolicy).assertAssignable(202L);
        order.verify(deptJobRepository).save(any(DeptJob.class));
    }

    @Test
    @DisplayName("부서업무 생성 - 연결 권한이 없는 첨부는 잠금·저장 없이 거부한다")
    void createDeptJob_rejectsUnattachableFile() {
        authenticateAs("tester", "USR_TESTER");
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(attachmentAssignmentPolicy).assertAssignable(202L);
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("타인 첨부 연결 시도");
        dto.setAtchFileSn(202L);

        BusinessException error = assertThrows(BusinessException.class,
                () -> deptJobService.createDeptJob(dto));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(userRepository, never()).findByEsntlIdForUpdate(any());
        verify(deptJobRepository, never()).save(any());
    }

    @Test
    @DisplayName("부서업무 생성 - 존재하지 않는 첨부는 잠금 없이 404로 거부한다")
    void createDeptJob_rejectsMissingFile() {
        authenticateAs("tester", "USR_TESTER");
        doThrow(new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND))
                .when(attachmentAssignmentPolicy).assertAssignable(404L);
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("없는 첨부 업무");
        dto.setAtchFileSn(404L);

        BusinessException error = assertThrows(BusinessException.class,
                () -> deptJobService.createDeptJob(dto));

        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, error.getErrorCode());
        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(userRepository, never()).findByEsntlIdForUpdate(any());
        verify(deptJobRepository, never()).save(any());
    }

    @Test
    @DisplayName("부서업무 수정 - 새 첨부 연결이 거부되면 잠금·변경 없이 기존 업무를 보존한다")
    void updateDeptJob_rejectsUnattachableReplacement() {
        authenticateAs("tester", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(attachmentAssignmentPolicy).assertAssignable(202L);
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("바뀌면 안 되는 제목");
        dto.setAtchFileSn(202L);
        dto.setVersion(0);

        assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, dto));

        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(userRepository, never()).findByEsntlIdForUpdate(any());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
        assertEquals(101L, deptJob.getAtchFileSn());
    }

    @Test
    @DisplayName("부서업무 수정 - 기존 첨부를 그대로 보내면 재연결 권한을 다시 요구하지 않는다")
    void updateDeptJob_keepsExistingAttachmentWithoutReauthorization() {
        authenticateAs("tester", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("기존 첨부 유지");
        dto.setVersion(0);
        dto.setAtchFileSn(101L);

        deptJobService.updateDeptJob(1L, dto);

        verifyNoInteractions(attachmentAssignmentPolicy);
        assertEquals(101L, deptJob.getAtchFileSn());
    }

    @Test
    @DisplayName("부서업무 수정")
    void updateDeptJob() {
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("Updated Job");
        dto.setDeptTaskBoxSn(1L);
        dto.setVersion(0);

        // 소유권 가드는 담당자(pic_id=esntlId) 기준이다. SecurityContext 가 없는 단위 테스트에서는
        // getCurrentEsntlId() 를 담당자 본인으로 세워 통과 경로를 재현한다.
        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId)
                    .thenReturn(Optional.of("USER1"));
            deptJobService.updateDeptJob(1L, dto);
        }

        assertEquals("Updated Job", deptJob.getDeptTaskNm());
        assertEquals(1L, deptJob.getDeptTaskBoxSn());
        verifyNoInteractions(deptJobBoxRepository);
    }

    @Test
    @DisplayName("부서업무 수정 - 담당자도 관리자도 아니면 403")
    void updateDeptJob_deniedForNonPic() {
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob)); // picId = USER1

        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("남의 업무 수정 시도");
        dto.setDeptTaskBoxSn(99L);
        dto.setVersion(0);

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId)
                    .thenReturn(Optional.of("USER_INTRUDER"));

            BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, dto));
            assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        }

        assertEquals("Test Job", deptJob.getDeptTaskNm(), "인가 실패 시 값이 바뀌면 안 된다");
        verifyNoInteractions(deptJobBoxRepository);
    }

    @Test
    @DisplayName("[회귀] 담당자가 비어 있는 업무는 등록자 기준으로 판정한다")
    void updateDeptJob_fallsBackToRegistrantWhenPicIsNull() {
        // pic_id 는 nullable 이다. 담당자 검사만 걸면 담당자 공석 행은 관리자 외 아무도 손댈 수 없는
        // 고아 데이터가 된다. 등록자 폴백이 그 경로를 살려 두는지 확인한다.
        DeptJob noPic = DeptJob.builder()
                .deptTaskSn(2L)
                .deptTaskNm("담당자 없는 업무")
                .build();
        noPic.setFrstRgtrId("creator-login");
        org.springframework.test.util.ReflectionTestUtils.setField(noPic, "version", 0);
        when(deptJobRepository.findById(2L)).thenReturn(Optional.of(noPic));
        authenticateAs("creator-login", "CREATOR_ESNTL");

        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("등록자가 수정");
        dto.setVersion(0);

        assertDoesNotThrow(() -> deptJobService.updateDeptJob(2L, dto));

        assertEquals("등록자가 수정", noPic.getDeptTaskNm());
        assertNull(noPic.getPicId());
        verifyNoInteractions(eventPublisher);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {" "})
    @DisplayName("담당자 공석 업무의 등록자가 아닌 사용자는 내용을 수정할 수 없다")
    void updateDeptJob_rejectsNonRegistrantWhenPicIsVacant(String vacantPicId) {
        DeptJob noPic = DeptJob.builder().deptTaskSn(2L).deptTaskBoxSn(1L)
                .deptTaskNm("원래 업무").deptTaskCn("원래 내용").picId(vacantPicId)
                .prrtyRnk("1").atchFileSn(101L).build();
        noPic.setFrstRgtrId("creator-login");
        org.springframework.test.util.ReflectionTestUtils.setField(noPic, "version", 0);
        when(deptJobRepository.findById(2L)).thenReturn(Optional.of(noPic));
        // 등록자 감사값과 같은 esntlId도 타인의 loginId를 등록자로 만들지 않는다.
        authenticateAs("another-login", "creator-login");
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("변경 시도");
        dto.setDeptTaskCn("변경 내용");
        dto.setVersion(0);
        dto.setAtchFileSn(202L);

        BusinessException error = assertThrows(BusinessException.class,
                () -> deptJobService.updateDeptJob(2L, dto));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        assertAll(
                () -> assertEquals("원래 업무", noPic.getDeptTaskNm()),
                () -> assertEquals("원래 내용", noPic.getDeptTaskCn()),
                () -> assertEquals(vacantPicId, noPic.getPicId()),
                () -> assertEquals(1L, noPic.getDeptTaskBoxSn()),
                () -> assertEquals("1", noPic.getPrrtyRnk()),
                () -> assertEquals(101L, noPic.getAtchFileSn()));
        verify(deptJobRepository, never()).save(any());
        verify(deptJobRepository, never()).delete(any());
        verifyNoInteractions(userRepository, attachmentAssignmentPolicy, eventPublisher);
    }

    @Test
    @DisplayName("[회귀] 수정 시 담당자를 보내지 않으면 기존 담당자를 유지한다")
    void updateDeptJob_keepsExistingPicWhenOmitted() {
        // update() 는 전달값을 그대로 덮어쓴다. 담당자 필드를 보내지 않는 폼이 저장하면
        // pic_id 가 null 로 지워져 담당자 본인이 되레 수정 권한을 잃는다.
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("담당자 미전송 수정");
        dto.setVersion(0);

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId)
                    .thenReturn(Optional.of("USER1"));
            deptJobService.updateDeptJob(1L, dto);
        }

        assertEquals("USER1", deptJob.getPicId(), "담당자를 보내지 않았다고 소유권이 지워지면 안 된다");
    }

    @Test
    @DisplayName("[2026-10-18] 읽은 뒤 다른 사람이 고친 업무(버전이 다름)를 저장하면 409 이고 아무것도 바꾸지 않는다")
    void updateDeptJob_rejectsStaleVersionWithoutMutatingJob() {
        authenticateAsAdmin();
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "version", 4);
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto stale = new DeptJobDto();
        stale.setDeptTaskNm("옛 화면의 제목");
        stale.setVersion(3);

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, stale));

        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, error.getErrorCode());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
        verifyNoInteractions(attachmentAssignmentPolicy, eventPublisher);
    }

    @Test
    @DisplayName("[2026-10-18] 버전 없이 보낸 업무 수정은 400 이다 — 덮어쓸지 판정할 근거가 없다")
    void updateDeptJob_requiresVersion() {
        authenticateAsAdmin();
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("버전 없음");

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, dto));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
    }

    @Test
    @DisplayName("[2026-10-18] 버전 대조는 인가 판정 뒤다 — 남의 업무에는 버전이 맞든 틀리든 403 이다(버전을 엿볼 수 없다)")
    void updateDeptJob_checksAuthorizationBeforeVersion() {
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob)); // picId = USER1
        DeptJobDto stale = new DeptJobDto();
        stale.setDeptTaskNm("남의 업무");
        stale.setVersion(99);

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("USER_INTRUDER"));
            BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, stale));
            assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        }
    }

    @Test
    @DisplayName("부서업무 삭제")
    void deleteDeptJob() {
        // 종전에는 deleteById 로 존재 확인도 소유권 검증도 없이 지웠다.
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId)
                    .thenReturn(Optional.of("USER1")); // 담당자 본인
            deptJobService.deleteDeptJob(1L, 0);
        }

        verify(deptJobRepository, times(1)).delete(deptJob);
    }

    @ParameterizedTest(name = "버전 {0}")
    @CsvSource(value = {"3, CONCURRENT_MODIFICATION", "NULL, INVALID_INPUT_VALUE"}, nullValues = "NULL")
    @DisplayName("부서업무 삭제 - 화면이 읽은 뒤 바뀐 업무와 버전 없는 요청은 지우지 않고 첨부도 건드리지 않는다")
    void deleteDeptJob_rejectsStaleOrMissingVersion(Integer version, CommonErrorCode expected) {
        authenticateAsAdmin();
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob)); // 지금 버전 0

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.deleteDeptJob(1L, version));

        assertEquals(expected, error.getErrorCode());
        verify(deptJobRepository, never()).delete(any(DeptJob.class));
        verifyNoInteractions(attachmentAssignmentPolicy);
    }

    @Test
    @DisplayName("부서업무 삭제 - 첨부가 있는 업무도 버전이 틀리면 저장소에서 지울 준비를 하기 전에 거절한다")
    void deleteDeptJob_checksVersionBeforePreparingAttachmentDiscard() {
        authenticateAsAdmin();
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob)); // 지금 버전 0
        org.springframework.test.util.ReflectionTestUtils.setField(attachmentAssignmentPolicy, "transactionManager",
                mock(org.springframework.transaction.PlatformTransactionManager.class));
        // 지울 첨부를 고르는 단계만 실행한다. 여기서 거절하지 않으면 저장소까지 간다.
        doAnswer(invocation -> invocation.<java.util.function.Supplier<Long>>getArgument(0).get())
                .when(attachmentAssignmentPolicy).runWithPreparedDiscard(any(), any());

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.deleteDeptJob(1L, 3));

        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, error.getErrorCode());
        verify(attachmentAssignmentPolicy).runWithPreparedDiscard(any(), any());
    }

    @Test
    @DisplayName("부서업무 삭제 - 담당자도 관리자도 아니면 403")
    void deleteDeptJob_deniedForNonPic() {
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob)); // picId = USER1

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentEsntlId)
                    .thenReturn(Optional.of("USER_INTRUDER"));

            // 버전이 틀려도 인가 실패가 먼저다 — 남의 업무가 바뀌었는지 엿볼 수 없다.
            BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.deleteDeptJob(1L, 99));
            assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        }

        verify(deptJobRepository, never()).delete(any(DeptJob.class));
    }

    @Test
    @DisplayName("부서업무 삭제 - 존재하지 않으면 404")
    void deleteDeptJob_NotFound() {
        when(deptJobRepository.findById(99L)).thenReturn(Optional.empty());

        assertThrows(BusinessException.class, () -> deptJobService.deleteDeptJob(99L, 0));
        verify(deptJobRepository, never()).delete(any(DeptJob.class));
    }

    @Test
    @DisplayName("[회귀] 업무함 미지정(null) 업무도 조회할 수 있다")
    void getDeptJob_withoutBox() {
        // 종전에는 toDto 가 nullable 컬럼(dept_task_box_sn, pic_id)에 required() 가드를 걸어,
        // 업무함을 지정하지 않은 업무가 하나라도 있으면 조회가 통째로 400 으로 떨어졌다.
        // 등록 폼에 업무함 선택 UI 가 없으므로 새 업무는 항상 이 상태다 —
        // 즉 데이터가 생기는 순간 조회가 깨지는 구조였다.
        DeptJob noBox = DeptJob.builder()
                .deptTaskSn(3L)
                .deptTaskNm("업무함 없는 업무")
                .build();
        when(deptJobRepository.findById(3L)).thenReturn(Optional.of(noBox));
        authenticateAsAdmin(); // 업무함·담당자가 없는 업무는 부서를 알 수 없어 관리자만 연다(DIP I5)

        DeptJobDto dto = assertDoesNotThrow(() -> deptJobService.getDeptJob(3L));

        assertEquals(3L, dto.getDeptTaskSn());
        assertNull(dto.getDeptTaskBoxNm());
        assertNull(dto.getPicNm());
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [2026-08-09 뮤테이션 보강] PIT 이 DeptJobService 에서 13개를 살려 보냈다.
    //   그중 7개가 getDeptJobList 의 조건 분기다.
    //
    //   ⚠ 왜 기존 테스트가 못 잡았나: 위 테스트들은 `any(Predicate.class)` 로 받고
    //   결과 건수만 본다. 그러면 서비스가 **어떤 조건을 만들었든** 목이 같은 Page 를
    //   돌려주므로 분기를 뒤집어도 통과한다.
    //   조건 생성을 검증하려면 **Predicate 를 캡처해 그 내용을 확인**해야 한다.
    // ─────────────────────────────────────────────────────────────────────────

    /** 서비스가 저장소에 넘긴 Predicate 를 붙잡는다 — 조건 생성의 유일한 관측 지점이다. */
    private Predicate capturePredicate(String deptId, Long boxSn, String cond, String keyword) {
        authenticateAsAdmin();
        Page<DeptJob> page = new PageImpl<>(Collections.emptyList(), PageRequest.of(0, 10), 0);
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class))).thenReturn(page);
        deptJobService.getDeptJobList(deptId, boxSn, cond, keyword, false, DeptJobListStatus.ALL, PageRequest.of(0, 10));
        ArgumentCaptor<Predicate> captor = ArgumentCaptor.forClass(Predicate.class);
        verify(deptJobRepository).findAll(captor.capture(), any(PageRequest.class));
        return captor.getValue();
    }

    @Test
    @DisplayName("검색조건 0 은 부서업무명에만 건다 (내용·담당자 아님)")
    void searchCondition0BindsTaskNameOnly() {
        String p = capturePredicate(null, 1L, "0", "KW").toString();
        assertTrue(p.contains("deptTaskNm"), "조건 0 은 deptTaskNm 에 걸려야 한다: " + p);
        assertFalse(p.contains("deptTaskCn"), "조건 0 인데 내용에 걸렸다: " + p);
        assertFalse(p.contains("picId"), "조건 0 인데 담당자에 걸렸다: " + p);
    }

    @Test
    @DisplayName("검색조건 1 은 부서업무내용에만 건다")
    void searchCondition1BindsTaskContentOnly() {
        String p = capturePredicate(null, 1L, "1", "KW").toString();
        assertTrue(p.contains("deptTaskCn"), "조건 1 은 deptTaskCn 에 걸려야 한다: " + p);
        assertFalse(p.contains("deptTaskNm"), "조건 1 인데 업무명에 걸렸다: " + p);
    }

    @Test
    @DisplayName("담당자 검색은 기존 고유 ID와 이름·로그인 ID 하위 질의를 ILIKE·이스케이프와 함께 쓴다")
    void assigneeSearchIncludesNameAndLoginIdSubquery() {
        BooleanBuilder predicate = assertInstanceOf(BooleanBuilder.class, capturePredicate(null, null, "2", "K%W_!"));
        Operation<?> search = assertInstanceOf(Operation.class, predicate.getValue());
        assertEquals(com.querydsl.core.types.Ops.OR, search.getOperator());
        var picId = nuri.business.domain.deptjob.QDeptJob.deptJob.picId;
        var expectedPic = com.querydsl.core.types.dsl.Expressions.booleanTemplate("{0} ilike {1} escape '!'", picId, "%K!%W!_!!%");
        assertEquals(expectedPic, search.getArg(0));
        Operation<?> match = assertInstanceOf(Operation.class, search.getArg(1));
        assertEquals(com.querydsl.core.types.Ops.IN, match.getOperator());
        assertEquals(picId, match.getArg(0));
        SubQueryExpression<?> users = assertInstanceOf(SubQueryExpression.class, match.getArg(1));
        var user = nuri.business.domain.user.entity.QUser.user;
        assertEquals(user.esntlId, users.getMetadata().getProjection());
        var expectedWhere = com.querydsl.core.types.dsl.Expressions.booleanTemplate("{0} ilike {1} escape '!'", user.userNm, "%K!%W!_!!%")
                .or(com.querydsl.core.types.dsl.Expressions.booleanTemplate("{0} ilike {1} escape '!'", user.userId, "%K!%W!_!!%"));
        assertEquals(expectedWhere, users.getMetadata().getWhere());
        verifyNoInteractions(userRepository);
    }

    @Test
    @DisplayName("키워드가 비면 어떤 검색조건도 걸지 않는다")
    void blankKeywordAddsNoSearchPredicate() {
        String p = capturePredicate(null, 1L, "0", "").toString();
        assertFalse(p.contains("deptTaskNm"), "빈 키워드인데 조건이 붙었다: " + p);
    }

    @Test
    @DisplayName("boxId 와 deptId 가 함께 있으면 소속 부서를 확인하고 부서 전체 박스 조회는 하지 않는다")
    void boxIdChecksMatchingDeptIdWithoutListingAllDeptBoxes() {
        when(deptJobBoxRepository.findDeptIdByBoxSn(1L)).thenReturn(List.of("DEPT1"));
        String p = capturePredicate("DEPT1", 1L, null, null).toString();
        assertTrue(p.contains("1"), "boxSn 조건이 걸려야 한다: " + p);
        verify(deptJobBoxRepository).findDeptIdByBoxSn(1L);
        verify(deptJobBoxRepository, never()).findByDeptId(anyString());
    }

    @Test
    @DisplayName("deptId 의 박스가 비면 빈 페이지로 닫는다 — 전체 노출을 막는 안전장치")
    void emptyBoxListReturnsEmptyPage() {
        authenticateAsAdmin();
        when(deptJobBoxRepository.findByDeptId("DEPT2")).thenReturn(Collections.emptyList());
        Page<DeptJobDto> result = deptJobService.getDeptJobList(
                "DEPT2", null, null, null, false, DeptJobListStatus.ALL, PageRequest.of(0, 10));

        assertTrue(result.isEmpty(), "박스 0건이면 빈 페이지로 닫아야 한다");
        verify(deptJobRepository, never()).findAll(any(Predicate.class), any(PageRequest.class));
    }

    @Test
    void createDeptJobReturnsNotFoundForMissingBoxBeforeSideEffects() {
        authenticateAs("actor", "USER1");
        DeptJobDto request = DeptJobDto.builder().deptTaskBoxSn(99L).deptTaskNm("새 업무")
                .atchFileSn(999L).build();

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(request));

        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, error.getErrorCode());
        verify(deptJobBoxRepository).findDeptIdByBoxSn(99L);
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verifyNoInteractions(deptJobRepository, eventPublisher);
        verify(attachmentAssignmentPolicy, never()).assertAssignable(any());
        verify(attachmentAssignmentPolicy, never()).releaseIfUnreferenced(any());
    }

    @Test
    void updateDeptJobReturnsNotFoundForMissingDestinationBoxWithoutMutating() {
        authenticateAs("actor", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto request = DeptJobDto.builder().deptTaskBoxSn(99L).deptTaskNm("변경")
                .atchFileSn(999L).version(0).build();

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, request));

        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, error.getErrorCode());
        assertEquals(1L, deptJob.getDeptTaskBoxSn());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
        verify(deptJobBoxRepository).findDeptIdByBoxSn(99L);
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verify(attachmentAssignmentPolicy, never()).assertAssignable(any());
        verify(attachmentAssignmentPolicy, never()).releaseIfUnreferenced(any());
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("일반 사용자가 타 부서 업무함에 등록하면 쓰기 잠금 없이 403 이고 저장·첨부·알림을 실행하지 않는다")
    void createDeptJob_rejectsOtherDepartmentBoxForNonAdmin() {
        authenticateAs("actor", "USR_DEPT1");
        when(deptJobBoxRepository.findDeptIdByBoxSn(2L)).thenReturn(Collections.singletonList("DEPT2"));
        when(deptJobBoxRepository.findUserDeptId("USR_DEPT1")).thenReturn(Optional.of("DEPT1"));
        DeptJobDto request = DeptJobDto.builder().deptTaskBoxSn(2L).deptTaskNm("타부서 침투").atchFileSn(999L).build();

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(request));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(userRepository, never()).findByEsntlIdForUpdate(any());
        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verifyNoInteractions(deptJobRepository, eventPublisher);
        verify(attachmentAssignmentPolicy, never()).assertAssignable(any());
        verify(attachmentAssignmentPolicy, never()).releaseIfUnreferenced(any());
    }

    @Test
    @DisplayName("일반 사용자가 부서 미지정 업무함에 등록하면 쓰기 잠금 없이 403 이다")
    void createDeptJob_rejectsUnassignedDepartmentBoxForNonAdmin() {
        authenticateAs("actor", "USR_DEPT1");
        when(deptJobBoxRepository.findDeptIdByBoxSn(3L)).thenReturn(Collections.singletonList(null));
        when(deptJobBoxRepository.findUserDeptId("USR_DEPT1")).thenReturn(Optional.of("DEPT1"));
        DeptJobDto request = DeptJobDto.builder().deptTaskBoxSn(3L).deptTaskNm("공통함 지정").build();

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(request));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(userRepository, never()).findByEsntlIdForUpdate(any());
        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verifyNoInteractions(deptJobRepository, eventPublisher);
    }

    @Test
    @DisplayName("부서 미배정 사용자는 업무함 지정 등록은 잠금 없이 403 이지만 업무함 미지정 등록은 허용된다")
    void createDeptJob_userWithoutDepartmentOnlyCreatesUnboxedJob() {
        authenticateAs("actor", "USR_NODEPT");
        when(deptJobBoxRepository.findDeptIdByBoxSn(1L)).thenReturn(Collections.singletonList("DEPT1"));
        when(deptJobBoxRepository.findUserDeptId("USR_NODEPT")).thenReturn(Optional.empty());
        givenActiveMember("USR_NODEPT", null);

        BusinessException denied = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(
                DeptJobDto.builder().deptTaskBoxSn(1L).deptTaskNm("부서함 지정 시도").build()));
        assertEquals(CommonErrorCode.ACCESS_DENIED, denied.getErrorCode());
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(userRepository, never()).findByEsntlIdForUpdate(any());
        verifyNoInteractions(deptJobRepository);

        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(inv -> inv.getArgument(0));
        assertDoesNotThrow(() -> deptJobService.createDeptJob(
                DeptJobDto.builder().deptTaskNm("업무함 미지정 등록").build()));
        verify(deptJobRepository, times(1)).save(any(DeptJob.class));
    }

    @Test
    @DisplayName("전체 수정 권한자는 타 부서 및 부서 미지정 업무함으로 등록·이동할 수 있다")
    void createAndUpdateDeptJob_adminCanAssignAnyBox() {
        authenticateAsAdmin();
        givenActiveMember("ESNTL_ADMIN", "DEPT_ADMIN");
        DeptJobBox otherBox = DeptJobBox.builder().deptTaskBoxSn(2L).deptTaskBoxNm("타부서함").deptId("DEPT2").build();
        DeptJobBox unboxedDept = DeptJobBox.builder().deptTaskBoxSn(3L).deptTaskBoxNm("공통함").deptId(null).build();
        givenBox(otherBox);
        givenBox(unboxedDept);
        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(inv -> inv.getArgument(0));
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        assertDoesNotThrow(() -> deptJobService.createDeptJob(
                DeptJobDto.builder().deptTaskBoxSn(2L).deptTaskNm("관리자 등록").build()));
        assertDoesNotThrow(() -> deptJobService.updateDeptJob(1L,
                DeptJobDto.builder().deptTaskBoxSn(3L).deptTaskNm("관리자 이동").version(0).build()));
        assertEquals(3L, deptJob.getDeptTaskBoxSn());
    }

    @Test
    @DisplayName("이미 타 부서 업무함에 있는 기존 업무의 본문 수정(업무함 불변)과 미지정 해제는 허용된다")
    void updateDeptJob_allowsKeepingLegacyBoxAndClearingBoxForPic() {
        authenticateAs("actor", "USER1");
        DeptJob legacy = DeptJob.builder().deptTaskSn(10L).deptTaskBoxSn(2L).deptTaskNm("기존 업무")
                .deptTaskCn("내용").picId("USER1").prrtyRnk("2").build();
        org.springframework.test.util.ReflectionTestUtils.setField(legacy, "version", 0);
        when(deptJobRepository.findById(10L)).thenReturn(Optional.of(legacy));

        assertDoesNotThrow(() -> deptJobService.updateDeptJob(10L,
                DeptJobDto.builder().deptTaskBoxSn(2L).deptTaskNm("제목만 수정").version(0).build()));
        assertEquals(2L, legacy.getDeptTaskBoxSn());

        assertDoesNotThrow(() -> deptJobService.updateDeptJob(10L,
                DeptJobDto.builder().deptTaskBoxSn(null).deptTaskNm("업무함 해제").version(0).build()));
        assertNull(legacy.getDeptTaskBoxSn());
        verifyNoInteractions(deptJobBoxRepository);
    }

    @Test
    @DisplayName("일반 사용자가 기존 업무를 타 부서 업무함으로 이동하려 하면 쓰기 잠금 없이 403 이고 상태를 바꾸지 않는다")
    void updateDeptJob_rejectsMovingToOtherDepartmentBoxForNonAdmin() {
        authenticateAs("actor", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        when(deptJobBoxRepository.findDeptIdByBoxSn(2L)).thenReturn(Collections.singletonList("DEPT2"));
        when(deptJobBoxRepository.findUserDeptId("USER1")).thenReturn(Optional.of("DEPT1"));

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L,
                DeptJobDto.builder().deptTaskBoxSn(2L).deptTaskNm("변경 시도").atchFileSn(999L).version(0).build()));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        assertEquals(1L, deptJob.getDeptTaskBoxSn());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
        verify(deptJobBoxRepository, never()).findByIdForUpdate(any());
        verify(userRepository, never()).findByEsntlIdForUpdate(any());
        verify(attachmentAssignmentPolicy, never()).lockMastersInOrder(any());
        verify(attachmentAssignmentPolicy, never()).assertAssignable(any());
        verify(attachmentAssignmentPolicy, never()).releaseIfUnreferenced(any());
        verifyNoInteractions(eventPublisher);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", " ", "01", "1.0", "+1", "4", "1\n", "1\r\n"})
    void invalidPriorityCannotCreateOrAssignAttachments(String priority) {
        authenticateAs("actor", "USER1");
        DeptJobDto request = DeptJobDto.builder().deptTaskNm("새 업무").prrtyRnk(priority)
                .picId("USER2").atchFileSn(999L).build();

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(request));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        verifyNoInteractions(deptJobRepository, userRepository, attachmentAssignmentPolicy, eventPublisher);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", " ", "01", "1.0", "+1", "4", "1\n", "1\r\n"})
    void invalidPriorityCannotChangeAnExistingJobOrSendNotifications(String priority) {
        authenticateAs("actor", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto request = DeptJobDto.builder().deptTaskBoxSn(2L).deptTaskNm("변경")
                .deptTaskCn("변경된 내용").picId("USER2").prrtyRnk(priority).atchFileSn(999L).version(0).build();

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L, request));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
        assertEquals("Content", deptJob.getDeptTaskCn());
        assertEquals(1L, deptJob.getDeptTaskBoxSn());
        assertEquals("USER1", deptJob.getPicId());
        assertEquals("1", deptJob.getPrrtyRnk());
        assertEquals(101L, deptJob.getAtchFileSn());
        assertEquals(0, deptJob.getVersion());
        verify(deptJobRepository, never()).save(any());
        verifyNoInteractions(userRepository, attachmentAssignmentPolicy, eventPublisher);
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.NullSource
    @ValueSource(strings = {"1", "2", "3"})
    void validPriorityAndNullArePersistedWithoutADefault(String priority) {
        authenticateAs("actor", "USER1");
        givenActiveAssignee("USER1");
        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(invocation -> invocation.getArgument(0));
        DeptJobDto request = DeptJobDto.builder().deptTaskNm("업무").prrtyRnk(priority).version(0).build();

        deptJobService.createDeptJob(request);

        var saved = ArgumentCaptor.forClass(DeptJob.class);
        verify(deptJobRepository).save(saved.capture());
        assertEquals(priority, saved.getValue().getPrrtyRnk());
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto updateKeepingAttachment = DeptJobDto.builder().deptTaskNm("업무").prrtyRnk(priority).atchFileSn(101L).version(0).build();
        deptJobService.updateDeptJob(1L, updateKeepingAttachment);
        assertEquals(priority, deptJob.getPrrtyRnk(), "null 수정은 기존 우선순위를 지우며 기본값으로 보정하지 않는다");
        verifyNoInteractions(attachmentAssignmentPolicy, eventPublisher);
    }

    @Test
    @DisplayName("[Top 4] 부서업무 수정·삭제 — 첨부 교체·제거·삭제 시 flush 뒤 이전 첨부를 수거하고 미첨부는 수거하지 않는다")
    void updateAndDeleteDeptJob_releasesReplacedClearedAndDeletedAttachments() {
        authenticateAs("tester", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        DeptJobDto replaceDto = new DeptJobDto();
        replaceDto.setDeptTaskNm("첨부 교체");
        replaceDto.setAtchFileSn(202L);
        replaceDto.setVersion(0);
        deptJobService.updateDeptJob(1L, replaceDto);

        InOrder replaceOrder = inOrder(attachmentAssignmentPolicy, deptJobRepository);
        replaceOrder.verify(attachmentAssignmentPolicy).assertAssignable(202L);
        replaceOrder.verify(deptJobRepository).flush();
        replaceOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(101L);

        clearInvocations(attachmentAssignmentPolicy, deptJobRepository);
        DeptJobDto clearDto = new DeptJobDto();
        clearDto.setDeptTaskNm("첨부 비우기");
        clearDto.setAtchFileSn(null);
        clearDto.setVersion(0);
        deptJobService.updateDeptJob(1L, clearDto);

        InOrder clearOrder = inOrder(attachmentAssignmentPolicy, deptJobRepository);
        clearOrder.verify(deptJobRepository).flush();
        clearOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(202L);
        verify(attachmentAssignmentPolicy, never()).assertAssignable(anyLong());

        clearInvocations(attachmentAssignmentPolicy, deptJobRepository);
        deptJobService.deleteDeptJob(1L, 0);
        verify(deptJobRepository).delete(deptJob);
        verifyNoInteractions(attachmentAssignmentPolicy);

        DeptJob withFile = DeptJob.builder().deptTaskSn(9L).deptTaskBoxSn(1L).deptTaskNm("파일업무").picId("USER1").atchFileSn(303L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(withFile, "version", 2);
        when(deptJobRepository.findById(9L)).thenReturn(Optional.of(withFile));
        deptJobService.deleteDeptJob(9L, 2);
        InOrder deleteOrder = inOrder(attachmentAssignmentPolicy, deptJobRepository);
        deleteOrder.verify(attachmentAssignmentPolicy).lockForRelease(303L);
        deleteOrder.verify(deptJobRepository).delete(withFile);
        deleteOrder.verify(deptJobRepository).flush();
        deleteOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(303L);
    }

    @Test
    void invalidPriorityDoesNotBypassTheExistingOwnerCheck() {
        authenticateAs("other", "OTHER");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        BusinessException error = assertThrows(BusinessException.class, () -> deptJobService.updateDeptJob(1L,
                DeptJobDto.builder().prrtyRnk("4").version(0).build()));

        assertEquals(CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        assertEquals("1", deptJob.getPrrtyRnk());
        verifyNoInteractions(attachmentAssignmentPolicy, eventPublisher);
    }

    @Test
    void legacyPriorityRemainsReadableAndDoesNotBlockAssigneeOnlyChange() {
        authenticateAs("actor", "USER1");
        deptJob.update(1L, "Test Job", "Content", "USER1", "01", 101L);
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        mockToDtoDependencies();

        assertEquals("01", deptJobService.getDeptJob(1L).getPrrtyRnk());

        givenActiveAssignee("USER1");
        givenActiveAssignee("USER2");
        deptJobService.reassignDeptJob(1L, "USER2", 0);
        assertEquals("USER2", deptJob.getPicId());
        assertEquals("01", deptJob.getPrrtyRnk());
    }

    @Test
    @DisplayName("다른 담당자에게 업무를 등록할 때는 업무함 잠금 뒤 등록자·담당자 행을 esntlId 오름차순으로 잠근다")
    void createDeptJob_locksDistinctAssigneeAndCreatorInAscendingEsntlIdOrder() {
        authenticateAs("creator", "USR_B");
        givenLockedMember("USR_B", "DEPT1");
        givenLockedMember("USR_A", "DEPT2");
        givenBox(deptJobBox);
        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(inv -> {
            DeptJob item = inv.getArgument(0);
            return DeptJob.builder().deptTaskSn(11L).deptTaskBoxSn(item.getDeptTaskBoxSn())
                    .deptTaskNm(item.getDeptTaskNm()).picId(item.getPicId()).build();
        });

        deptJobService.createDeptJob(DeptJobDto.builder()
                .deptTaskBoxSn(1L)
                .deptTaskNm("교착 방지 등록")
                .picId("USR_A")
                .build());

        InOrder order = inOrder(deptJobBoxRepository, userRepository, deptJobRepository);
        order.verify(deptJobBoxRepository).findByIdForUpdate(1L);
        order.verify(userRepository).findByEsntlIdForUpdate("USR_A");
        order.verify(userRepository).findByEsntlIdForUpdate("USR_B");
        order.verify(deptJobRepository).save(any(DeptJob.class));
        verify(userRepository, never()).findByEsntlId(anyString());
    }

    @Test
    @DisplayName("업무함과 담당자를 함께 바꿀 때도 업무함 잠금 뒤 관련 사용자 행을 esntlId 오름차순으로 잠근다")
    void updateDeptJob_locksDistinctNewAssigneeAndActorInAscendingEsntlIdOrder() {
        authenticateAs("actor", "USR_B");
        DeptJob owned = DeptJob.builder().deptTaskSn(12L).deptTaskBoxSn(1L).deptTaskNm("기존")
                .picId("USR_B").build();
        org.springframework.test.util.ReflectionTestUtils.setField(owned, "version", 0);
        when(deptJobRepository.findById(12L)).thenReturn(Optional.of(owned));
        DeptJobBox targetBox = DeptJobBox.builder().deptTaskBoxSn(2L).deptTaskBoxNm("우리부서2").deptId("DEPT1").build();
        givenBox(targetBox);
        givenLockedMember("USR_A", "DEPT1");
        givenLockedMember("USR_B", "DEPT1");

        deptJobService.updateDeptJob(12L, DeptJobDto.builder()
                .deptTaskBoxSn(2L)
                .deptTaskNm("이동 및 배정")
                .picId("USR_A")
                .version(0)
                .build());

        InOrder order = inOrder(deptJobBoxRepository, userRepository);
        order.verify(deptJobBoxRepository).findByIdForUpdate(2L);
        order.verify(userRepository).findByEsntlIdForUpdate("USR_A");
        order.verify(userRepository).findByEsntlIdForUpdate("USR_B");
        verify(userRepository, never()).findByEsntlId(anyString());
    }

    @Test
    @DisplayName("업무함을 유지한 채 담당자를 바꾸고 첨부를 해제할 때도 flush 전에 관련 사용자 행을 esntlId 오름차순으로 잠근다")
    void updateDeptJob_sameBoxAssigneeChangeWithAttachmentRelease_locksUsersInAscendingOrderBeforeFlush() {
        authenticateAs("actor", "USR_B");
        DeptJob owned = DeptJob.builder().deptTaskSn(13L).deptTaskBoxSn(1L).deptTaskNm("기존")
                .picId("USR_B").atchFileSn(101L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(owned, "version", 0);
        when(deptJobRepository.findById(13L)).thenReturn(Optional.of(owned));
        givenLockedMember("USR_A", "DEPT1");
        givenLockedMember("USR_B", "DEPT1");

        deptJobService.updateDeptJob(13L, DeptJobDto.builder()
                .deptTaskBoxSn(1L)
                .deptTaskNm("첨부 해제 및 인계")
                .picId("USR_A")
                .atchFileSn(null)
                .version(0)
                .build());

        verifyNoInteractions(deptJobBoxRepository);
        InOrder order = inOrder(userRepository, deptJobRepository, attachmentAssignmentPolicy);
        order.verify(attachmentAssignmentPolicy).lockMastersInOrder(101L, null);
        order.verify(userRepository).findByEsntlIdForUpdate("USR_A");
        order.verify(userRepository).findByEsntlIdForUpdate("USR_B");
        order.verify(deptJobRepository).flush();
        order.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(101L);
        verify(userRepository, never()).findByEsntlId(anyString());
    }

    @Test
    @DisplayName("담당자 재지정(reassign)도 이전·새 담당자 행을 esntlId 오름차순으로 잠근다")
    void reassignDeptJob_locksPreviousAndNewAssigneeInAscendingEsntlIdOrder() {
        authenticateAs("actor", "USR_B");
        DeptJob owned = DeptJob.builder().deptTaskSn(14L).deptTaskBoxSn(1L).deptTaskNm("재지정")
                .picId("USR_B").build();
        org.springframework.test.util.ReflectionTestUtils.setField(owned, "version", 0);
        when(deptJobRepository.findById(14L)).thenReturn(Optional.of(owned));
        givenLockedMember("USR_A", "DEPT1");
        givenLockedMember("USR_B", "DEPT1");

        deptJobService.reassignDeptJob(14L, "USR_A", 0);

        InOrder order = inOrder(userRepository);
        order.verify(userRepository).findByEsntlIdForUpdate("USR_A");
        order.verify(userRepository).findByEsntlIdForUpdate("USR_B");
        verify(userRepository, never()).findByEsntlId(anyString());
    }

    @Test
    @DisplayName("첨부 교체 시 이전·신규 FileMaster 를 함께 오름차순으로 먼저 잠근 뒤 검증·해제한다")
    void updateDeptJob_attachmentSwap_locksPreviousAndNextMastersBeforeAssignAndRelease() {
        authenticateAs("actor", "USER1");
        DeptJob withOlderFile = DeptJob.builder().deptTaskSn(15L).deptTaskBoxSn(1L).deptTaskNm("첨부 교체 대상")
                .picId("USER1").atchFileSn(202L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(withOlderFile, "version", 0);
        when(deptJobRepository.findById(15L)).thenReturn(Optional.of(withOlderFile));

        deptJobService.updateDeptJob(15L, DeptJobDto.builder()
                .deptTaskBoxSn(1L)
                .deptTaskNm("첨부 역교체")
                .picId("USER1")
                .atchFileSn(101L)
                .version(0)
                .build());

        InOrder order = inOrder(attachmentAssignmentPolicy, deptJobRepository);
        order.verify(attachmentAssignmentPolicy).assertAssignable(101L);
        order.verify(attachmentAssignmentPolicy).lockMastersInOrder(202L, 101L);
        order.verify(attachmentAssignmentPolicy).assertLockedAssignable(101L);
        order.verify(deptJobRepository).flush();
        order.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(202L);
    }

    @Test
    @DisplayName("선검사를 통과했더라도 잠금 후 TOCTOU 재검증에서 부서 변경·삭제·첨부 삭제가 발견되면 거부한다")
    void createDeptJob_rechecksBoxAndAttachmentUnderLockAgainstToctou() {
        authenticateAs("creator", "USR_DEPT1");
        givenLockedMember("USR_DEPT1", "DEPT1");

        // 1) 선검사(DEPT1) 통과 뒤 잠금 시점에 업무함이 DEPT2로 이동한 경우 → 403
        when(deptJobBoxRepository.findDeptIdByBoxSn(1L)).thenReturn(Collections.singletonList("DEPT1"));
        when(deptJobBoxRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(
                DeptJobBox.builder().deptTaskBoxSn(1L).deptTaskBoxNm("이동함").deptId("DEPT2").build()));
        BusinessException moved = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(
                DeptJobDto.builder().deptTaskBoxSn(1L).deptTaskNm("TOCTOU 부서이동").build()));
        assertEquals(CommonErrorCode.ACCESS_DENIED, moved.getErrorCode());

        // 2) 선검사 통과 뒤 잠금 시점에 업무함이 삭제된 경우 → 404
        when(deptJobBoxRepository.findByIdForUpdate(1L)).thenReturn(Optional.empty());
        BusinessException deletedBox = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(
                DeptJobDto.builder().deptTaskBoxSn(1L).deptTaskNm("TOCTOU 삭제").build()));
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, deletedBox.getErrorCode());

        // 3) 선검사(assertAssignable) 통과 뒤 잠금 구간 재검증(assertLockedAssignable)에서 첨부가 삭제된 경우 → 404
        doThrow(new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND))
                .when(attachmentAssignmentPolicy).assertLockedAssignable(202L);
        BusinessException deletedFile = assertThrows(BusinessException.class, () -> deptJobService.createDeptJob(
                DeptJobDto.builder().deptTaskNm("TOCTOU 첨부삭제").atchFileSn(202L).build()));
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, deletedFile.getErrorCode());
        verify(deptJobRepository, never()).save(any());
    }

    // ─── 상태·마감일 ───

    private static final java.time.format.DateTimeFormatter YMD = java.time.format.DateTimeFormatter.BASIC_ISO_DATE;

    /** 등록자 로그인 ID 를 그 사람의 내부 번호로 바꿔 주는 계정. */
    private void givenRegistrar(String loginId, String esntlId) {
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "frstRgtrId", loginId);
        lenient().when(userRepository.findEsntlIdByUserId(loginId)).thenReturn(Optional.of(esntlId));
    }

    private List<nuri.foundation.core.event.NotificationRequestedEvent> notices() {
        ArgumentCaptor<Object> events = ArgumentCaptor.forClass(Object.class);
        verify(eventPublisher, atLeast(0)).publishEvent(events.capture());
        List<nuri.foundation.core.event.NotificationRequestedEvent> sent = events.getAllValues().stream()
                .map(nuri.foundation.core.event.NotificationRequestedEvent.class::cast).toList();
        org.assertj.core.api.Assertions.assertThat(sent).allSatisfy(notice -> assertEquals("JOB_CHANGE", notice.topic().code()));
        return sent;
    }

    private DeptJobDto unchangedRequest() {
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskBoxSn(1L);
        dto.setDeptTaskNm("Test Job");
        dto.setDeptTaskCn("Content");
        dto.setPrrtyRnk("1");
        dto.setAtchFileSn(101L);
        dto.setVersion(0);
        return dto;
    }

    @Test
    @DisplayName("담당자가 완료하면 완료일시를 남기고 등록자에게 알리며, 되돌리면 완료일시를 비우고 다시 알린다")
    void changeStatus_completesAndReopens() {
        authenticateAs("user1", "USER1");
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        givenActiveAssignee("ESNTL_REGISTRAR");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        deptJobService.changeDeptJobStatus(1L, "DONE", 0);
        assertEquals("DONE", deptJob.getDeptTaskSttsCd());
        assertNotNull(deptJob.getCmptnDt());

        deptJobService.changeDeptJobStatus(1L, "DOING", 0);
        assertEquals("DOING", deptJob.getDeptTaskSttsCd());
        assertNull(deptJob.getCmptnDt());

        org.assertj.core.api.Assertions.assertThat(notices())
                .extracting(event -> event.receiverEsntlId() + "|" + event.title())
                .containsExactly("ESNTL_REGISTRAR|업무가 완료되었습니다", "ESNTL_REGISTRAR|업무 완료가 취소되었습니다");
    }

    @Test
    @DisplayName("할 일과 진행 중 사이의 변경, 같은 상태로의 변경은 알리지 않는다")
    void changeStatus_quietTransitions() {
        authenticateAs("user1", "USER1");
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        deptJobService.changeDeptJobStatus(1L, "DOING", 0);
        deptJobService.changeDeptJobStatus(1L, "DOING", 0);
        assertEquals("DOING", deptJob.getDeptTaskSttsCd());
        deptJobService.changeDeptJobStatus(1L, "TODO", 0);

        assertEquals("TODO", deptJob.getDeptTaskSttsCd());
        assertNull(deptJob.getCmptnDt());
        verifyNoInteractions(userRepository, eventPublisher);
    }

    @Test
    @DisplayName("이미 완료한 업무를 다시 완료하면 처음 완료일시를 그대로 둔다")
    void changeStatus_sameDoneKeepsCompletedAt() {
        authenticateAs("user1", "USER1");
        java.time.LocalDateTime completedAt = java.time.LocalDateTime.of(2026, 12, 1, 9, 0);
        deptJob.changeStatus("DONE", completedAt);
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        deptJobService.changeDeptJobStatus(1L, "DONE", 0);

        assertEquals(completedAt, deptJob.getCmptnDt());
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("전체 수정 권한자가 완료하면 등록자와 담당자 모두에게 알리고, 사용 중이 아닌 계정과 없는 등록자는 뺀다")
    void changeStatus_adminNotifiesBothActivePeople() {
        authenticateAsAdmin();
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        givenActiveAssignee("USER1");
        when(userRepository.findByEsntlIdForUpdate("ESNTL_REGISTRAR")).thenReturn(Optional.of(User.builder()
                .userId("registrar").pswd("x").esntlId("ESNTL_REGISTRAR").userNm("등록자").userSttsCd("P").build()));
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        deptJobService.changeDeptJobStatus(1L, "DONE", 0);
        org.assertj.core.api.Assertions.assertThat(notices())
                .extracting(nuri.foundation.core.event.NotificationRequestedEvent::receiverEsntlId)
                .containsExactlyInAnyOrder("ESNTL_REGISTRAR", "USER1");
        // 계정 삭제와 같은 순서(내부 번호 오름차순)로 잠근 뒤 바꾼다.
        InOrder order = inOrder(userRepository);
        order.verify(userRepository).findByEsntlIdForUpdate("ESNTL_REGISTRAR");
        order.verify(userRepository).findByEsntlIdForUpdate("USER1");

        clearInvocations(eventPublisher);
        when(userRepository.findByEsntlIdForUpdate("ESNTL_REGISTRAR")).thenReturn(Optional.of(User.builder()
                .userId("registrar").pswd("x").esntlId("ESNTL_REGISTRAR").userNm("등록자").userSttsCd("D").build()));
        when(userRepository.findByEsntlIdForUpdate("USER1")).thenReturn(Optional.empty());
        deptJobService.changeDeptJobStatus(1L, "TODO", 0);
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("등록자가 곧 담당자면 한 번만 알리고, 스스로 완료하면 알리지 않는다")
    void changeStatus_samePersonOnceAndNeverSelf() {
        givenRegistrar("user1", "USER1");
        givenActiveAssignee("USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        authenticateAsAdmin();
        deptJobService.changeDeptJobStatus(1L, "DONE", 0);
        assertEquals(1, notices().size());

        clearInvocations(eventPublisher);
        authenticateAs("user1", "USER1");
        deptJobService.changeDeptJobStatus(1L, "TODO", 0);
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("담당자가 비어 있으면 등록자가 상태를 바꾼다")
    void changeStatus_registrarOfVacantJob() {
        authenticateAs("registrar", "ESNTL_REGISTRAR");
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        deptJob.reassign(null);
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        deptJobService.changeDeptJobStatus(1L, "DONE", 0);

        assertTrue(deptJob.isDone());
        verifyNoInteractions(eventPublisher);
    }

    @ParameterizedTest
    @ValueSource(strings = {"registrar", "colleague"})
    @DisplayName("남에게 맡긴 등록자와 같은 부서 사람은 업무를 열 수 있어도 상태는 바꿀 수 없다")
    void changeStatus_deniedForRegistrarAndColleague(String loginId) {
        String esntlId = "ESNTL_" + loginId.toUpperCase();
        authenticateAs(loginId, esntlId);
        org.springframework.test.util.ReflectionTestUtils.setField(deptJob, "frstRgtrId", "registrar");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        if ("colleague".equals(loginId)) {
            givenMemberOf(esntlId, "DEPT1");
            when(deptJobBoxRepository.findById(1L)).thenReturn(Optional.of(deptJobBox));
        }
        mockToDtoDependencies();
        assertEquals(1L, deptJobService.getDeptJob(1L).getDeptTaskSn());

        // 버전이 틀려도 인가를 먼저 본다.
        for (int version : new int[] {0, 9}) {
            assertEquals(CommonErrorCode.ACCESS_DENIED, assertThrows(BusinessException.class,
                    () -> deptJobService.changeDeptJobStatus(1L, "DONE", version)).getErrorCode());
        }
        assertEquals("TODO", deptJob.getDeptTaskSttsCd());
    }

    @Test
    @DisplayName("업무 조회 권한을 회수한 등록자에게는 완료와 마감일 변경을 알리지 않는다")
    void receiverWithoutReadPermissionIsNotNotified() {
        authenticateAs("user1", "USER1");
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        givenActiveAssignee("ESNTL_REGISTRAR");
        when(userRepository.findActiveEsntlIdsHoldingPermissionAmong(eq("DEPT_JOB_READ"), anyCollection()))
                .thenReturn(List.of());
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto deadline = unchangedRequest();
        deadline.setDdlnYmd("20270105");

        deptJobService.updateDeptJob(1L, deadline);
        deptJobService.changeDeptJobStatus(1L, "DONE", 0);

        assertEquals("20270105", deptJob.getDdlnYmd());
        assertTrue(deptJob.isDone());
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("옛 버전은 409, 빠진 버전과 모르는 상태는 400 이고 아무것도 바꾸지 않는다")
    void changeStatus_rejectsStaleVersionAndUnknownCode() {
        authenticateAs("user1", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, assertThrows(BusinessException.class,
                () -> deptJobService.changeDeptJobStatus(1L, "DONE", 9)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, assertThrows(BusinessException.class,
                () -> deptJobService.changeDeptJobStatus(1L, "DONE", null)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, assertThrows(BusinessException.class,
                () -> deptJobService.changeDeptJobStatus(1L, "HOLD", 0)).getErrorCode());
        assertEquals("TODO", deptJob.getDeptTaskSttsCd());
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("마감일은 보내지 않으면 유지하고 빈 문자열이면 지우며, 바뀔 때만 등록자에게 알린다")
    void updateDeptJob_deadlineKeepClearAndSet() {
        authenticateAs("user1", "USER1");
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        givenActiveAssignee("ESNTL_REGISTRAR");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));

        DeptJobDto set = unchangedRequest();
        set.setDdlnYmd("20270105");
        deptJobService.updateDeptJob(1L, set);
        assertEquals("20270105", deptJob.getDdlnYmd());

        deptJobService.updateDeptJob(1L, unchangedRequest());
        assertEquals("20270105", deptJob.getDdlnYmd());

        DeptJobDto clear = unchangedRequest();
        clear.setDdlnYmd("");
        deptJobService.updateDeptJob(1L, clear);
        assertNull(deptJob.getDdlnYmd());

        org.assertj.core.api.Assertions.assertThat(notices())
                .extracting(event -> event.receiverEsntlId() + "|" + event.title() + "|" + event.content())
                .containsExactly("ESNTL_REGISTRAR|업무 마감일이 변경되었습니다|Test Job (마감일 2027-01-05)",
                        "ESNTL_REGISTRAR|업무 마감일이 삭제되었습니다|Test Job");
    }

    @Test
    @DisplayName("수정 요청에 실린 상태는 저장하지 않는다")
    void updateDeptJob_ignoresStatus() {
        authenticateAs("user1", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto dto = unchangedRequest();
        dto.setDeptTaskSttsCd("DONE");

        deptJobService.updateDeptJob(1L, dto);

        assertEquals("TODO", deptJob.getDeptTaskSttsCd());
    }

    @Test
    @DisplayName("담당자와 마감일을 함께 바꾸면 새 담당자는 배정 알림만, 이전 담당자는 담당자 변경 알림만, 등록자는 마감일 알림을 받는다")
    void updateDeptJob_deadlineAndAssigneeTogether() {
        authenticateAsAdmin();
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        givenActiveAssignee("ESNTL_REGISTRAR");
        givenActiveAssignee("USER1");
        givenActiveAssignee("USER2");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto dto = unchangedRequest();
        dto.setPicId("USER2");
        dto.setDdlnYmd("20270105");

        deptJobService.updateDeptJob(1L, dto);

        org.assertj.core.api.Assertions.assertThat(notices())
                .extracting(event -> event.receiverEsntlId() + "|" + event.title())
                .containsExactlyInAnyOrder("USER2|업무가 배정되었습니다", "USER1|담당자가 변경되었습니다",
                        "ESNTL_REGISTRAR|업무 마감일이 변경되었습니다");
    }

    @Test
    @DisplayName("등록자가 새 담당자가 되면 마감일이 함께 바뀌어도 배정 알림 한 건만 받는다")
    void updateDeptJob_registrarBecomesAssignee() {
        authenticateAsAdmin();
        givenRegistrar("registrar", "ESNTL_REGISTRAR");
        givenActiveAssignee("ESNTL_REGISTRAR");
        givenActiveAssignee("USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto dto = unchangedRequest();
        dto.setPicId("ESNTL_REGISTRAR");
        dto.setDdlnYmd("20270105");

        deptJobService.updateDeptJob(1L, dto);

        org.assertj.core.api.Assertions.assertThat(notices())
                .extracting(event -> event.receiverEsntlId() + "|" + event.title())
                .containsExactlyInAnyOrder("ESNTL_REGISTRAR|업무가 배정되었습니다", "USER1|담당자가 변경되었습니다");
    }

    @Test
    @DisplayName("없는 날짜는 저장하지 않는다")
    void updateDeptJob_rejectsImpossibleDeadline() {
        authenticateAs("user1", "USER1");
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        DeptJobDto dto = unchangedRequest();
        dto.setDeptTaskNm("바뀌면 안 되는 제목");
        dto.setDdlnYmd("20270229");

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, assertThrows(BusinessException.class,
                () -> deptJobService.updateDeptJob(1L, dto)).getErrorCode());
        assertEquals("Test Job", deptJob.getDeptTaskNm());
    }

    @Test
    @DisplayName("등록은 마감일을 저장하고 할 일로 시작한다")
    void createDeptJob_storesDeadline() {
        authenticateAs("user1", "USER1");
        givenActiveAssignee("USER1");
        when(deptJobRepository.save(any(DeptJob.class))).thenAnswer(invocation -> invocation.getArgument(0));
        DeptJobDto dto = new DeptJobDto();
        dto.setDeptTaskNm("새 업무");
        dto.setDdlnYmd("20270105");
        dto.setDeptTaskSttsCd("DONE");

        deptJobService.createDeptJob(dto);

        ArgumentCaptor<DeptJob> saved = ArgumentCaptor.forClass(DeptJob.class);
        verify(deptJobRepository).save(saved.capture());
        assertEquals("20270105", saved.getValue().getDdlnYmd());
        assertEquals("TODO", saved.getValue().getDeptTaskSttsCd());
        assertNull(saved.getValue().getCmptnDt());
    }

    @Test
    @DisplayName("상세는 상태·마감일·기한 판정과 댓글 등록 가능 여부를 내려준다")
    void getDeptJob_carriesStatusDeadlineAndDueState() {
        authenticateAs("user1", "USER1");
        String today = java.time.LocalDate.now(nuri.foundation.core.util.ServiceTime.clock()).format(YMD);
        deptJob.changeDeadline(today);
        when(deptJobRepository.findById(1L)).thenReturn(Optional.of(deptJob));
        mockToDtoDependencies();

        DeptJobDto open = deptJobService.getDeptJob(1L);
        assertEquals("TODO", open.getDeptTaskSttsCd());
        assertEquals(today, open.getDdlnYmd());
        assertEquals("TODAY", open.getDueState());
        assertEquals(Boolean.TRUE, open.getCommentable());

        deptJob.changeStatus("DONE", java.time.LocalDateTime.of(2026, 12, 23, 9, 0));
        DeptJobDto done = deptJobService.getDeptJob(1L);
        assertNull(done.getDueState());
        assertEquals(java.time.LocalDateTime.of(2026, 12, 23, 9, 0), done.getCmptnDt());
    }

    @Test
    @DisplayName("목록은 상태 구분마다 조건과 순서를 정하고 마지막 기준은 늘 업무 번호다")
    void getDeptJobList_statusConditionAndOrder() {
        authenticateAsAdmin();
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class)))
                .thenAnswer(invocation -> new PageImpl<>(List.of(), invocation.getArgument(1), 0));

        for (DeptJobListStatus status : DeptJobListStatus.values()) {
            deptJobService.getDeptJobList(null, null, null, null, false, status, PageRequest.of(0, 10));
        }

        ArgumentCaptor<Predicate> conditions = ArgumentCaptor.forClass(Predicate.class);
        ArgumentCaptor<PageRequest> pages = ArgumentCaptor.forClass(PageRequest.class);
        verify(deptJobRepository, times(3)).findAll(conditions.capture(), pages.capture());
        // 전체는 조건이 비어 있다(관리자이고 검색어·업무함을 주지 않았다).
        org.assertj.core.api.Assertions.assertThat(conditions.getAllValues()).extracting(condition ->
                        condition instanceof com.querydsl.core.BooleanBuilder builder && !builder.hasValue()
                                ? "없음" : condition.toString())
                .containsExactly("없음", "deptJob.deptTaskSttsCd != DONE", "deptJob.deptTaskSttsCd = DONE");
        org.assertj.core.api.Assertions.assertThat(pages.getAllValues()).extracting(page -> page.getSort().toString())
                .containsExactly("deptTaskSn: DESC", "ddlnYmd: ASC, NULLS_LAST,deptTaskSn: DESC",
                        "cmptnDt: DESC, NULLS_LAST,deptTaskSn: DESC");
    }

    @Test
    @DisplayName("목록 필터: 기한(urgent/OVERDUE/TODAY/TOMORROW)·우선순위·세부 상태·업무함 미지정을 조합해 조건을 만든다")
    void getDeptJobList_appliesExtendedFilters() {
        authenticateAsAdmin();
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class)))
                .thenAnswer(invocation -> new PageImpl<>(List.of(), invocation.getArgument(1), 0));

        DeptJobListFilter filter = DeptJobListFilter.of(
                null, null, true, "0", null, false, DeptJobListStatus.OPEN,
                DeptJobDueFilter.URGENT, "1", "DOING");
        deptJobService.getDeptJobList(filter, PageRequest.of(0, 10));

        ArgumentCaptor<Predicate> condition = ArgumentCaptor.forClass(Predicate.class);
        verify(deptJobRepository).findAll(condition.capture(), any(PageRequest.class));
        String expr = condition.getValue().toString();
        assertTrue(expr.contains("deptJob.deptTaskBoxSn is null"), expr);
        assertTrue(expr.contains("deptJob.deptTaskSttsCd = DOING"), expr);
        assertTrue(expr.contains("deptJob.prrtyRnk = 1"), expr);
        assertTrue(expr.contains("deptJob.ddlnYmd <= "), expr);
        assertTrue(expr.contains("deptJob.ddlnYmd is not null"), expr);

        // OVERDUE·TODAY·TOMORROW 각 분기도 한국 날짜 기준으로 정확히 비교식을 만든다.
        java.time.LocalDate today = java.time.LocalDate.of(2026, 12, 26);
        var q = nuri.business.domain.deptjob.QDeptJob.deptJob;
        assertTrue(DeptJobDueFilter.OVERDUE.condition(q, today).toString().contains("< 20261226"));
        assertTrue(DeptJobDueFilter.TODAY.condition(q, today).toString().contains("= 20261226"));
        assertTrue(DeptJobDueFilter.TOMORROW.condition(q, today).toString().contains("= 20261227"));
        assertTrue(DeptJobDueFilter.URGENT.condition(q, today).toString().contains("<= 20261227"));
        assertNull(DeptJobDueFilter.from(null));
        assertEquals("urgent", DeptJobDueFilter.from("urgent").code());
    }

    @Test
    @DisplayName("목록 필터: 부서와 업무함을 함께 지정했을 때 소속이 다르면 빈 페이지를 반환한다")
    void getDeptJobList_deptAndBoxMismatchReturnsEmpty() {
        authenticateAsAdmin();
        when(deptJobBoxRepository.findDeptIdByBoxSn(10L)).thenReturn(List.of("DEPT_OTHER"));

        DeptJobListFilter filter = DeptJobListFilter.of(
                "DEPT_PLAN", 10L, false, "0", null, false, DeptJobListStatus.ALL, null, null, null);
        Page<DeptJobDto> result = deptJobService.getDeptJobList(filter, PageRequest.of(0, 10));

        assertTrue(result.isEmpty());
        verify(deptJobRepository, never()).findAll(any(Predicate.class), any(PageRequest.class));
    }

    @Test
    @DisplayName("목록 필터: 일반 사용자의 업무함 미지정 조회도 본인 열람 범위(mine/등록/부서) 안에 머문다")
    void getDeptJobList_unassignedBoxPreservesNonAdminScope() {
        authenticateAs("worker", "ESNTL_WORKER");
        givenMemberOf("ESNTL_WORKER", "DEPT1");
        when(deptJobBoxRepository.findByDeptId("DEPT1")).thenReturn(List.of(deptJobBox));
        when(deptJobRepository.findAll(any(Predicate.class), any(PageRequest.class)))
                .thenAnswer(invocation -> new PageImpl<>(List.of(), invocation.getArgument(1), 0));

        DeptJobListFilter filter = DeptJobListFilter.of(
                null, null, true, "0", null, false, DeptJobListStatus.OPEN, null, null, null);
        deptJobService.getDeptJobList(filter, PageRequest.of(0, 10));

        ArgumentCaptor<Predicate> condition = ArgumentCaptor.forClass(Predicate.class);
        verify(deptJobRepository).findAll(condition.capture(), any(PageRequest.class));
        String expr = condition.getValue().toString();
        assertTrue(expr.contains("deptJob.picId = ESNTL_WORKER"), expr);
        assertTrue(expr.contains("deptJob.frstRgtrId = worker"), expr);
        assertTrue(expr.contains("deptJob.deptTaskBoxSn is null"), expr);
    }

    @Test
    @DisplayName("목록 필터: 잘못된 기한·우선순위·세부 상태·모순 조합은 400 으로 거부한다")
    void getDeptJobListFilter_rejectsInvalidAndContradictoryValues() {
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobDueFilter.from("soon")).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobDueFilter.from("")).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        "DEPT1", null, true, "0", null, false, DeptJobListStatus.ALL, null, null, null)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, 1L, true, "0", null, false, DeptJobListStatus.ALL, null, null, null)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, 0L, false, "0", null, false, DeptJobListStatus.ALL, null, null, null)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, null, false, "0", null, false, DeptJobListStatus.ALL, null, "4", null)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, null, false, "0", null, false, DeptJobListStatus.ALL, null, null, "HOLD")).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, null, false, "9", null, false, DeptJobListStatus.ALL, null, null, null)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, null, false, "0", null, false, DeptJobListStatus.DONE, DeptJobDueFilter.URGENT, null, null)).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, null, false, "0", null, false, DeptJobListStatus.OPEN, null, null, "DONE")).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, null, false, "0", null, false, DeptJobListStatus.DONE, null, null, "TODO")).getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE,
                assertThrows(BusinessException.class, () -> DeptJobListFilter.of(
                        null, null, false, "0", null, false, DeptJobListStatus.DONE, null, null, "DOING")).getErrorCode());
    }

    @Test
    @DisplayName("visibleStatuses: 타인 업무 여러 건은 사용자·업무함을 한 번씩만 조회해 같은 부서만 상태를 반환하고, 무권한·관리자는 추가 조회를 생략한다")
    void visibleStatuses_batchesDeptAndBoxLookupsAndPreservesAuth() {
        DeptJob sameBox1 = DeptJob.builder().deptTaskSn(10L).deptTaskBoxSn(1L).picId("OTHER").build();
        org.springframework.test.util.ReflectionTestUtils.setField(sameBox1, "deptTaskSttsCd", "1");
        org.springframework.test.util.ReflectionTestUtils.setField(sameBox1, "frstRgtrId", "other");
        DeptJob sameBox2 = DeptJob.builder().deptTaskSn(11L).deptTaskBoxSn(1L).picId("OTHER").build();
        org.springframework.test.util.ReflectionTestUtils.setField(sameBox2, "deptTaskSttsCd", "2");
        org.springframework.test.util.ReflectionTestUtils.setField(sameBox2, "frstRgtrId", "other");
        DeptJob otherBox = DeptJob.builder().deptTaskSn(12L).deptTaskBoxSn(2L).picId("OTHER").build();
        org.springframework.test.util.ReflectionTestUtils.setField(otherBox, "deptTaskSttsCd", "3");
        org.springframework.test.util.ReflectionTestUtils.setField(otherBox, "frstRgtrId", "other");
        DeptJob noBox = DeptJob.builder().deptTaskSn(13L).deptTaskBoxSn(null).picId("OTHER").build();
        org.springframework.test.util.ReflectionTestUtils.setField(noBox, "deptTaskSttsCd", "1");
        org.springframework.test.util.ReflectionTestUtils.setField(noBox, "frstRgtrId", "other");
        List<DeptJob> jobs = List.of(sameBox1, sameBox2, otherBox, noBox);
        DeptJobBox box1 = DeptJobBox.builder().deptTaskBoxSn(1L).deptId("DEPT1").build();
        DeptJobBox box2 = DeptJobBox.builder().deptTaskBoxSn(2L).deptId("DEPT2").build();
        User viewer = User.builder().esntlId("E_VIEWER").ognzId("DEPT1").build();

        when(deptJobRepository.findAllById(anyCollection())).thenReturn(jobs);
        when(userRepository.findByEsntlId("E_VIEWER")).thenReturn(Optional.of(viewer));
        when(deptJobBoxRepository.findAllById(anyCollection())).thenReturn(List.of(box1, box2));

        CustomUserDetails reader = CustomUserDetails.builder().userId("viewer").esntlId("E_VIEWER").userNm("viewer")
                .password("test").permissions(List.of("DEPT_JOB_READ")).enabled(true).lockAt("N")
                .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(reader, null, reader.getAuthorities()));
        var result = deptJobService.visibleStatuses(List.of(10L, 11L, 12L, 13L));
        assertEquals(Optional.of("1"), result.get(10L));
        assertEquals(Optional.of("2"), result.get(11L));
        assertEquals(Optional.empty(), result.get(12L));
        assertEquals(Optional.empty(), result.get(13L));
        verify(userRepository, times(1)).findByEsntlId("E_VIEWER");
        verify(deptJobBoxRepository, times(1)).findAllById(java.util.Set.of(1L, 2L));
        verify(deptJobBoxRepository, never()).findById(any());

        clearInvocations(userRepository);
        clearInvocations(deptJobBoxRepository);
        CustomUserDetails noRead = CustomUserDetails.builder().userId("viewer").esntlId("E_VIEWER").userNm("viewer")
                .password("test").permissions(List.of()).enabled(true).lockAt("N")
                .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(noRead, null, noRead.getAuthorities()));
        var denied = deptJobService.visibleStatuses(List.of(10L, 11L, 12L, 13L));
        assertTrue(denied.values().stream().allMatch(Optional::isEmpty));
        verifyNoInteractions(deptJobBoxRepository);
        verify(userRepository, never()).findByEsntlId(anyString());

        clearInvocations(userRepository);
        clearInvocations(deptJobBoxRepository);
        CustomUserDetails admin = CustomUserDetails.builder().userId("admin").esntlId("E_ADMIN").userNm("admin")
                .password("test").permissions(List.of("DEPT_JOB_READ", "DEPT_JOB_UPDATE_ALL")).enabled(true).lockAt("N")
                .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(admin, null, admin.getAuthorities()));
        var adminView = deptJobService.visibleStatuses(List.of(10L, 11L, 12L, 13L));
        assertEquals(Optional.of("3"), adminView.get(12L));
        assertEquals(Optional.of("1"), adminView.get(13L));
        verifyNoInteractions(deptJobBoxRepository);
        verify(userRepository, never()).findByEsntlId(anyString());
    }
}
