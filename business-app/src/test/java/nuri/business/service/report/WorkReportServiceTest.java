package nuri.business.service.report;

import nuri.business.domain.report.WorkReport;
import nuri.business.domain.report.WorkReportReceiverRepository;
import nuri.business.domain.report.WorkReportRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.report.dto.WorkReportDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import java.util.Collections;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("WorkReportService 단위 테스트")
class WorkReportServiceTest {

    @Mock
    private WorkReportRepository workReportRepository;

    @Mock
    private UserRepository userRepository;

    @Mock
    private AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    @Mock
    private WorkReportReceiverRepository receiverRepository;

    @Mock
    private ApplicationEventPublisher eventPublisher;

    @InjectMocks
    private WorkReportService workReportService;

    // ── 인증 주체 셋업 ────────────────────────────────────────────────────────────
    // [2026-07-29] 조회 경로에 소유권 가드가 붙으면서 이 테스트들은 **인증 주체를 요구**한다.
    //   종전에 가드 없이 통과하던 것이 결함이었고, 가드 도입으로 red 가 난 것이 곧 가드가 사는 증거다.
    private static void authenticateAs(String loginId, String authority) {
        CustomUserDetails principal =
                nuri.business.support.AuthorizationTestPrincipal.principal(loginId, "ESNTL_" + loginId, authority);
        Authentication auth =
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities());
        SecurityContext ctx = SecurityContextHolder.createEmptyContext();
        ctx.setAuthentication(auth);
        SecurityContextHolder.setContext(ctx);
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("업무보고 등록 테스트")
    void registerWorkReportTest() {
        WorkReportDto dto = WorkReportDto.builder()
                .rptTtl("주간보고")
                .rptCn("내용")
                .userId("user01")
                .atchFileSn(101L)
                .build();

        authenticateAs("user1", "ROLE_USER");
        workReportService.createWorkReport(dto);

        // 회귀 방어: PK 는 DB IDENTITY가 채번하고 작성자는 인증 주체로 고정되어야 한다.
        org.mockito.ArgumentCaptor<WorkReport> captor = org.mockito.ArgumentCaptor.forClass(WorkReport.class);
        verify(workReportRepository, times(1)).save(captor.capture());
        WorkReport saved = captor.getValue();
        org.assertj.core.api.Assertions.assertThat(saved.getRptpSn()).isNull();
        org.assertj.core.api.Assertions.assertThat(saved.getUserId()).isEqualTo("user1");
        org.assertj.core.api.Assertions.assertThat(saved.getAtchFileSn()).isEqualTo(101L);
        verify(attachmentAssignmentPolicy).assertAssignable(101L);
    }

