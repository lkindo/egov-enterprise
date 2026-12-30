package nuri.business.service.docbox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.util.List;
import java.util.Optional;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTarget;
import nuri.business.domain.docbox.DocumentBoxTarget.Kind;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.docbox.dto.DocumentBoxAdminDetailDto;
import nuri.business.service.docbox.dto.DocumentBoxAdminDto;
import nuri.business.service.docbox.dto.DocumentBoxSaveRequest;
import nuri.business.service.docbox.dto.DocumentBoxSaveRequest.DocumentBoxTargetInput;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.mockito.MockedStatic;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.util.ReflectionTestUtils;

class DocumentBoxAdminServiceTest {

    private static final long BOX_SN = 10L;
    private static final long MB = 1024L * 1024;

    private final DocumentBoxRepository boxes = mock(DocumentBoxRepository.class);
    private final DocumentBoxTargetRepository targets = mock(DocumentBoxTargetRepository.class);
    private final DocumentFolderRepository folders = mock(DocumentFolderRepository.class);
    private final StoredDocumentRepository documents = mock(StoredDocumentRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final DeptManageRepository departments = mock(DeptManageRepository.class);
    private final SensitiveAuditPort audit = mock(SensitiveAuditPort.class);

    private DocumentBoxAdminService service;
    private MockedStatic<SecurityUtil> securityUtil;

    @BeforeEach
    void setUp() {
        securityUtil = mockStatic(SecurityUtil.class);
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_ADMIN"));
        service = new DocumentBoxAdminService(boxes, targets, folders, documents, users, departments, audit);
    }

    @AfterEach
    void tearDown() {
        securityUtil.close();
    }

    @Test
    @DisplayName("관리 목록은 DOC_BOX_READ 권한을 확인하고 집계 행을 DTO 로 변환한다")
    void getDocumentBoxesChecksPermissionAndMapsRows() {
        PageRequest page = PageRequest.of(0, 10);
        given(boxes.findForAdmin(page)).willReturn(new PageImpl<>(List.of(
                new DocumentBoxRepository.AdminRow(BOX_SN, "영업", "Y", MB, 2048L, 3L, 2L))));

        Page<DocumentBoxAdminDto> result = service.getDocumentBoxes(page);

        securityUtil.verify(() -> SecurityUtil.assertPermission("DOC_BOX_READ"));
        assertThat(result.getContent()).singleElement().satisfies(dto -> {
            assertThat(dto.docBoxSn()).isEqualTo(BOX_SN);
            assertThat(dto.docBoxNm()).isEqualTo("영업");
            assertThat(dto.usedSz()).isEqualTo(2048L);
            assertThat(dto.documents()).isEqualTo(3L);
            assertThat(dto.targets()).isEqualTo(2L);
        });
    }

    @Test
    @DisplayName("관리 상세는 없는 문서함에 404 를 던지고 사용자·부서 조직명을 구분해 담는다")
    void getDocumentBoxDistinguishesUserAndDepartmentNames() {
        given(boxes.findById(99L)).willReturn(Optional.empty());
        assertCode(() -> service.getDocumentBox(99L), CommonErrorCode.RESOURCE_NOT_FOUND);

        DocumentBox box = box(BOX_SN, 2, "영업", true);
        given(boxes.findById(BOX_SN)).willReturn(Optional.of(box));
        given(boxes.usedBytes(BOX_SN)).willReturn(512L);
        given(targets.findLines(BOX_SN)).willReturn(List.of(
                new DocumentBoxTargetRepository.Line("USER", null, "U_1", "WRITE", null, "홍길동", "영업팀"),
                new DocumentBoxTargetRepository.Line("DEPT", "D_1", null, "READ", "법무팀", null, null)));

        DocumentBoxAdminDetailDto detail = service.getDocumentBox(BOX_SN);

        assertThat(detail.version()).isEqualTo(2);
        assertThat(detail.usedSz()).isEqualTo(512L);
        assertThat(detail.targets()).hasSize(2);
        assertThat(detail.targets().get(0).ognzNm()).isEqualTo("영업팀");
        assertThat(detail.targets().get(0).writes()).isTrue();
        assertThat(detail.targets().get(1).ognzNm()).isEqualTo("법무팀");
        assertThat(detail.targets().get(1).writes()).isFalse();
    }

    @Test
    @DisplayName("문서함 생성은 대상 유효성 규칙과 중복 이름을 검증한다")
    void createDocumentBoxValidatesTargetsAndName() {
        assertCode(() -> service.createDocumentBox(request(null, "영업", List.of(
                new DocumentBoxTargetInput(Kind.ALL, "D_1", false)))), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.createDocumentBox(request(null, "영업", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, " ", true)))), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.createDocumentBox(request(null, "영업", List.of(
                new DocumentBoxTargetInput(Kind.ALL, null, true)))), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.createDocumentBox(request(null, "영업", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_1", true),
                new DocumentBoxTargetInput(Kind.DEPT, "D_1", false)))), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.createDocumentBox(request(null, "영업", List.of(
                new DocumentBoxTargetInput(Kind.ALL, null, false)))), CommonErrorCode.INVALID_INPUT_VALUE);

        User admin = activeUser("U_ADMIN", "D_ADMIN");
        given(users.findByEsntlIdForUpdate("U_ADMIN")).willReturn(Optional.of(admin));
        given(departments.findByIdForUpdate("D_MISSING")).willReturn(Optional.empty());
        assertCode(() -> service.createDocumentBox(request(null, "영업", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_MISSING", true)))), CommonErrorCode.INVALID_INPUT_VALUE);

        DeptManage sales = mock(DeptManage.class);
        given(departments.findByIdForUpdate("D_SALES")).willReturn(Optional.of(sales));
        DocumentBox existing = box(99L, 0, "영업", true);
        given(boxes.findByDocBoxNm("영업")).willReturn(Optional.of(existing));
        assertCode(() -> service.createDocumentBox(request(null, " 영업 ", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_SALES", true)))), CommonErrorCode.DUPLICATE_RESOURCE);
    }

    @Test
    @DisplayName("문서함 생성은 루트 폴더와 대상·감사 기록을 함께 저장한다")
    void createDocumentBoxSavesRootFolderTargetsAndAudit() {
        User admin = activeUser("U_ADMIN", "D_ADMIN");
        User writer = activeUser("U_WRITER", "D_SALES");
        DeptManage sales = mock(DeptManage.class);
        given(users.findByEsntlIdForUpdate("U_ADMIN")).willReturn(Optional.of(admin));
        given(users.findByEsntlIdForUpdate("U_WRITER")).willReturn(Optional.of(writer));
        given(departments.findByIdForUpdate("D_SALES")).willReturn(Optional.of(sales));
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq("DOC_READ"), any())).willReturn(List.of("U_WRITER"));
        given(boxes.findByDocBoxNm("영업")).willReturn(Optional.empty());
        given(boxes.saveAndFlush(any(DocumentBox.class))).willAnswer(call -> {
            DocumentBox saved = call.getArgument(0);
            ReflectionTestUtils.setField(saved, "docBoxSn", BOX_SN);
            return saved;
        });

        Long created = service.createDocumentBox(request(null, " 영업 ", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_SALES", true),
                new DocumentBoxTargetInput(Kind.USER, "U_WRITER", true))));

        securityUtil.verify(() -> SecurityUtil.assertPermission("DOC_BOX_CREATE"));
        assertThat(created).isEqualTo(BOX_SN);
        verify(folders).save(any(DocumentFolder.class));
        org.mockito.ArgumentCaptor<DocumentBoxTarget> targetCaptor = org.mockito.ArgumentCaptor.forClass(DocumentBoxTarget.class);
        verify(targets, org.mockito.Mockito.times(2)).save(targetCaptor.capture());
        assertThat(targetCaptor.getAllValues())
                .extracting(DocumentBoxTarget::getTrgtSeCd, DocumentBoxTarget::targetId, DocumentBoxTarget::writes)
                .containsExactlyInAnyOrder(
                        org.assertj.core.groups.Tuple.tuple("DEPT", "D_SALES", true),
                        org.assertj.core.groups.Tuple.tuple("USER", "U_WRITER", true));
        verify(audit).recordMutation("DOC_BOX_TARGET_ADD", BOX_SN + "/DEPT:D_SALES/WRITE");
        verify(audit).recordMutation("DOC_BOX_TARGET_ADD", BOX_SN + "/USER:U_WRITER/WRITE");
    }

    @Test
    @DisplayName("문서함 수정은 자기에게 새로 열리는 변경과 구버전을 막고, 대상 변경을 감사 기록한다")
    void updateDocumentBoxBlocksSelfOpeningAndAuditsChanges() {
        User admin = activeUser("U_ADMIN", "D_ADMIN");
        User writer = activeUser("U_WRITER", "D_SALES");
        DeptManage sales = mock(DeptManage.class);
        DeptManage adminDept = mock(DeptManage.class);
        given(users.findByEsntlIdForUpdate("U_ADMIN")).willReturn(Optional.of(admin));
        given(users.findByEsntlIdForUpdate("U_WRITER")).willReturn(Optional.of(writer));
        given(departments.findByIdForUpdate("D_SALES")).willReturn(Optional.of(sales));
        given(departments.findByIdForUpdate("D_ADMIN")).willReturn(Optional.of(adminDept));
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq("DOC_READ"), any())).willReturn(List.of("U_ADMIN", "U_WRITER"));

        DocumentBox box = box(BOX_SN, 3, "영업", true);
        given(boxes.findByIdForUpdate(BOX_SN)).willReturn(Optional.of(box));
        DocumentBoxTarget currentSales = DocumentBoxTarget.of(BOX_SN, Kind.DEPT, "D_SALES", true);
        DocumentBoxTarget currentLegal = DocumentBoxTarget.of(BOX_SN, Kind.DEPT, "D_LEGAL", false);
        given(targets.findByDocBoxSnOrderByDocBoxTrgtSnAsc(BOX_SN)).willReturn(List.of(currentSales, currentLegal));

        assertCode(() -> service.updateDocumentBox(BOX_SN, request(2, "영업", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_SALES", true)))), CommonErrorCode.CONCURRENT_MODIFICATION);

        assertCode(() -> service.updateDocumentBox(BOX_SN, request(3, "영업", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_SALES", true),
                new DocumentBoxTargetInput(Kind.DEPT, "D_ADMIN", false)))), CommonErrorCode.INVALID_INPUT_VALUE);

        assertCode(() -> service.updateDocumentBox(BOX_SN, request(3, "영업", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_SALES", true),
                new DocumentBoxTargetInput(Kind.ALL, null, false)))), CommonErrorCode.INVALID_INPUT_VALUE);

        given(boxes.findByDocBoxNm("영업개편")).willReturn(Optional.empty());
        service.updateDocumentBox(BOX_SN, request(3, " 영업개편 ", List.of(
                new DocumentBoxTargetInput(Kind.DEPT, "D_SALES", false),
                new DocumentBoxTargetInput(Kind.USER, "U_WRITER", true))));

        assertThat(box.getDocBoxNm()).isEqualTo("영업개편");
        assertThat(currentSales.writes()).isFalse();
        verify(targets).delete(currentLegal);
        verify(audit).recordMutation("DOC_BOX_TARGET_CHANGE", BOX_SN + "/DEPT:D_SALES/READ");
        verify(audit).recordMutation("DOC_BOX_TARGET_REMOVE", BOX_SN + "/DEPT:D_LEGAL/READ");
        verify(audit).recordMutation("DOC_BOX_TARGET_ADD", BOX_SN + "/USER:U_WRITER/WRITE");
        verify(boxes).touch(box);
    }

    @Test
    @DisplayName("문서함 삭제는 문서·휴지통이 비었을 때만 깊은 폴더부터 지우고 감사 기록을 남긴다")
    void deleteDocumentBoxRequiresEmptyAndDeletesDeepestFirst() {
        DocumentBox box = box(BOX_SN, 1, "영업", true);
        given(boxes.findByIdForUpdate(BOX_SN)).willReturn(Optional.of(box));

        assertCode(() -> service.deleteDocumentBox(BOX_SN, 0), CommonErrorCode.CONCURRENT_MODIFICATION);

        given(documents.existsByDocBoxSn(BOX_SN)).willReturn(true);
        assertCode(() -> service.deleteDocumentBox(BOX_SN, 1), CommonErrorCode.RESOURCE_IN_USE);
        verify(boxes, never()).delete(any());

        given(documents.existsByDocBoxSn(BOX_SN)).willReturn(false);
        service.deleteDocumentBox(BOX_SN, 1);

        securityUtil.verify(() -> SecurityUtil.assertPermission("DOC_BOX_DELETE"), org.mockito.Mockito.times(3));
        InOrder order = inOrder(targets, folders, boxes, audit);
        order.verify(targets).removeAll(BOX_SN);
        for (int depth = DocumentFolder.MAX_DEPTH; depth >= 0; depth--) {
            order.verify(folders).removeAt(BOX_SN, depth);
        }
        order.verify(boxes).delete(box);
        order.verify(audit).recordMutation("DOC_BOX_DELETE", Long.toString(BOX_SN));
    }

    private static DocumentBoxSaveRequest request(Integer version, String name, List<DocumentBoxTargetInput> targets) {
        return new DocumentBoxSaveRequest(version, name, " 설명 ", MB, "Y", targets);
    }

    private static DocumentBox box(long sn, int version, String name, boolean inUse) {
        DocumentBox box = DocumentBox.open(name, null, MB, inUse);
        ReflectionTestUtils.setField(box, "docBoxSn", sn);
        ReflectionTestUtils.setField(box, "version", version);
        return box;
    }

    private static User activeUser(String esntlId, String ognzId) {
        User user = mock(User.class);
        given(user.getEsntlId()).willReturn(esntlId);
        given(user.getUserSttsCd()).willReturn("P");
        given(user.getOgnzId()).willReturn(ognzId);
        given(user.getUserNm()).willReturn("이름-" + esntlId);
        return user;
    }

    private static void assertCode(Runnable action, CommonErrorCode expected) {
        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", expected);
    }
}
