package nuri.business.service.docbox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.verify;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTarget;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.DocumentVersion;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.domain.docbox.StoredDocument;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentVersionRequest;
import nuri.business.service.file.FileService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

class DocumentUploadServiceTest {

    private static final long BOX_SN = 10L;
    private static final long FOLDER_SN = 100L;
    private static final long DOC_SN = 200L;
    private static final long MB = 1024L * 1024;

    private final DocumentBoxRepository boxes = mock(DocumentBoxRepository.class);
    private final DocumentBoxTargetRepository targets = mock(DocumentBoxTargetRepository.class);
    private final DocumentFolderRepository folders = mock(DocumentFolderRepository.class);
    private final StoredDocumentRepository documents = mock(StoredDocumentRepository.class);
    private final DocumentVersionRepository versions = mock(DocumentVersionRepository.class);
    private final FileService fileService = mock(FileService.class);

    private DocumentUploadService service;
    private MockedStatic<SecurityUtil> securityUtil;

    @BeforeEach
    void setUp() {
        securityUtil = mockStatic(SecurityUtil.class);
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_WRITER"));
        given(targets.findAccess(BOX_SN, "U_WRITER")).willReturn(List.of(DocumentBoxTarget.WRITE));
        DocumentBox box = box();
        given(boxes.findById(BOX_SN)).willReturn(Optional.of(box));
        given(boxes.findByIdForUpdate(BOX_SN)).willReturn(Optional.of(box));
        service = new DocumentUploadService(boxes, targets, folders, documents, versions, fileService, new CallbackTxManager());
    }

    @AfterEach
    void tearDown() {
        securityUtil.close();
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    @DisplayName("문서 등록은 폴더 누락·한도 초과를 거부하고, 쓰기 실패 시 준비 파일을 보상한다")
    void createDocumentValidatesRoomAndCompensatesOnRollback() throws Exception {
        MockMultipartFile file = new MockMultipartFile("file", "plan.txt", "text/plain", "hello".getBytes(StandardCharsets.UTF_8));
        given(folders.findDocBoxSn(999L)).willReturn(Optional.empty());
        assertCode(() -> service.createDocument(new DocumentCreateRequest(999L, "제목", null), file),
                CommonErrorCode.RESOURCE_NOT_FOUND);

        given(folders.findDocBoxSn(FOLDER_SN)).willReturn(Optional.of(BOX_SN));
        given(boxes.usedBytes(BOX_SN)).willReturn(MB);
        assertThatThrownBy(() -> service.createDocument(new DocumentCreateRequest(FOLDER_SN, "제목", null), file))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE)
                .hasMessageContaining("문서함의 저장 한도(1MB)");

        given(boxes.usedBytes(BOX_SN)).willReturn(0L);
        FileService.PreparedBoardUpload prepared = mock(FileService.PreparedBoardUpload.class);
        given(fileService.prepareOutsidePersonalQuota(file)).willReturn(prepared);
        given(fileService.commitPreparedBoardUpload(prepared)).willReturn(77L);
        given(folders.findByDocFldrSnAndDocBoxSn(FOLDER_SN, BOX_SN)).willReturn(Optional.empty());

        assertCode(() -> service.createDocument(new DocumentCreateRequest(FOLDER_SN, "제목", null), file),
                CommonErrorCode.INVALID_INPUT_VALUE);
        verify(fileService).compensatePreparedBoardUpload(eq(prepared), any(IllegalStateException.class));
    }

    @Test
    @DisplayName("문서 등록과 새 버전 등록은 정상 흐름에서 문서·버전을 저장한다")
    void createDocumentAndVersionSaveEntities() throws Exception {
        MockMultipartFile file = new MockMultipartFile("file", "plan.txt", "text/plain", "hello".getBytes(StandardCharsets.UTF_8));
        DocumentFolder folder = folder();
        given(folders.findDocBoxSn(FOLDER_SN)).willReturn(Optional.of(BOX_SN));
        given(folders.findByDocFldrSnAndDocBoxSn(FOLDER_SN, BOX_SN)).willReturn(Optional.of(folder));
        given(boxes.usedBytes(BOX_SN)).willReturn(0L);
        FileService.PreparedBoardUpload prepared = mock(FileService.PreparedBoardUpload.class);
        given(fileService.prepareOutsidePersonalQuota(file)).willReturn(prepared);
        given(fileService.commitPreparedBoardUpload(prepared)).willReturn(77L);
        given(documents.saveAndFlush(any(StoredDocument.class))).willAnswer(call -> {
            StoredDocument saved = call.getArgument(0);
            ReflectionTestUtils.setField(saved, "kpngDocSn", DOC_SN);
            return saved;
        });

        Long createdId = service.createDocument(new DocumentCreateRequest(FOLDER_SN, " 기획서 ", " "), file);
        assertThat(createdId).isEqualTo(DOC_SN);
        verify(versions).save(any(DocumentVersion.class));

        StoredDocument doc = StoredDocument.first(folder, "기획서", null);
        ReflectionTestUtils.setField(doc, "kpngDocSn", DOC_SN);
        ReflectionTestUtils.setField(doc, "version", 0);
        given(documents.findDocBoxSn(DOC_SN)).willReturn(Optional.of(BOX_SN));
        given(documents.findById(DOC_SN)).willReturn(Optional.of(doc));

        assertThat(service.createDocumentVersion(DOC_SN, new DocumentVersionRequest(0, " 수정 "), file)).isEqualTo(2);
        verify(versions, org.mockito.Mockito.times(2)).save(any(DocumentVersion.class));

        ReflectionTestUtils.setField(doc, "verSeq", StoredDocument.MAX_VERSIONS);
        assertCode(() -> service.createDocumentVersion(DOC_SN, new DocumentVersionRequest(0, "초과"), file),
                CommonErrorCode.RESOURCE_IN_USE);
    }

    private static DocumentBox box() {
        DocumentBox box = DocumentBox.open("영업", null, MB, true);
        ReflectionTestUtils.setField(box, "docBoxSn", BOX_SN);
        return box;
    }

    private static DocumentFolder folder() {
        DocumentFolder folder = DocumentFolder.rootOf(BOX_SN);
        ReflectionTestUtils.setField(folder, "docFldrSn", FOLDER_SN);
        return folder;
    }

    @FunctionalInterface
    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    private static void assertCode(ThrowingRunnable action, CommonErrorCode expected) {
        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", expected);
    }

    private static final class CallbackTxManager implements PlatformTransactionManager {
        @Override
        public TransactionStatus getTransaction(TransactionDefinition definition) {
            TransactionSynchronizationManager.initSynchronization();
            return new SimpleTransactionStatus();
        }

        @Override
        public void commit(TransactionStatus status) {
            try {
                TransactionSynchronizationManager.getSynchronizations()
                        .forEach(sync -> sync.afterCompletion(TransactionSynchronization.STATUS_COMMITTED));
            } finally {
                TransactionSynchronizationManager.clearSynchronization();
            }
        }

        @Override
        public void rollback(TransactionStatus status) {
            try {
                TransactionSynchronizationManager.getSynchronizations()
                        .forEach(sync -> sync.afterCompletion(TransactionSynchronization.STATUS_ROLLED_BACK));
            } finally {
                TransactionSynchronizationManager.clearSynchronization();
            }
        }
    }
}
