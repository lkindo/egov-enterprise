package nuri.business.service.docbox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.verify;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTarget;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.domain.docbox.StoredDocument;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.docbox.dto.DocumentBoxDto;
import nuri.business.service.docbox.dto.DocumentBoxViewDto;
import nuri.business.service.docbox.dto.DocumentDto;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentUpdateRequest;
import nuri.business.service.docbox.dto.DocumentSummaryDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.MockedStatic;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.test.util.ReflectionTestUtils;

class DocumentServiceTest {

    private static final long BOX_SN = 10L;
    private static final long ROOT_SN = 100L;
    private static final long DOC_SN = 200L;

    private final DocumentBoxRepository boxes = mock(DocumentBoxRepository.class);
    private final DocumentBoxTargetRepository targets = mock(DocumentBoxTargetRepository.class);
    private final DocumentFolderRepository folders = mock(DocumentFolderRepository.class);
    private final StoredDocumentRepository documents = mock(StoredDocumentRepository.class);
    private final DocumentVersionRepository versions = mock(DocumentVersionRepository.class);

    private DocumentService service;
    private MockedStatic<SecurityUtil> securityUtil;

    @BeforeEach
    void setUp() {
        securityUtil = mockStatic(SecurityUtil.class);
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_ACTOR"));
        service = new DocumentService(boxes, targets, folders, documents, versions);
    }

    @AfterEach
    void tearDown() {
        securityUtil.close();
    }

    @Test
    @DisplayName("문서함 목록은 쓰기 대상이면서 사용 중일 때만 writable 을 true 로 돌려준다")
    void getDocumentBoxesComputesWritableFromWriteCountAndUseYn() {
        given(boxes.findReadable("U_ACTOR", null)).willReturn(List.of(
                new DocumentBoxRepository.Row(1L, "활성", null, "Y", 1024L, 100L, 1L, 1L),
                new DocumentBoxRepository.Row(2L, "미사용", null, "N", 1024L, 100L, 1L, 1L),
                new DocumentBoxRepository.Row(3L, "읽기전용", null, "Y", 1024L, 100L, 1L, 0L)));

        List<DocumentBoxDto> result = service.getDocumentBoxes();

        assertThat(result).extracting(DocumentBoxDto::writable).containsExactly(true, false, false);
    }

    @Test
    @DisplayName("문서함 상세는 없는 경우 404 를 던지고 폴더 목록을 함께 돌려준다")
    void getDocumentBoxReturnsBoxAndFolders() {
        given(boxes.findReadable("U_ACTOR", BOX_SN)).willReturn(List.of());
        assertCode(() -> service.getDocumentBox(BOX_SN), CommonErrorCode.RESOURCE_NOT_FOUND);

        given(boxes.findReadable("U_ACTOR", BOX_SN)).willReturn(List.of(
                new DocumentBoxRepository.Row(BOX_SN, "영업", "설명", "Y", 1024L, 0L, 0L, 1L)));
        given(folders.findRows(BOX_SN)).willReturn(List.of(
                new DocumentFolderRepository.Row(ROOT_SN, 0, null, "맨 위 폴더", 0, 2L)));

        DocumentBoxViewDto view = service.getDocumentBox(BOX_SN);

        assertThat(view.box().docBoxNm()).isEqualTo("영업");
        assertThat(view.folders()).hasSize(1);
    }

    @Test
    @DisplayName("문서 목록은 LIKE 와일드카드를 이스케이프하고, 휴지통은 삭제일 역순과 첨부 숨김을 적용한다")
    void getDocumentsEscapesKeywordAndHidesTrashAttachment() {
        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of(DocumentBoxTarget.WRITE));
        LocalDateTime deletedAt = LocalDateTime.of(2026, 11, 1, 10, 0);
        given(documents.search(eq("U_ACTOR"), eq(BOX_SN), eq(null), eq(true), eq("%a!%b!_c!!%"), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(new StoredDocumentRepository.Row(
                        DOC_SN, 1, "문서", BOX_SN, "영업", ROOT_SN, "맨 위 폴더", null, 1, "a.txt", 10L, 77L, "홍길동", deletedAt, deletedAt))));

        Page<DocumentSummaryDto> trash = service.getDocuments(BOX_SN, null, true, " A%b_c! ", PageRequest.of(0, 20));

