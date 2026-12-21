package nuri.business.service.file;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;
import nuri.business.domain.file.FileDetail;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import nuri.foundation.core.storage.FileStorageService;
import org.springframework.test.util.ReflectionTestUtils;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.Resource;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

class FileUploadTransactionBoundaryTest {

    @TempDir Path directory;
    private final FileMasterRepository masters = mock(FileMasterRepository.class);
    private final FileDetailRepository details = mock(FileDetailRepository.class);
    private final FileAccessPolicy policy = mock(FileAccessPolicy.class);
    private final DurableWorkPort work = mock(DurableWorkPort.class);
    private final ObjectMapper mapper = JsonMapper.builder().build();
    private final RecordingTransactionManager txManager = new RecordingTransactionManager();

    private LocalFileStorageService storage;
    private FileService fileService;
    private FileMaster master;

    @BeforeEach
    void setUp() {
        storage = spy(new LocalFileStorageService(directory.toString()));
        fileService = new FileService(masters, details, storage, policy, work, mapper, txManager);
        master = new FileMaster(123L);
        given(masters.save(any(FileMaster.class))).willReturn(master);
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.of(master));
    }

    @Test
    void standaloneUploadRunsStorageIoOutsideTransactionsAndPersistsDetailsInShortTransaction() throws Exception {
        List<Boolean> txStatesDuringStore = new ArrayList<>();
        List<String> storedNames = new ArrayList<>();
        doAnswer(inv -> {
            txStatesDuringStore.add(TransactionSynchronizationManager.isActualTransactionActive());
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedNames.add(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());

        Long atchFileSn = fileService.uploadFiles(List.of(validJpeg("photo1.jpg"), validJpeg("photo2.jpg")));

        assertThat(atchFileSn).isEqualTo(123L);
        assertThat(txStatesDuringStore).containsExactly(false, false);
        assertThat(txManager.readOnlyFlags).containsExactly(false, false);
        assertThat(txManager.commits).isEqualTo(2);
        assertThat(txManager.rollbacks).isZero();
        for (String name : storedNames) {
            assertThat(directory.resolve("general/123").resolve(name)).exists();
        }
        var captor = org.mockito.ArgumentCaptor.forClass(FileDetail.class);
        verify(details, org.mockito.Mockito.times(2)).save(captor.capture());
        assertThat(captor.getAllValues()).extracting(FileDetail::getAtchFileSeq).containsExactly(1, 2);
    }

    @Test
    void standaloneUploadCompensatesStoredFilesAndDeletesEmptyMasterWhenDetailSaveFails() throws Exception {
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return new FileStorageService.StoredObject(stored.filename(), "etag:\"comp\"");
        }).when(storage).storeForCompensation(any(), anyString());
        doThrow(new IllegalStateException("detail insert failed")).when(details).save(any(FileDetail.class));
        given(details.findByFileMaster(master)).willReturn(List.of());

        assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("fail.jpg"))))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("detail insert failed");

        verify(storage).deleteUploaded(storedName.get(), "general/123", "etag:\"comp\"");
        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(masters).delete(master);
        assertThat(txManager.commits).isEqualTo(2);
        assertThat(txManager.rollbacks).isEqualTo(1);
    }

    @Test
    void standaloneDownloadLoadsStorageResourceOutsideReadOnlyTransaction() throws Exception {
        Path stored = directory.resolve("general/123/stored.jpg");
        Files.createDirectories(stored.getParent());
        Files.write(stored, new byte[] { 1, 2, 3 });

        FileDetail detail = FileDetail.builder()
                .fileMaster(master)
                .atchFileSeq(1)
                .orgnlFileNm("download.jpg")
                .strgFileNm("stored.jpg")
                .fileStrgPath("general/123")
                .build();
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(detail));
        List<Boolean> txStatesDuringLoad = new ArrayList<>();
        doAnswer(inv -> {
            txStatesDuringLoad.add(TransactionSynchronizationManager.isActualTransactionActive());
            return inv.callRealMethod();
        }).when(storage).loadAsResource("stored.jpg", "general/123");

        Resource resource = fileService.getFileResource(123L, 1);

        assertThat(resource.getFilename()).isEqualTo("download.jpg");
        assertThat(resource.exists()).isTrue();
        try (java.io.InputStream in = resource.getInputStream()) {
            assertThat(in.readAllBytes()).containsExactly(1, 2, 3);
        }
        assertThat(txStatesDuringLoad).containsExactly(false);
        assertThat(txManager.readOnlyFlags).containsExactly(true);
        assertThat(txManager.commits).isEqualTo(1);
        var order = inOrder(policy, storage);
        order.verify(policy).assertReadable(master);
        order.verify(storage).loadAsResource("stored.jpg", "general/123");
    }

    @Test
    void uploadInsideOuterTransactionJoinsOuterTransactionAndCompensatesViaAfterRollback() throws Exception {
        AtomicReference<String> storedName = new AtomicReference<>();
        List<Boolean> txStatesDuringStore = new ArrayList<>();
        doAnswer(inv -> {
            txStatesDuringStore.add(TransactionSynchronizationManager.isActualTransactionActive());
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());

        new TransactionTemplate(txManager).executeWithoutResult(status -> {
            try {
                fileService.uploadBoardFiles(List.of(validJpeg("board.jpg")));
            } catch (Exception ex) {
                throw new IllegalStateException(ex);
            }
            assertThat(directory.resolve("general/123").resolve(storedName.get())).exists();
            status.setRollbackOnly();
        });

        assertThat(txStatesDuringStore).containsExactly(true);
        assertThat(txManager.commits).isZero();
        assertThat(txManager.rollbacks).isEqualTo(1);
        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(masters, never()).delete(any());
    }

    @Test
    void standaloneUploadCompensatesAndThrowsNotFoundWhenMasterMissingInWritePhase() {
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.empty());

        assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("missing-master.jpg"))))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class);

        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(details, never()).save(any());
        verify(masters, never()).delete(any());
    }

    @Test
    void standaloneUploadPreservesMasterWhenOtherDetailsExistOnFailure() {
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());
        doThrow(new IllegalStateException("detail insert failed")).when(details).save(any(FileDetail.class));
        given(details.findByFileMaster(master)).willReturn(List.of(FileDetail.builder().fileMaster(master).atchFileSeq(1).build()));

        assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("nonempty.jpg"))))
                .isInstanceOf(IllegalStateException.class);

        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(masters, never()).delete(any());
    }

    @Test
    void standaloneUploadCompensatesEarlierFileAndDeletesEmptyMasterWhenLaterStoreFails() {
        AtomicReference<String> firstStored = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            firstStored.set(stored.filename());
            return stored;
        }).doThrow(new IllegalStateException("storage write failed")).when(storage).storeForCompensation(any(), anyString());
        given(details.findByFileMaster(master)).willReturn(List.of());

        assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("first.jpg"), validJpeg("second.jpg"))))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("storage write failed");

        assertThat(directory.resolve("general/123").resolve(firstStored.get())).doesNotExist();
        verify(masters).delete(master);
        assertThat(txManager.commits).isEqualTo(2);
        assertThat(txManager.rollbacks).isZero();
    }

    @Test
    void standaloneDownloadReturnsRawResourceWhenOriginalFilenameIsBlank() throws Exception {
        Path stored = directory.resolve("general/123/stored-blank.jpg");
        Files.createDirectories(stored.getParent());
        Files.write(stored, new byte[] { 4, 5, 6 });

        FileDetail detail = FileDetail.builder()
                .fileMaster(master)
                .atchFileSeq(2)
                .orgnlFileNm(" ")
                .strgFileNm("stored-blank.jpg")
                .fileStrgPath("general/123")
                .build();
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 2)).willReturn(Optional.of(detail));

        Resource resource = fileService.getFileResource(123L, 2);

        assertThat(resource.getFilename()).isEqualTo("stored-blank.jpg");
    }

    @Test
    void standaloneUploadPreservesStoredFilesWhenPhase3CommitResultIsIndeterminate() throws Exception {
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());
        txManager.failOnCommitCall = 2;

        assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("indeterminate.jpg"))))
                .isInstanceOf(org.springframework.transaction.TransactionSystemException.class);

        assertThat(directory.resolve("general/123").resolve(storedName.get())).exists();
        verify(masters, never()).delete(any());
        assertThat(txManager.commits).isEqualTo(1);
        assertThat(txManager.rollbacks).isZero();
    }

    @Test
    void standaloneUploadCompensatesStoredFilesAndDeletesMasterWhenPhase3BeginFails() throws Exception {
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());
        given(details.findByFileMaster(master)).willReturn(List.of());
        txManager.failOnBeginCall = 2;

        assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("begin-fail.jpg"))))
                .isInstanceOf(org.springframework.transaction.CannotCreateTransactionException.class);

        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(masters).delete(master);
        assertThat(txManager.commits).isEqualTo(2);
    }

    @Test
    void standaloneUploadAttachesSuppressedExceptionWhenEmptyMasterCleanupFails() {
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());
        doThrow(new IllegalStateException("detail insert failed")).when(details).save(any(FileDetail.class));
        given(details.findByFileMaster(master)).willReturn(List.of());
        doThrow(new IllegalStateException("cleanup failed")).when(masters).delete(master);

        assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("cleanup-fail.jpg"))))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("detail insert failed")
                .satisfies(ex -> assertThat(ex.getSuppressed())
                        .singleElement()
                        .isInstanceOf(IllegalStateException.class)
                        .satisfies(suppressed -> assertThat(suppressed.getMessage()).isEqualTo("cleanup failed")));

        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
    }

    @Test
    void standaloneAppendRunsStorageIoOutsideTransactionsAndReverifiesAuthorizationUnderLock() throws Exception {
        given(masters.findById(123L)).willReturn(Optional.of(master));
        FileDetail existing = FileDetail.builder().fileMaster(master).atchFileSeq(4).build();
        given(details.findByFileMaster(master)).willReturn(List.of(existing));
        List<Boolean> txStatesDuringStore = new ArrayList<>();
        List<String> storedNames = new ArrayList<>();
        doAnswer(inv -> {
            txStatesDuringStore.add(TransactionSynchronizationManager.isActualTransactionActive());
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedNames.add(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());

        fileService.updateFiles(123L, List.of(validJpeg("append.jpg")));

        assertThat(txStatesDuringStore).containsExactly(false);
        assertThat(txManager.readOnlyFlags).containsExactly(true, false);
        assertThat(txManager.commits).isEqualTo(2);
        assertThat(txManager.rollbacks).isZero();
        var order = inOrder(masters, policy, storage, details);
        order.verify(masters).findById(123L);
        order.verify(policy).assertAppendable(master);
        order.verify(storage).storeForCompensation(any(), org.mockito.ArgumentMatchers.eq("general/123"));
        order.verify(masters).findByIdForUpdate(123L);
        order.verify(policy).assertAppendable(master);
        var captor = org.mockito.ArgumentCaptor.forClass(FileDetail.class);
        order.verify(details).save(captor.capture());
        assertThat(captor.getValue().getAtchFileSeq()).isEqualTo(5);
        assertThat(directory.resolve("general/123").resolve(storedNames.getFirst())).exists();
    }

    @Test
    void standaloneAppendCompensatesStoredFileWithoutDeletingExistingMasterWhenPhase3AuthFails() {
        given(masters.findById(123L)).willReturn(Optional.of(master));
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());
        org.mockito.Mockito.doNothing()
                .doThrow(new nuri.foundation.core.exception.BusinessException(
                        nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED))
                .when(policy).assertAppendable(master);

        assertThatThrownBy(() -> fileService.updateBoardFiles(123L, List.of(validJpeg("toctou.jpg"))))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED);

        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(masters, never()).delete(any());
        verify(details, never()).save(any());
        assertThat(txManager.commits).isEqualTo(1);
        assertThat(txManager.rollbacks).isEqualTo(1);
    }

    @Test
    void standaloneDeleteCapturesIdentityOutsideTransactionsAndReverifiesUnderLock() throws Exception {
        UUID detailId = UUID.randomUUID();
        FileDetail detail = storedTextDetail(detailId, "to-delete.txt");
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(detail));

        List<Boolean> txStatesDuringCapture = new ArrayList<>();
        AtomicReference<String> capturedIdentity = new AtomicReference<>();
        doAnswer(inv -> {
            txStatesDuringCapture.add(TransactionSynchronizationManager.isActualTransactionActive());
            String id = (String) inv.callRealMethod();
            capturedIdentity.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("to-delete.txt", "general/123");

        fileService.deleteFile(123L, 1);

        assertThat(txStatesDuringCapture).containsExactly(false);
        assertThat(txManager.readOnlyFlags).containsExactly(true, false);
        assertThat(txManager.commits).isEqualTo(2);
        assertThat(txManager.rollbacks).isZero();
        var order = inOrder(masters, details, policy, storage, work);
        order.verify(masters).findById(123L);
        order.verify(details).findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1);
        order.verify(policy).assertDeletable(master);
        order.verify(storage).captureDeletionIdentity("to-delete.txt", "general/123");
        order.verify(masters).findByIdForUpdate(123L);
        order.verify(details).findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1);
        order.verify(policy).assertDeletable(master);
        order.verify(details).delete(detail);
        order.verify(work).enqueue(any(DurableWork.class));
        assertThat(anchorPath(capturedIdentity.get())).exists();
    }

    @Test
    void newlyLinkedFileCannotBeReclaimedAfterStorageCapture() throws Exception {
        UUID id = UUID.randomUUID();
        FileDetail detail = storedTextDetail(id, "newly-linked.txt");
        given(details.findOneById(id)).willAnswer(invocation -> {
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isTrue();
            return Optional.of(detail);
        });
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(detail));
        org.mockito.Mockito.doNothing().doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(policy).assertReclaimable(master);
        assertThatThrownBy(() -> fileService.reclaimUnusedFile(id)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        var order = inOrder(policy, storage, masters);
        order.verify(policy).assertReclaimable(master);
        order.verify(storage).captureDeletionIdentity("newly-linked.txt", "general/123");
        order.verify(masters).findByIdForUpdate(123L);
        order.verify(policy).assertReclaimable(master);
        verify(storage).releaseDeletionIdentity(anyString());
        assertThat(txManager.readOnlyFlags).containsExactly(true, true, false);
        verify(details, never()).delete(any());
        verify(work, never()).enqueue(any());
    }

    @Test
    void reusedFileSequenceCannotDeleteAReplacement() throws Exception {
        UUID id = UUID.randomUUID();
        given(details.findOneById(id)).willReturn(Optional.of(storedTextDetail(id, "old.txt")));
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1))
                .willReturn(Optional.of(storedTextDetail(UUID.randomUUID(), "new.txt")));
        assertThatThrownBy(() -> fileService.reclaimUnusedFile(id)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(storage, never()).captureDeletionIdentity(anyString(), anyString());
        verify(details, never()).delete(any());
    }

    @Test
    void standaloneDeleteSkipsStorageWhenPhase1Fails() {
        given(masters.findById(123L)).willReturn(Optional.of(master));
        FileDetail detail = FileDetail.builder().fileMaster(master).atchFileSeq(1)
                .strgFileNm("denied.txt").fileStrgPath("general/123").build();
        ReflectionTestUtils.setField(detail, "id", UUID.randomUUID());
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(detail));
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED)).when(policy).assertDeletable(master);

        assertThatThrownBy(() -> fileService.deleteFile(123L, 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);

        verify(storage, never()).captureDeletionIdentity(anyString(), anyString());
        verify(details, never()).delete(any());
        verify(work, never()).enqueue(any());
        assertThat(txManager.rollbacks).isEqualTo(1);
    }

    @Test
    void standaloneDeleteReleasesCapturedIdentityWhenPhase3FailsOrRowMutates() throws Exception {
        UUID detailId = UUID.randomUUID();
        FileDetail phase1Detail = storedTextDetail(detailId, "toctou.txt");
        given(masters.findById(123L)).willReturn(Optional.of(master));

        // 1) Phase 3 auth denial
        AtomicReference<String> authFailId = new AtomicReference<>();
        doAnswer(inv -> {
            String id = (String) inv.callRealMethod();
            authFailId.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("toctou.txt", "general/123");
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(phase1Detail));
        org.mockito.Mockito.doNothing().doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(policy).assertDeletable(master);

        assertThatThrownBy(() -> fileService.deleteFile(123L, 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThat(anchorPath(authFailId.get())).doesNotExist();
        verify(details, never()).delete(any());
        verify(work, never()).enqueue(any());

        // 2) Phase 3 concurrent row replacement (id, filename, or path mismatch)
        org.mockito.Mockito.reset(policy);
        for (FileDetail mutated : List.of(
                detailWith(UUID.randomUUID(), "toctou.txt", "general/123"),
                detailWith(detailId, "other.txt", "general/123"),
                detailWith(detailId, "toctou.txt", "general/999"))) {
            AtomicReference<String> replacedId = new AtomicReference<>();
            doAnswer(inv -> {
                String id = (String) inv.callRealMethod();
                replacedId.set(id);
                return id;
            }).when(storage).captureDeletionIdentity("toctou.txt", "general/123");
            given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1))
                    .willReturn(Optional.of(phase1Detail))
                    .willReturn(Optional.of(mutated));

            assertThatThrownBy(() -> fileService.deleteFile(123L, 1))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
            assertThat(anchorPath(replacedId.get())).doesNotExist();
            verify(details, never()).delete(any());
            verify(work, never()).enqueue(any());
        }

        // 3) Phase 3 master/detail vanished before lock
        AtomicReference<String> missingMasterId = new AtomicReference<>();
        doAnswer(inv -> {
            String id = (String) inv.callRealMethod();
            missingMasterId.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("toctou.txt", "general/123");
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(phase1Detail));
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.empty());
        assertThatThrownBy(() -> fileService.deleteFile(123L, 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(anchorPath(missingMasterId.get())).doesNotExist();

        given(masters.findByIdForUpdate(123L)).willReturn(Optional.of(master));
        AtomicReference<String> missingDetailId = new AtomicReference<>();
        doAnswer(inv -> {
            String id = (String) inv.callRealMethod();
            missingDetailId.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("toctou.txt", "general/123");
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1))
                .willReturn(Optional.of(phase1Detail))
                .willReturn(Optional.empty());
        assertThatThrownBy(() -> fileService.deleteFile(123L, 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(anchorPath(missingDetailId.get())).doesNotExist();
    }

    @Test
    void standaloneDeletePreservesAnchorOnIndeterminateCommitAndReleasesOnPhase3BeginFailure() throws Exception {
        UUID detailId = UUID.randomUUID();
        FileDetail detail = storedTextDetail(detailId, "status-unknown.txt");
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(detail));

        // Indeterminate commit (STATUS_UNKNOWN) preserves captured anchor so committed intent stays valid.
        AtomicReference<String> unknownCommitId = new AtomicReference<>();
        doAnswer(inv -> {
            String id = (String) inv.callRealMethod();
            unknownCommitId.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("status-unknown.txt", "general/123");
        txManager.failOnCommitCall = 2;

        assertThatThrownBy(() -> fileService.deleteFile(123L, 1))
                .isInstanceOf(org.springframework.transaction.TransactionSystemException.class);
        assertThat(anchorPath(unknownCommitId.get())).exists();

        // Phase 3 begin failure releases captured anchor and attaches cleanup error as suppressed.
        txManager.failOnCommitCall = 0;
        txManager.beginCalls = 0;
        txManager.failOnBeginCall = 2;
        doThrow(new IllegalStateException("release failed"))
                .when(storage).releaseDeletionIdentity(anyString());

        assertThatThrownBy(() -> fileService.deleteFile(123L, 1))
                .isInstanceOf(org.springframework.transaction.CannotCreateTransactionException.class)
                .satisfies(ex -> assertThat(ex.getSuppressed())
                        .singleElement()
                        .isInstanceOf(IllegalStateException.class)
                        .satisfies(suppressed -> assertThat(suppressed.getMessage()).isEqualTo("release failed")));
    }

    @Test
    void deleteInsideOuterTransactionJoinsOuterTxAndReleasesAnchorOnRollback() throws Exception {
        UUID detailId = UUID.randomUUID();
        FileDetail detail = storedTextDetail(detailId, "outer-tx.txt");
        given(details.findByFileMasterAtchFileSnAndAtchFileSeq(123L, 1)).willReturn(Optional.of(detail));

        List<Boolean> txStatesDuringCapture = new ArrayList<>();
        AtomicReference<String> capturedIdentity = new AtomicReference<>();
        doAnswer(inv -> {
            txStatesDuringCapture.add(TransactionSynchronizationManager.isActualTransactionActive());
            String id = (String) inv.callRealMethod();
            capturedIdentity.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("outer-tx.txt", "general/123");

        new TransactionTemplate(txManager).executeWithoutResult(status -> {
            try {
                fileService.deleteFile(123L, 1);
            } catch (Exception ex) {
                throw new IllegalStateException(ex);
            }
            assertThat(anchorPath(capturedIdentity.get())).exists();
            status.setRollbackOnly();
        });

        assertThat(txStatesDuringCapture).containsExactly(true);
        assertThat(anchorPath(capturedIdentity.get())).doesNotExist();
    }

    @Test
    void standaloneDiscardCapturesIdentityOutsideTransactionsAndSkipsWhenReferenced() throws Exception {
        FileDetail detail = storedTextDetail(UUID.randomUUID(), "discard-outside.txt");
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.of(master));
        given(details.findByFileMaster(master)).willReturn(List.of(detail));
        given(policy.referenced(123L)).willReturn(false);

        List<Boolean> txStates = new ArrayList<>();
        doAnswer(inv -> {
            txStates.add(TransactionSynchronizationManager.isActualTransactionActive());
            return inv.callRealMethod();
        }).when(storage).captureDeletionIdentity("discard-outside.txt", "general/123");

        assertThat(fileService.discardUnreferencedAttachment(123L)).isTrue();
        assertThat(txStates).containsExactly(false);
        assertThat(txManager.readOnlyFlags).containsExactly(true, false);
        verify(details).delete(detail);
        verify(masters).delete(master);
        verify(work).enqueue(any(DurableWork.class));

        // Phase 1 referenced=true -> no storage call
        org.mockito.Mockito.reset(storage, details, masters, work);
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(policy.referenced(123L)).willReturn(true);
        assertThat(fileService.discardUnreferencedAttachment(123L)).isFalse();
        verify(storage, never()).captureDeletionIdentity(anyString(), anyString());
    }

    @Test
    void standaloneDiscardReleasesAnchorsWhenPhase2FailsOrPhase3BecomesReferencedOrRetriesOnToctou() throws Exception {
        FileDetail d1 = storedTextDetail(UUID.randomUUID(), "discard-a.txt");
        FileDetail d2 = storedTextDetail(UUID.randomUUID(), "discard-b.txt");
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.of(master));
        given(details.findByFileMaster(master)).willReturn(List.of(d1, d2));
        given(policy.referenced(123L)).willReturn(false);

        // Phase 2 partial failure releases first anchor
        AtomicReference<String> firstId = new AtomicReference<>();
        doAnswer(inv -> {
            String id = (String) inv.callRealMethod();
            firstId.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("discard-a.txt", "general/123");
        doThrow(new IllegalStateException("s3 head timeout"))
                .when(storage).captureDeletionIdentity("discard-b.txt", "general/123");

        assertThatThrownBy(() -> fileService.discardUnreferencedAttachment(123L))
                .isInstanceOf(IllegalStateException.class);
        assertThat(anchorPath(firstId.get())).doesNotExist();

        // Phase 3 becomes referenced -> releases captured anchors and returns false
        org.mockito.Mockito.reset(storage);
        AtomicReference<String> refId = new AtomicReference<>();
        doAnswer(inv -> {
            String id = (String) inv.callRealMethod();
            refId.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("discard-a.txt", "general/123");
        given(details.findByFileMaster(master)).willReturn(List.of(d1));
        given(policy.referenced(123L)).willReturn(false, true);

        assertThat(fileService.discardUnreferencedAttachment(123L)).isFalse();
        assertThat(anchorPath(refId.get())).doesNotExist();
        verify(work, never()).enqueue(any());

        // Phase 3 TOCTOU mismatch retries once and succeeds
        org.mockito.Mockito.reset(storage, work);
        given(policy.referenced(123L)).willReturn(false);
        given(details.findByFileMaster(master))
                .willReturn(List.of(d1))
                .willReturn(List.of(d1, d2))
                .willReturn(List.of(d1, d2))
                .willReturn(List.of(d1, d2));
        assertThat(fileService.discardUnreferencedAttachment(123L)).isTrue();
        verify(storage, org.mockito.Mockito.times(2)).captureDeletionIdentity("discard-a.txt", "general/123");
        verify(storage, org.mockito.Mockito.times(1)).captureDeletionIdentity("discard-b.txt", "general/123");
        verify(work, org.mockito.Mockito.times(2)).enqueue(any(DurableWork.class));
    }

    @Test
    void preparedDiscardReusesOutsideTxIdentitiesReleasesUnusedAndRejectsConcurrentAppendWith409() throws Exception {
        FileDetail d1 = storedTextDetail(UUID.randomUUID(), "prep-a.txt");
        FileDetail d2 = storedTextDetail(UUID.randomUUID(), "prep-b.txt");
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.of(master));
        given(policy.referenced(123L)).willReturn(false);
        given(details.findByFileMaster(master))
                .willReturn(List.of(d1))
                .willReturn(List.of(d1, d2));

        List<Boolean> txStates = new ArrayList<>();
        doAnswer(inv -> {
            txStates.add(TransactionSynchronizationManager.isActualTransactionActive());
            return inv.callRealMethod();
        }).when(storage).captureDeletionIdentity(anyString(), anyString());

        // Phase 3 에서 동시 append(d2)가 감지되면 잠금 내 스토리지 I/O 폴백 없이 409 로 롤백하고 d1 앵커도 해제한다.
        AtomicReference<String> d1Identity = new AtomicReference<>();
        doAnswer(inv -> {
            txStates.add(TransactionSynchronizationManager.isActualTransactionActive());
            String id = (String) inv.callRealMethod();
            d1Identity.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("prep-a.txt", "general/123");

        assertThatThrownBy(() -> fileService.runWithPreparedDiscard(() -> List.of(123L), () -> {
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isTrue();
            fileService.discardUnreferencedAttachment(123L);
        }))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(txStates).containsOnly(false);
        verify(storage, org.mockito.Mockito.times(1)).captureDeletionIdentity("prep-a.txt", "general/123");
        verify(storage, never()).captureDeletionIdentity("prep-b.txt", "general/123");
        verify(storage, org.mockito.Mockito.times(1)).releaseDeletionIdentity(d1Identity.get());
        assertThat(anchorPath(d1Identity.get())).doesNotExist();
        assertThat(txManager.rollbacks).isEqualTo(1);

        // Phase 1 후보가 비어 있었는데 Phase 3 에서 예기치 않은 첨부 삭제가 호출돼도 잠금 내 I/O 없이 409 로 거부한다.
        org.mockito.Mockito.reset(storage, work, policy, details);
        txStates.clear();
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.of(master));
        given(policy.referenced(123L)).willReturn(false);
        given(details.findByFileMaster(master)).willReturn(List.of(d2));
        assertThatThrownBy(() -> fileService.runWithPreparedDiscard(List::of,
                () -> fileService.discardUnreferencedAttachment(123L)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(storage, never()).captureDeletionIdentity(anyString(), anyString());
        verify(work, never()).enqueue(any());

        // Unused prepared anchor is released after commit when discard returns false (Phase 3 referenced=true).
        org.mockito.Mockito.reset(storage, work, policy, details);
        txStates.clear();
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(masters.findByIdForUpdate(123L)).willReturn(Optional.of(master));
        AtomicReference<String> unusedId = new AtomicReference<>();
        doAnswer(inv -> {
            txStates.add(TransactionSynchronizationManager.isActualTransactionActive());
            String id = (String) inv.callRealMethod();
            unusedId.set(id);
            return id;
        }).when(storage).captureDeletionIdentity("prep-a.txt", "general/123");
        given(details.findByFileMaster(master)).willReturn(List.of(d1));
        given(policy.referenced(123L)).willReturn(true);

        fileService.runWithPreparedDiscard(() -> List.of(123L),
                () -> assertThat(fileService.discardUnreferencedAttachment(123L)).isFalse());

        assertThat(txStates).containsExactly(false);
        assertThat(anchorPath(unusedId.get())).doesNotExist();
        verify(storage, org.mockito.Mockito.times(1)).captureDeletionIdentity("prep-a.txt", "general/123");
        verify(storage, org.mockito.Mockito.times(1)).releaseDeletionIdentity(unusedId.get());
        verify(work, never()).enqueue(any());
    }

    private FileDetail storedTextDetail(UUID detailId, String filename) throws Exception {
        Path path = directory.resolve("general/123").resolve(filename);
        Files.createDirectories(path.getParent());
        Files.writeString(path, "delete-fixture");
        return detailWith(detailId, filename, "general/123");
    }

    private FileDetail detailWith(UUID detailId, String filename, String targetPath) {
        FileDetail detail = FileDetail.builder()
                .fileMaster(master)
                .atchFileSeq(1)
                .strgFileNm(filename)
                .fileStrgPath(targetPath)
                .build();
        ReflectionTestUtils.setField(detail, "id", detailId);
        return detail;
    }

    private Path anchorPath(String identity) {
        return directory.resolve(".deletions").resolve(identity.substring(0, 36) + ".anchor");
    }

    @Test
    void quotaPrecheckRejectsBeforeAnyStorageOrMasterWrite() {
        given(details.sumFileSizeByUploader("uploader")).willReturn(QUOTA_MB * 1024L * 1024);
        withQuotaAndUploader(() -> assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("over.jpg"))))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining(QUOTA_MB + "MB 까지"));

        verify(storage, never()).storeForCompensation(any(), anyString());
        verify(masters, never()).save(any());
        verify(users, never()).findByUserIdForUpdate(anyString());
        assertThat(txManager.commits).isZero();
    }

    @Test
    void quotaExceededUnderTheUserLockRollsBackAndCompensatesStoredFilesAndEmptyMaster() {
        // 사전 검사 뒤 같은 사람의 다른 업로드가 커밋해 잠금 아래의 합이 한도에 닿은 경우.
        given(details.sumFileSizeByUploader("uploader")).willReturn(0L, QUOTA_MB * 1024L * 1024);
        given(details.findByFileMaster(master)).willReturn(List.of());
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());

        withQuotaAndUploader(() -> assertThatThrownBy(() -> fileService.uploadFiles(List.of(validJpeg("race.jpg"))))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));

        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(details, never()).save(any());
        verify(masters).delete(master);
        var order = inOrder(masters, users, details);
        order.verify(masters).findByIdForUpdate(123L);
        order.verify(users).findByUserIdForUpdate("uploader");
        order.verify(details).sumFileSizeByUploader("uploader");
        assertThat(txManager.rollbacks).isEqualTo(1);
    }

    @Test
    void quotaInsideOuterTransactionLocksAndRejectsBeforeStoringAnything() {
        given(details.sumFileSizeByUploader("uploader")).willReturn(0L, QUOTA_MB * 1024L * 1024);

        withQuotaAndUploader(() -> assertThatThrownBy(() -> new TransactionTemplate(txManager).executeWithoutResult(status -> {
            try {
                fileService.uploadBoardFiles(List.of(validJpeg("outer.jpg")));
            } catch (java.io.IOException ex) {
                throw new IllegalStateException(ex);
            }
        })).isInstanceOf(BusinessException.class));

        verify(users).findByUserIdForUpdate("uploader");
        verify(storage, never()).storeForCompensation(any(), anyString());
        verify(details, never()).save(any());
    }

    @Test
    void quotaExceededUnderTheUserLockOnStandaloneAppendKeepsTheExistingMaster() {
        given(masters.findById(123L)).willReturn(Optional.of(master));
        given(details.sumFileSizeByUploader("uploader")).willReturn(0L, QUOTA_MB * 1024L * 1024);
        AtomicReference<String> storedName = new AtomicReference<>();
        doAnswer(inv -> {
            var stored = (FileStorageService.StoredObject) inv.callRealMethod();
            storedName.set(stored.filename());
            return stored;
        }).when(storage).storeForCompensation(any(), anyString());

        withQuotaAndUploader(() -> assertThatThrownBy(() -> fileService.updateFiles(123L, List.of(validJpeg("append.jpg"))))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));

        assertThat(directory.resolve("general/123").resolve(storedName.get())).doesNotExist();
        verify(details, never()).save(any());
        verify(masters, never()).delete(any());
        var order = inOrder(masters, users, details);
        order.verify(masters).findByIdForUpdate(123L);
        order.verify(users).findByUserIdForUpdate("uploader");
        order.verify(details).sumFileSizeByUploader("uploader");
    }

    private static final long QUOTA_MB = 1;
    private final nuri.business.domain.user.repository.UserRepository users =
            mock(nuri.business.domain.user.repository.UserRepository.class);

    private void withQuotaAndUploader(Runnable action) {
        given(users.findByUserIdForUpdate("uploader"))
                .willReturn(Optional.of(mock(nuri.business.domain.user.entity.User.class)));
        fileService.setAttachmentQuota(new AttachmentQuota(details, users, QUOTA_MB));
        var principal = nuri.foundation.security.service.CustomUserDetails.builder().userId("uploader").esntlId("USR_UPLOADER")
                .enabled(true).lockAt("N").groups(List.of()).permissions(List.of()).authorizationVersion("quota-test").build();
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                        principal, null, principal.getAuthorities()));
        try {
            action.run();
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        }
    }

    private static MockMultipartFile validJpeg(String name) {
        return new MockMultipartFile(
                "files",
                name,
                "image/jpeg",
                new byte[] { (byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0x00, 0x10 });
    }

    private static final class RecordingTransactionManager extends AbstractPlatformTransactionManager {
        private final List<Boolean> readOnlyFlags = new ArrayList<>();
        private int commits;
        private int rollbacks;
        private int beginCalls;
        private int commitCalls;
        private int failOnBeginCall;
        private int failOnCommitCall;

        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
            beginCalls++;
            if (beginCalls == failOnBeginCall) {
                throw new org.springframework.transaction.CannotCreateTransactionException("pool timeout");
            }
            readOnlyFlags.add(definition.isReadOnly());
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) {
            commitCalls++;
            if (commitCalls == failOnCommitCall) {
                throw new org.springframework.transaction.TransactionSystemException("indeterminate commit failure");
            }
            commits++;
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) {
            rollbacks++;
        }
    }
}