    @Test
    @DisplayName("업무보고 등록 - 첨부 할당 거부 시 저장하지 않는다")
    void registerWorkReport_deniedAttachmentDoesNotSave() {
        authenticateAs("user1", "ROLE_USER");
        WorkReportDto dto = WorkReportDto.builder()
                .rptTtl("주간보고")
                .atchFileSn(101L)
                .build();
        doThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED))
                .when(attachmentAssignmentPolicy).assertAssignable(101L);

        assertThrows(BusinessException.class, () -> workReportService.createWorkReport(dto));

        verify(attachmentAssignmentPolicy).assertAssignable(101L);
        verifyNoInteractions(workReportRepository);
    }

    @Test
    @DisplayName("업무보고 등록은 인증 loginId가 없으면 저장 전에 거부한다")
    void registerWorkReportRejectsMissingLoginId() {
        WorkReportDto dto = WorkReportDto.builder().rptTtl("주간보고").build();

        BusinessException error = assertThrows(BusinessException.class,
                () -> workReportService.createWorkReport(dto));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verifyNoInteractions(workReportRepository);
    }

    @Test
    @DisplayName("업무보고 등록은 인증됐어도 trusted loginId가 없는 principal을 거부한다")
    void registerWorkReportRejectsPrincipalWithoutTrustedLoginId() {
        Authentication authentication = new UsernamePasswordAuthenticationToken(
                "string-principal", null, List.of(new SimpleGrantedAuthority("ROLE_USER")));
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(authentication);
        SecurityContextHolder.setContext(context);

        WorkReportDto dto = WorkReportDto.builder().rptTtl("주간보고").build();
        BusinessException error = assertThrows(BusinessException.class,
                () -> workReportService.createWorkReport(dto));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verifyNoInteractions(workReportRepository);
    }

    @Test
    @DisplayName("업무보고 수정 테스트")
    void updateWorkReportTest() {
        WorkReportDto dto = WorkReportDto.builder()
                .rptpSn(1L)
                .rptTtl("수정보고")
                .rptYmd("20260906")
                .userId("user01")
                .version(0)
                .build();

        WorkReport report = WorkReport.builder()
                .rptpSn(1L)
                .rptTtl("주간보고")
                .rptYmd("20260901")
                .userId("user01")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "version", 0);

        when(workReportRepository.findById(1L)).thenReturn(Optional.of(report));

        // 소유권 가드(정적)는 단위 테스트에서 no-op 처리(SecurityContext 부재).
        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            workReportService.updateWorkReport(dto);
        }

        assertEquals("수정보고", report.getRptTtl());
        assertEquals("20260906", report.getRptYmd(), "수정 성공 뒤 보고 일자가 유실되면 안 된다");
    }

    @Test
    @DisplayName("개인 업무보고를 수정하면서 받는 사람을 추가할 수 없다")
    void updateWorkReport_rejectsAddingReceiversToPersonalReport() {
        authenticateAs("user01", "ROLE_USER");
        WorkReport report = WorkReport.builder().rptpSn(1L).rptTtl("개인 기록").userId("user01").build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "version", 0);
        org.springframework.test.util.ReflectionTestUtils.setField(report, "frstRgtrId", "user01");
        when(workReportRepository.findById(1L)).thenReturn(Optional.of(report));
        WorkReportDto request = WorkReportDto.builder().rptpSn(1L).rptTtl("공유할 보고")
                .receiverIds(List.of("user02")).version(0).build();

        BusinessException error = assertThrows(BusinessException.class, () -> workReportService.updateWorkReport(request));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        assertEquals("개인 기록", report.getRptTtl());
        verify(workReportRepository, never()).flush();
    }

    @Test
    @DisplayName("업무보고 수정 - 새 첨부 할당 거부 시 기존 엔티티를 변경하지 않는다")
    void updateWorkReport_deniedAttachmentDoesNotMutate() {
        WorkReport report = WorkReport.builder()
                .rptpSn(1L)
                .rptTtl("기존 보고")
                .rptCn("기존 내용")
                .atchFileSn(100L)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "version", 0);
        WorkReportDto request = WorkReportDto.builder()
                .rptpSn(1L)
                .rptTtl("변경 보고")
                .rptCn("변경 내용")
                .atchFileSn(101L)
                .version(0)
                .build();
        when(workReportRepository.findById(1L)).thenReturn(Optional.of(report));
        doThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED))
                .when(attachmentAssignmentPolicy).assertAssignable(101L);

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            assertThrows(BusinessException.class, () -> workReportService.updateWorkReport(request));
        }

        assertEquals("기존 보고", report.getRptTtl());
        assertEquals("기존 내용", report.getRptCn());
        assertEquals(100L, report.getAtchFileSn());
    }

    @Test
    @DisplayName("업무보고 수정 - 동일 첨부 유지는 수거·재검증하지 않고, 첨부 교체·분리는 flush 뒤 이전 미참조 첨부를 수거한다")
    void updateWorkReport_sameOrDetachedAttachmentSkipsAssignmentCheck() {
        WorkReport report = WorkReport.builder().rptpSn(1L).rptTtl("기존").atchFileSn(100L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "version", 0);
        when(workReportRepository.findById(1L)).thenReturn(Optional.of(report));

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            workReportService.updateWorkReport(WorkReportDto.builder()
                    .rptpSn(1L).rptTtl("동일").atchFileSn(100L).version(0).build());
            verifyNoInteractions(attachmentAssignmentPolicy);

            workReportService.updateWorkReport(WorkReportDto.builder()
                    .rptpSn(1L).rptTtl("교체").atchFileSn(202L).version(0).build());
            workReportService.updateWorkReport(WorkReportDto.builder()
                    .rptpSn(1L).rptTtl("분리").atchFileSn(null).version(0).build());
        }

        org.mockito.InOrder inOrder = inOrder(attachmentAssignmentPolicy, workReportRepository);
        inOrder.verify(attachmentAssignmentPolicy).assertAssignable(202L);
        inOrder.verify(workReportRepository).flush();
        inOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(100L);
        inOrder.verify(workReportRepository).flush();
        inOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(202L);
        verify(attachmentAssignmentPolicy, times(1)).assertAssignable(any());
        assertNull(report.getAtchFileSn());
    }

    @Test
    @DisplayName("[Top 6 A3] 업무보고 등록·수정 - 공백 제목과 잘못된 날짜 형식은 400 이고 저장·변경하지 않는다")
    void createAndUpdateWorkReport_rejectsBlankTitleAndInvalidDate() {
        authenticateAs("user1", "ROLE_USER");
        WorkReport existing = WorkReport.builder().rptpSn(1L).rptTtl("기존 제목").rptYmd("20260901").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        when(workReportRepository.findById(1L)).thenReturn(Optional.of(existing));

        for (WorkReportDto invalid : List.of(
                WorkReportDto.builder().rptpSn(1L).rptTtl("   ").rptYmd("20260901").version(0).build(),
                WorkReportDto.builder().rptpSn(1L).rptTtl("보고").rptYmd("20260230").version(0).build(),
                WorkReportDto.builder().rptpSn(1L).rptTtl("보고").rptYmd(" ").version(0).build(),
                WorkReportDto.builder().rptpSn(1L).rptTtl("보고").rptYmd("2026-09-01").version(0).build())) {
            BusinessException createErr = assertThrows(BusinessException.class,
                    () -> workReportService.createWorkReport(invalid));
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, createErr.getErrorCode());

            try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class)) {
                BusinessException updateErr = assertThrows(BusinessException.class,
                        () -> workReportService.updateWorkReport(invalid));
                assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, updateErr.getErrorCode());
            }
        }

        verify(workReportRepository, never()).save(any());
        assertEquals("기존 제목", existing.getRptTtl());
        assertEquals("20260901", existing.getRptYmd());
    }

    @Test
    @DisplayName("[2026-10-18] 업무보고 수정 - 읽은 버전이 다르면 409, 버전이 없으면 400 이고 보고를 바꾸지 않는다")
    void updateWorkReport_rejectsStaleOrMissingVersion() {
        WorkReport report = WorkReport.builder().rptpSn(1L).rptTtl("최신").build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "version", 3);
        when(workReportRepository.findById(1L)).thenReturn(Optional.of(report));

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            BusinessException stale = assertThrows(BusinessException.class, () -> workReportService.updateWorkReport(
                    WorkReportDto.builder().rptpSn(1L).rptTtl("옛 화면").version(2).build()));
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION, stale.getErrorCode());
            BusinessException missing = assertThrows(BusinessException.class, () -> workReportService.updateWorkReport(
                    WorkReportDto.builder().rptpSn(1L).rptTtl("버전 없음").build()));
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, missing.getErrorCode());
        }

        assertEquals("최신", report.getRptTtl());
        verifyNoInteractions(attachmentAssignmentPolicy);
    }

    @Test
    @DisplayName("업무보고 삭제 테스트")
    void deleteWorkReportTest() {
        WorkReport report = WorkReport.builder()
                .rptpSn(1L)
                .rptTtl("주간보고")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "version", 0);
        when(workReportRepository.findById(1L)).thenReturn(Optional.of(report));

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            workReportService.deleteWorkReport(1L, 0);
        }

        verify(workReportRepository, times(1)).delete(report);
    }

    @Test
    @DisplayName("업무보고 삭제 — 첨부파일이 있으면 물리 삭제 및 flush 뒤 미참조 첨부를 수거한다")
    void deleteWorkReport_flushesAndReleasesAttachmentWhenPresent() {
        WorkReport report = WorkReport.builder()
                .rptpSn(2L)
                .rptTtl("첨부보고")
                .atchFileSn(301L)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "version", 0);
        when(workReportRepository.findById(2L)).thenReturn(Optional.of(report));

        try (var mocked = mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            workReportService.deleteWorkReport(2L, 0);
        }

        org.mockito.InOrder inOrder = org.mockito.Mockito.inOrder(workReportRepository, attachmentAssignmentPolicy);
        inOrder.verify(workReportRepository).delete(report);
        inOrder.verify(workReportRepository).flush();
        inOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(301L);
    }

    @Test
    @DisplayName("업무보고 상세 조회 테스트")
    void getWorkReportTest() {
        WorkReport report = WorkReport.builder()
                .rptpSn(1L)
                .rptTtl("주간보고")
                .rptCn("내용")
                .rptYmd("20260906")
                .userId("user01")
                .build();

        when(workReportRepository.findById(1L)).thenReturn(Optional.of(report));
        authenticateAs("admin01", "ROLE_ADMIN"); // 관리자는 소유권을 우회한다(update/delete 와 동일 판정)

        WorkReportDto result = workReportService.getWorkReport(1L);

        assertNotNull(result);
        assertEquals(1L, result.getRptpSn());
        assertEquals("주간보고", result.getRptTtl());
        assertEquals("20260906", result.getRptYmd());
    }

    /** 권한 목록을 그대로 쥔 인증 주체 — 기본 그룹 전개 없이 힌트 판정의 경계를 하나씩 본다. */
    private static void authenticateWithPermissions(String loginId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(loginId).esntlId("ESNTL_" + loginId)
                .userNm(loginId).password("test").groups(java.util.List.of("ROLE_USER"))
                .permissions(java.util.List.of(permissions)).enabled(true).lockAt("N")
                .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION).build();
        SecurityContext ctx = SecurityContextHolder.createEmptyContext();
        ctx.setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
        SecurityContextHolder.setContext(ctx);
    }

    private WorkReportDto detailOfReportWrittenBy(String author) {
        WorkReport report = WorkReport.builder().rptpSn(7L).rptTtl("주간보고").userId(author).build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "frstRgtrId", author);
        when(workReportRepository.findById(7L)).thenReturn(Optional.of(report));
        return workReportService.getWorkReport(7L);
    }

    @Test
    @DisplayName("[2026-11-24] 수정·삭제 힌트는 쓰기 경로와 같은 판정이다 — 기능 권한 + (작성자 본인 또는 전체 권한)")
    void editableAndDeletableHintsFollowTheWriteGuards() {
        authenticateWithPermissions("user01", "WORK_RPT_READ", "WORK_RPT_UPDATE", "WORK_RPT_DELETE");
        WorkReportDto own = detailOfReportWrittenBy("user01");
        assertEquals(Boolean.TRUE, own.getEditable());
        assertEquals(Boolean.TRUE, own.getDeletable());

        // 전체 열람 권한으로 남의 보고를 보지만 전체 수정·삭제 권한은 없다 — 서버가 403 을 낼 단추를 그리지 않는다.
        authenticateWithPermissions("viewer", "WORK_RPT_READ", "WORK_RPT_READ_ALL", "WORK_RPT_UPDATE", "WORK_RPT_DELETE");
        WorkReportDto others = detailOfReportWrittenBy("user01");
        assertEquals(Boolean.FALSE, others.getEditable());
        assertEquals(Boolean.FALSE, others.getDeletable());

        // 작성자라도 기능 권한이 회수됐으면 컨트롤러가 막는다.
        authenticateWithPermissions("user01", "WORK_RPT_READ");
        WorkReportDto revoked = detailOfReportWrittenBy("user01");
        assertEquals(Boolean.FALSE, revoked.getEditable());
        assertEquals(Boolean.FALSE, revoked.getDeletable());

        // 전체 권한자는 남의 보고도 고치고 지운다 — 수정과 삭제는 따로 판정한다.
        authenticateWithPermissions("admin01", "WORK_RPT_READ", "WORK_RPT_READ_ALL", "WORK_RPT_UPDATE",
                "WORK_RPT_UPDATE_ALL", "WORK_RPT_DELETE");
        WorkReportDto administered = detailOfReportWrittenBy("user01");
        assertEquals(Boolean.TRUE, administered.getEditable());
        assertEquals(Boolean.FALSE, administered.getDeletable());
    }

    @Test
    @DisplayName("[2026-11-24] 힌트의 소유 판정은 쓰기 가드와 같은 frstRgtrId 축이다 — 표시용 userId 가 같아도 등록자가 다르면 거짓")
    void hintOwnershipFollowsTheAuditRegistrantNotTheDisplayedAuthor() {
        WorkReport report = WorkReport.builder().rptpSn(8L).rptTtl("이관된 보고").userId("user01").build();
        org.springframework.test.util.ReflectionTestUtils.setField(report, "frstRgtrId", "migrator");
        when(workReportRepository.findById(8L)).thenReturn(Optional.of(report));
        authenticateWithPermissions("user01", "WORK_RPT_READ", "WORK_RPT_READ_ALL", "WORK_RPT_UPDATE", "WORK_RPT_DELETE");

        WorkReportDto seenByDisplayedAuthor = workReportService.getWorkReport(8L);
        assertEquals(Boolean.FALSE, seenByDisplayedAuthor.getEditable());
        assertEquals(Boolean.FALSE, seenByDisplayedAuthor.getDeletable());
        // 권한 없는 사용자는 버전 누락 여부에 앞서 거부한다.
        BusinessException denied = assertThrows(BusinessException.class, () -> workReportService.deleteWorkReport(8L, null));
        assertEquals(CommonErrorCode.ACCESS_DENIED, denied.getErrorCode());
        verify(workReportRepository, never()).delete(any(WorkReport.class));

        authenticateWithPermissions("migrator", "WORK_RPT_READ", "WORK_RPT_UPDATE", "WORK_RPT_DELETE");
        WorkReportDto seenByRegistrant = workReportService.getWorkReport(8L);
        assertEquals(Boolean.TRUE, seenByRegistrant.getEditable());
        assertEquals(Boolean.TRUE, seenByRegistrant.getDeletable());
    }

    @Test
    @DisplayName("업무보고 상세 — 미존재는 성공 null이 아니라 404 도메인 오류")
    void getWorkReport_notFound() {
        when(workReportRepository.findById(404L)).thenReturn(Optional.empty());

        BusinessException error = assertThrows(BusinessException.class,
                () -> workReportService.getWorkReport(404L));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND,
                error.getErrorCode());
    }

    @Test
    @DisplayName("업무보고 상세 — 타인 보고서는 거부한다 (IDOR 방어)")
    void getWorkReport_deniedForNonOwner() {
        // frstRgtrId 는 감사 컬럼이라 빌더로 설정되지 않는다(null) → 소유자 불일치 상태를 만든다.
        WorkReport othersReport = WorkReport.builder().rptpSn(2L).rptTtl("타인 보고").build();
        when(workReportRepository.findById(2L)).thenReturn(Optional.of(othersReport));
        authenticateAs("user01", "ROLE_USER");

        assertThrows(BusinessException.class, () -> workReportService.getWorkReport(2L));
    }

    @Test
    @DisplayName("업무보고 목록 조회 테스트")
    void getWorkReportListTest() {
        Pageable pageable = PageRequest.of(0, 10);
        Page<WorkReport> page = new PageImpl<>(Collections.emptyList(), pageable, 0);

        when(workReportRepository.searchWorkReports(any(), any(), any(), any(), any(Pageable.class))).thenReturn(page);
        authenticateAs("admin01", "ROLE_ADMIN"); // 관리자는 전체 조회 — searchId 가 그대로 전달된다

        Page<WorkReportDto> result = workReportService.getWorkReportList("user01", null, "", pageable);

        assertNotNull(result);
        assertEquals(0, result.getTotalElements());
    }

    @Test
    @DisplayName("업무보고 목록 — 비관리자는 본인 것으로 강제 스코프된다 (전원 노출 방어)")
    void getWorkReportList_scopedToCurrentUserForNonAdmin() {
        Pageable pageable = PageRequest.of(0, 10);
        when(workReportRepository.searchWorkReports(any(), any(), any(), any(), any(Pageable.class)))
                .thenReturn(new PageImpl<>(Collections.emptyList(), pageable, 0));
        authenticateAs("user01", "ROLE_USER");

        // 호출부가 타인 id 를 넘겨도 무시되고 인증 주체로 덮어써야 한다.
        workReportService.getWorkReportList("someoneElse", null, "", pageable);

        ArgumentCaptor<String> searchId = ArgumentCaptor.forClass(String.class);
        verify(workReportRepository).searchWorkReports(searchId.capture(), any(), any(), any(), any(Pageable.class));
        assertEquals("user01", searchId.getValue());
    }

    @Test
    @DisplayName("업무보고 목록 — 인증 주체가 없으면 열지 않는다")
    void getWorkReportList_emptyWhenUnauthenticated() {
        Pageable pageable = PageRequest.of(0, 10);

        Page<WorkReportDto> result = workReportService.getWorkReportList("user01", null, "", pageable);

        assertEquals(0, result.getTotalElements());
        verify(workReportRepository, never())
                .searchWorkReports(any(), any(), any(), any(), any(Pageable.class));
    }

    // ── 작성자 표시 ──────────────────────────────────────────────────────────────
    //
    // 목록의 '작성자' 열이 종전에는 userId 원문(로그인 ID)을 그대로 보여 줬다. 사람 이름이
    // 아니라 계정 문자열이라 누가 쓴 보고인지 화면만으로는 알 수 없었다.
    //
    // ⚠ 축 정합이 이 기능의 유일한 함정이다. WorkReport.userId 는 등록 시 getCurrentLoginId()
    //   로 고정되므로 tb_user_info.user_id(loginId) 축이다. esntlId 로 join 하면 **조용히
    //   0건**이 되어 이름이 하나도 안 붙는데, 화면은 그냥 예전처럼 ID 를 보여 주므로 아무도
    //   눈치채지 못한다. 그래서 loginId 로 조회하는지를 명시적으로 고정한다.

    private static User userNamed(String loginId, String name) {
        return User.builder().esntlId("ESNTL_" + loginId).userId(loginId).userNm(name).build();
    }

    @Test
    @DisplayName("작성자 이름을 로그인 ID 축으로 조회해 한 번에 붙인다")
    void getWorkReportList_resolvesAuthorNamesByLoginId() {
        authenticateAs("admin01", "ROLE_ADMIN");
        Pageable pageable = PageRequest.of(0, 10);
        WorkReport a = WorkReport.builder().rptpSn(1L).rptTtl("보고 A").userId("user01").build();
        WorkReport b = WorkReport.builder().rptpSn(2L).rptTtl("보고 B").userId("user02").build();
        when(workReportRepository.searchWorkReports(any(), any(), any(), any(), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(a, b), pageable, 2));
        when(userRepository.findByUserIdIn(any()))
                .thenReturn(List.of(userNamed("user01", "홍길동"), userNamed("user02", "김철수")));

        Page<WorkReportDto> result = workReportService.getWorkReportList(null, null, "", pageable);

        assertEquals("홍길동", result.getContent().get(0).getUserNm());
        assertEquals("김철수", result.getContent().get(1).getUserNm());
        // 로그인 ID 는 그대로 유지한다 — 화면이 이름을 못 찾았을 때 되돌아갈 값이다.
        assertEquals("user01", result.getContent().get(0).getUserId());

        // 행마다 조회하면 페이지당 N 회다. 한 번에 모아 받는지, 그리고 **loginId** 를 넘기는지 고정한다.
        // (esntlId 로 조회하면 인자가 ESNTL_* 가 되어 이 단언이 red 다 — 조용한 0건을 여기서 잡는다.)
        verify(userRepository, times(1)).findByUserIdIn(Set.of("user01", "user02"));
    }

    @Test
    @DisplayName("이름을 찾지 못하면 지어내지 않는다 — 화면이 로그인 ID 로 되돌아갈 수 있게 비워 둔다")
    void getWorkReportList_leavesAuthorNameNullWhenUnknown() {
        authenticateAs("admin01", "ROLE_ADMIN");
        Pageable pageable = PageRequest.of(0, 10);
        WorkReport orphan = WorkReport.builder().rptpSn(3L).rptTtl("탈퇴자 보고").userId("gone01").build();
        when(workReportRepository.searchWorkReports(any(), any(), any(), any(), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(orphan), pageable, 1));
        when(userRepository.findByUserIdIn(any())).thenReturn(List.of());

        Page<WorkReportDto> result = workReportService.getWorkReportList(null, null, "", pageable);

        assertNull(result.getContent().get(0).getUserNm(), "'알 수 없음' 같은 값을 지어내지 않는다");
        assertEquals("gone01", result.getContent().get(0).getUserId());
    }

    @Test
    @DisplayName("작성자가 없는 행만 있으면 사용자 조회를 아예 하지 않는다")
    void getWorkReportList_skipsLookupWhenNoAuthors() {
        authenticateAs("admin01", "ROLE_ADMIN");
        Pageable pageable = PageRequest.of(0, 10);
        WorkReport blank = WorkReport.builder().rptpSn(4L).rptTtl("작성자 없음").build();
        when(workReportRepository.searchWorkReports(any(), any(), any(), any(), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(blank), pageable, 1));

        workReportService.getWorkReportList(null, null, "", pageable);

        verify(userRepository, never()).findByUserIdIn(any());
    }

    /** [2026-10-19] 보고 상태는 정하거나 바꾸는 처리 흐름이 없어 API 에서 걷었다. 남은 물리 컬럼은 앱이 쓰지 않는다. */
    @Test
    @DisplayName("보고 상태는 API 계약에 없고 남은 물리 컬럼의 매핑은 읽기 전용이다 — 없는 처리 흐름을 약속하지 않는다")
    void reportStatusIsRetiredAndRetainedColumnIsReadOnly() throws Exception {
        org.assertj.core.api.Assertions.assertThat(java.util.Arrays.stream(WorkReportDto.class.getDeclaredFields()).map(java.lang.reflect.Field::getName))
                .doesNotContain("rptSttsCd");
        jakarta.persistence.Column mapping =
                WorkReport.class.getDeclaredField("rptSttsCd").getAnnotation(jakarta.persistence.Column.class);
        org.assertj.core.api.Assertions.assertThat(mapping).as("rptSttsCd 매핑").isNotNull();
        org.assertj.core.api.Assertions.assertThat(mapping.insertable()).as("rptSttsCd 는 앱이 쓰지 않는다(insertable)").isFalse();
        org.assertj.core.api.Assertions.assertThat(mapping.updatable()).as("rptSttsCd 는 앱이 쓰지 않는다(updatable)").isFalse();
    }

    @Test
    @DisplayName("5-인자 목록 조회는 searchCnd 를 저장소 searchWorkReports 까지 전달한다")
    void getWorkReportList_forwardsSearchConditionToRepository() {
        authenticateAs("admin01", "ROLE_ADMIN");
        Pageable pageable = PageRequest.of(0, 10);
        when(workReportRepository.searchWorkReports(any(), eq("1"), eq("핵심"), eq("2"), eq(pageable)))
                .thenReturn(Page.empty(pageable));

        workReportService.getWorkReportList(null, "2", "1", "핵심", pageable);

        verify(workReportRepository).searchWorkReports(null, "1", "핵심", "2", pageable);
    }

    @Test
    @DisplayName("전체 열람 권한자도 mineOnly=true 면 본인 loginId 로 제한하고, 잘못된 searchCnd 는 400 이다")
    void getWorkReportList_honorsMineOnlyAndRejectsInvalidSearchCondition() {
        Pageable pageable = PageRequest.of(0, 10);
        authenticateWithPermissions("reader01", "WORK_RPT_READ", "WORK_RPT_READ_ALL");
        when(workReportRepository.searchWorkReports(eq("reader01"), isNull(), eq("핵심"), isNull(), eq(pageable)))
                .thenReturn(Page.empty(pageable));

        workReportService.getWorkReportList("otherUser", null, " ", "핵심", true, pageable);
        verify(workReportRepository).searchWorkReports("reader01", null, "핵심", null, pageable);

        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                workReportService.getWorkReportList(null, null, "9", "핵심", false, pageable))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        // 비보유자는 mineOnly=false 여도 본인 loginId 로 강제 스코프된다.
        authenticateWithPermissions("writer01", "WORK_RPT_READ");
        when(workReportRepository.searchWorkReports(eq("writer01"), eq("2"), eq("키"), isNull(), eq(pageable)))
                .thenReturn(Page.empty(pageable));
        workReportService.getWorkReportList("otherUser", null, "2", "키", false, pageable);
        verify(workReportRepository).searchWorkReports("writer01", "2", "키", null, pageable);
    }

    @Test
    void deleteWorkReport_rejectsStaleOrMissingVersion() {
        authenticateWithPermissions("writer", "WORK_RPT_DELETE");
        WorkReport entity = WorkReport.builder().rptpSn(1L).build();
        entity.setFrstRgtrId("writer");
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 2);
        when(workReportRepository.findById(1L)).thenReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> workReportService.deleteWorkReport(1L, 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> workReportService.deleteWorkReport(1L, null))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verify(workReportRepository, org.mockito.Mockito.never()).delete(any(WorkReport.class));
        org.mockito.Mockito.verifyNoInteractions(attachmentAssignmentPolicy);
    }
}