        ArgumentCaptor<Pageable> pageableCaptor = ArgumentCaptor.forClass(Pageable.class);
        verify(documents).search(eq("U_ACTOR"), eq(BOX_SN), eq(null), eq(true), eq("%a!%b!_c!!%"), pageableCaptor.capture());
        assertThat(pageableCaptor.getValue().getSort().getOrderFor("delDt")).extracting(Sort.Order::getDirection)
                .isEqualTo(Sort.Direction.DESC);
        assertThat(trash.getContent()).singleElement().satisfies(dto -> {
            assertThat(dto.atchFileSn()).isNull();
            assertThat(dto.fldrNm()).isNull();
            assertThat(dto.purgeDt()).isEqualTo(deletedAt.plusDays(StoredDocument.TRASH_DAYS));
        });
    }

    @Test
    @DisplayName("상세 조회는 휴지통 문서를 읽기 대상에게 숨기고, 쓰기 대상에게도 파일 번호를 비운다")
    void getDocumentGuardsTrashedVisibilityAndAttachment() {
        LocalDateTime deletedAt = LocalDateTime.of(2026, 11, 1, 10, 0);
        StoredDocument trashed = document(1, deletedAt);
        DocumentBox activeBox = box("Y");
        given(documents.findById(DOC_SN)).willReturn(Optional.of(trashed));
        given(boxes.findById(BOX_SN)).willReturn(Optional.of(activeBox));
        given(versions.findLines(DOC_SN)).willReturn(List.of(
                new DocumentVersionRepository.Line(1, "a.txt", 10L, 77L, null, "홍길동", deletedAt)));

        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of(DocumentBoxTarget.READ));
        assertCode(() -> service.getDocument(DOC_SN), CommonErrorCode.RESOURCE_NOT_FOUND);

        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of(DocumentBoxTarget.WRITE));
        DocumentDto dto = service.getDocument(DOC_SN);

        assertThat(dto.writable()).isTrue();
        assertThat(dto.versions()).singleElement().satisfies(version -> assertThat(version.atchFileSn()).isNull());
    }

    @Test
    @DisplayName("수정·휴지통 이동·복원은 상태와 버전·폴더 소속을 검증한다")
    void updateDiscardAndRestoreValidateStateAndFolder() {
        DocumentBox activeBox = box("Y");
        given(documents.findDocBoxSn(DOC_SN)).willReturn(Optional.of(BOX_SN));
        given(boxes.findByIdForUpdate(BOX_SN)).willReturn(Optional.of(activeBox));
        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of(DocumentBoxTarget.WRITE));

        StoredDocument doc = document(0, null);
        given(documents.findById(DOC_SN)).willReturn(Optional.of(doc));
        given(folders.findByDocFldrSnAndDocBoxSn(999L, BOX_SN)).willReturn(Optional.empty());
        assertCode(() -> service.updateDocument(DOC_SN, new DocumentUpdateRequest(0, 999L, "제목", null)),
                CommonErrorCode.INVALID_INPUT_VALUE);

        DocumentFolder targetFolder = rootFolder();
        given(folders.findByDocFldrSnAndDocBoxSn(ROOT_SN, BOX_SN)).willReturn(Optional.of(targetFolder));
        service.updateDocument(DOC_SN, new DocumentUpdateRequest(0, ROOT_SN, " 새제목 ", " "));
        assertThat(doc.getDocTtl()).isEqualTo("새제목");
        assertThat(doc.getDocCn()).isNull();

        assertCode(() -> service.restoreDocument(DOC_SN, 0), CommonErrorCode.RESOURCE_IN_USE);

        service.discardDocument(DOC_SN, 0);
        assertThat(doc.trashed()).isTrue();
        assertCode(() -> service.updateDocument(DOC_SN, new DocumentUpdateRequest(0, ROOT_SN, "x", null)),
                CommonErrorCode.RESOURCE_IN_USE);

        assertCode(() -> service.restoreDocument(DOC_SN, 1), CommonErrorCode.CONCURRENT_MODIFICATION);
        service.restoreDocument(DOC_SN, 0);
        assertThat(doc.trashed()).isFalse();
    }

    private static DocumentFolder rootFolder() {
        DocumentFolder root = DocumentFolder.rootOf(BOX_SN);
        ReflectionTestUtils.setField(root, "docFldrSn", ROOT_SN);
        return root;
    }

    private static DocumentBox box(String useYn) {
        DocumentBox box = DocumentBox.open("영업", null, 1024L * 1024, "Y".equals(useYn));
        ReflectionTestUtils.setField(box, "docBoxSn", BOX_SN);
        return box;
    }

    private static StoredDocument document(int version, LocalDateTime delDt) {
        StoredDocument doc = StoredDocument.first(rootFolder(), "제목", "설명");
        ReflectionTestUtils.setField(doc, "kpngDocSn", DOC_SN);
        ReflectionTestUtils.setField(doc, "version", version);
        if (delDt != null) {
            doc.discard(delDt);
        }
        return doc;
    }

    private static void assertCode(Runnable action, CommonErrorCode expected) {
        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", expected);
    }
}
