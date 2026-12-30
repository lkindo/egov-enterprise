package nuri.business.service.docbox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.util.List;
import java.util.Optional;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTarget;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderRenameRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;
import org.springframework.test.util.ReflectionTestUtils;

class DocumentFolderServiceTest {

    private static final long BOX_SN = 10L;
    private static final long ROOT_SN = 100L;
    private static final long FOLDER_SN = 200L;

    private final DocumentBoxRepository boxes = mock(DocumentBoxRepository.class);
    private final DocumentBoxTargetRepository targets = mock(DocumentBoxTargetRepository.class);
    private final DocumentFolderRepository folders = mock(DocumentFolderRepository.class);
    private final StoredDocumentRepository documents = mock(StoredDocumentRepository.class);

    private DocumentFolderService service;
    private MockedStatic<SecurityUtil> securityUtil;

    @BeforeEach
    void setUp() {
        securityUtil = mockStatic(SecurityUtil.class);
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_WRITER"));
        securityUtil.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("writer"));
        DocumentBox box = DocumentBox.open("영업", null, 1024L * 1024, true);
        ReflectionTestUtils.setField(box, "docBoxSn", BOX_SN);
        given(boxes.findByIdForUpdate(BOX_SN)).willReturn(Optional.of(box));
        given(targets.findAccess(BOX_SN, "U_WRITER")).willReturn(List.of(DocumentBoxTarget.WRITE));
        service = new DocumentFolderService(boxes, targets, folders, documents);
    }

    @AfterEach
    void tearDown() {
        securityUtil.close();
    }

    @Test
    @DisplayName("폴더 생성은 상위 폴더·최대 깊이·최대 개수·중복 이름을 검증한 뒤 저장한다")
    void createDocumentFolderEnforcesLimitsAndUniqueness() {
        given(folders.findByDocFldrSnAndDocBoxSn(999L, BOX_SN)).willReturn(Optional.empty());
        assertCode(() -> service.createDocumentFolder(BOX_SN, new DocumentFolderCreateRequest(999L, "계약")),
                CommonErrorCode.INVALID_INPUT_VALUE);

        DocumentFolder deep = folder(300L, 200L, DocumentFolder.MAX_DEPTH, 0, "깊은폴더");
        given(folders.findByDocFldrSnAndDocBoxSn(300L, BOX_SN)).willReturn(Optional.of(deep));
        assertCode(() -> service.createDocumentFolder(BOX_SN, new DocumentFolderCreateRequest(300L, "더깊음")),
                CommonErrorCode.INVALID_INPUT_VALUE);

        DocumentFolder root = rootFolder();
        given(folders.findByDocFldrSnAndDocBoxSn(ROOT_SN, BOX_SN)).willReturn(Optional.of(root));
        given(folders.countByDocBoxSn(BOX_SN)).willReturn((long) DocumentFolderService.MAX_FOLDERS + 1);
        assertCode(() -> service.createDocumentFolder(BOX_SN, new DocumentFolderCreateRequest(ROOT_SN, "계약")),
                CommonErrorCode.RESOURCE_IN_USE);

        given(folders.countByDocBoxSn(BOX_SN)).willReturn(5L);
        DocumentFolder duplicate = folder(FOLDER_SN, ROOT_SN, 1, 0, "계약");
        given(folders.findByUpDocFldrSnAndFldrNm(ROOT_SN, "계약")).willReturn(Optional.of(duplicate));
        assertCode(() -> service.createDocumentFolder(BOX_SN, new DocumentFolderCreateRequest(ROOT_SN, " 계약 ")),
                CommonErrorCode.INVALID_INPUT_VALUE);

        given(folders.findByUpDocFldrSnAndFldrNm(ROOT_SN, "신규")).willReturn(Optional.empty());
        given(folders.save(any(DocumentFolder.class))).willAnswer(call -> {
            DocumentFolder saved = call.getArgument(0);
            ReflectionTestUtils.setField(saved, "docFldrSn", 201L);
            return saved;
        });

        assertThat(service.createDocumentFolder(BOX_SN, new DocumentFolderCreateRequest(ROOT_SN, " 신규 "))).isEqualTo(201L);
    }

    @Test
    @DisplayName("폴더 이름 변경은 루트·구버전·동일 부모 중복을 거부하고 이름을 갱신한다")
    void renameDocumentFolderValidatesAndRenames() {
        DocumentFolder root = rootFolder();
        given(folders.findByDocFldrSnAndDocBoxSn(ROOT_SN, BOX_SN)).willReturn(Optional.of(root));
        assertCode(() -> service.renameDocumentFolder(BOX_SN, ROOT_SN, new DocumentFolderRenameRequest(0, "변경")),
                CommonErrorCode.RESOURCE_IN_USE);

        DocumentFolder folder = folder(FOLDER_SN, ROOT_SN, 1, 2, "기존");
        given(folders.findByDocFldrSnAndDocBoxSn(FOLDER_SN, BOX_SN)).willReturn(Optional.of(folder));
        assertCode(() -> service.renameDocumentFolder(BOX_SN, FOLDER_SN, new DocumentFolderRenameRequest(1, "변경")),
                CommonErrorCode.CONCURRENT_MODIFICATION);

        DocumentFolder sibling = folder(202L, ROOT_SN, 1, 0, "중복");
        given(folders.findByUpDocFldrSnAndFldrNm(ROOT_SN, "중복")).willReturn(Optional.of(sibling));
        assertCode(() -> service.renameDocumentFolder(BOX_SN, FOLDER_SN, new DocumentFolderRenameRequest(2, " 중복 ")),
                CommonErrorCode.INVALID_INPUT_VALUE);

        given(folders.findByUpDocFldrSnAndFldrNm(ROOT_SN, "새이름")).willReturn(Optional.empty());
        service.renameDocumentFolder(BOX_SN, FOLDER_SN, new DocumentFolderRenameRequest(2, " 새이름 "));
        assertThat(folder.getFldrNm()).isEqualTo("새이름");
    }

    @Test
    @DisplayName("폴더 삭제는 비어 있지 않으면 거부하고, 비어 있으면 휴지통 문서를 루트로 옮긴 뒤 삭제한다")
    void deleteDocumentFolderMovesTrashToRootBeforeDeleting() {
        DocumentFolder folder = folder(FOLDER_SN, ROOT_SN, 1, 0, "기존");
        given(folders.findByDocFldrSnAndDocBoxSn(FOLDER_SN, BOX_SN)).willReturn(Optional.of(folder));

        given(folders.existsByUpDocFldrSn(FOLDER_SN)).willReturn(true);
        assertCode(() -> service.deleteDocumentFolder(BOX_SN, FOLDER_SN, 0), CommonErrorCode.RESOURCE_IN_USE);
        verify(folders, never()).deleteById(any());

        given(folders.existsByUpDocFldrSn(FOLDER_SN)).willReturn(false);
        given(documents.existsByDocFldrSnAndDelDtIsNull(FOLDER_SN)).willReturn(true);
        assertCode(() -> service.deleteDocumentFolder(BOX_SN, FOLDER_SN, 0), CommonErrorCode.RESOURCE_IN_USE);

        given(documents.existsByDocFldrSnAndDelDtIsNull(FOLDER_SN)).willReturn(false);
        DocumentFolder root = rootFolder();
        given(folders.findByDocBoxSnAndUpDocFldrSnIsNull(BOX_SN)).willReturn(Optional.of(root));

        service.deleteDocumentFolder(BOX_SN, FOLDER_SN, 0);

        org.mockito.InOrder order = org.mockito.Mockito.inOrder(documents, folders);
        order.verify(documents).moveTrashToRoot(eq(FOLDER_SN), eq(ROOT_SN), eq("writer"), any());
        order.verify(folders).deleteById(FOLDER_SN);
    }

    private static DocumentFolder rootFolder() {
        DocumentFolder root = DocumentFolder.rootOf(BOX_SN);
        ReflectionTestUtils.setField(root, "docFldrSn", ROOT_SN);
        ReflectionTestUtils.setField(root, "version", 0);
        return root;
    }

    private static DocumentFolder folder(long sn, long parentSn, int depth, int version, String name) {
        DocumentFolder folder = DocumentFolder.rootOf(BOX_SN);
        ReflectionTestUtils.setField(folder, "docFldrSn", sn);
        ReflectionTestUtils.setField(folder, "upDocFldrSn", parentSn);
        ReflectionTestUtils.setField(folder, "fldrDpth", depth);
        ReflectionTestUtils.setField(folder, "version", version);
        folder.rename(name);
        return folder;
    }

    private static void assertCode(Runnable action, CommonErrorCode expected) {
        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", expected);
    }
}
