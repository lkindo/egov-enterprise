package nuri.business.service.file;

import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.file.FileDetail;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.storage.FileStorageService;
import nuri.foundation.core.util.TransactionUtils;
import org.jspecify.annotations.Nullable;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.StringUtils;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;

/**
 * 파일 업로드·추가의 물리 저장소 I/O 와 DB 트랜잭션 경계·보상 삭제를 조율한다.
 */
@Slf4j
final class FileStorageTxCoordinator {

    private final FileMasterRepository fileMasterRepository;
    private final FileDetailRepository fileDetailRepository;
    private final FileStorageService storageService;
    private final FileAccessPolicy accessPolicy;
    private final @Nullable PlatformTransactionManager transactionManager;
    private final FileUploadValidator uploadValidator;
    private final Supplier<AttachmentQuota> attachmentQuotaSupplier;

    FileStorageTxCoordinator(
            FileMasterRepository fileMasterRepository,
            FileDetailRepository fileDetailRepository,
            FileStorageService storageService,
            FileAccessPolicy accessPolicy,
            @Nullable PlatformTransactionManager transactionManager,
            FileUploadValidator uploadValidator,
            Supplier<AttachmentQuota> attachmentQuotaSupplier) {
        this.fileMasterRepository = fileMasterRepository;
        this.fileDetailRepository = fileDetailRepository;
        this.storageService = storageService;
        this.accessPolicy = accessPolicy;
        this.transactionManager = transactionManager;
        this.uploadValidator = uploadValidator;
        this.attachmentQuotaSupplier = attachmentQuotaSupplier;
    }

    boolean isStandaloneTransaction() {
        return transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive();
    }

    <T> T executeReadOnly(Supplier<T> action) {
        if (!isStandaloneTransaction()) {
            return action.get();
        }
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setReadOnly(true);
        return template.execute(status -> action.get());
    }

    <T> T executeWrite(Supplier<T> action) {
        if (!isStandaloneTransaction()) {
            return action.get();
        }
        return new TransactionTemplate(transactionManager).execute(status -> action.get());
    }

    void executeWriteWithoutResult(Runnable action) {
        if (!isStandaloneTransaction()) {
            action.run();
            return;
        }
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> action.run());
    }

    private void executeRequiresNewWithoutResult(Runnable action) {
        if (transactionManager == null) {
            action.run();
            return;
        }
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        template.executeWithoutResult(status -> action.run());
    }

    void compensatePreparedBoardUpload(FileService.@Nullable PreparedBoardUpload prepared, RuntimeException failure) {
        if (prepared == null) {
            return;
        }
        compensateStoredFiles(prepared.targetPath(), prepared.storedObjects(), failure);
        if (prepared.createdMaster()) {
            deleteMasterIfEmptyBestEffort(prepared.masterId(), failure);
        }
    }

    void writeFileDetails(
            FileMaster master, Long masterId, List<MultipartFile> files, int firstSequence, String targetPath) {
        if (isStandaloneTransaction()) {
            uploadAndPersistOutsideTransaction(masterId, files, targetPath, true, (managedMaster, uploaded) ->
                    persistUploadedEntries(managedMaster, targetPath, uploaded, firstSequence));
            return;
        }
        storeFileDetailsInTransaction(master, files, firstSequence, targetPath);
    }

    void appendOutsideTransaction(
            Long masterId, List<MultipartFile> files, FileUploadValidator.UploadProfile profile) throws IOException {
        // Phase 1: 스토리지 쓰기 전에 짧은 읽기 트랜잭션으로 존재·추가 권한을 먼저 판정한다.
        executeReadOnly(() -> {
            FileMaster master = fileMasterRepository.findById(masterId)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            accessPolicy.assertAppendable(master);
            return null;
        });

        uploadValidator.validateUploadBatch(files, false, profile);
        if (!FileUploadValidator.hasNonEmptyFile(files)) {
            return;
        }
        attachmentQuotaSupplier.get().precheck(FileUploadValidator.incomingBytes(files));

        // Phase 2~3: 스토리지 저장은 FOR UPDATE 잠금·DB 연결 밖에서 수행하고, 짧은 쓰기 트랜잭션에서
        // 부모 잠금 + 인가 재검증(TOCTOU 방어) + max+1 계산·저장을 원자적으로 확정한다.
        String targetPath = "general/" + masterId;
        uploadAndPersistOutsideTransaction(masterId, files, targetPath, false, (managedMaster, uploaded) -> {
            accessPolicy.assertAppendable(managedMaster);
            int nextSequence = maxFileSequence(managedMaster) + 1;
            persistUploadedEntries(managedMaster, targetPath, uploaded, nextSequence);
        });
    }

    private void storeFileDetailsInTransaction(
            FileMaster master, List<MultipartFile> files, int firstSequence, String targetPath) {
        List<FileStorageService.StoredObject> storedObjects = new ArrayList<>();
        int fileSequence = firstSequence;
        // 바깥 트랜잭션이 사용자 행 잠금을 커밋까지 쥔다 — 같은 사람의 다른 업로드는 이 판정을 기다린 뒤 커밋된 합으로 다시 본다.
        attachmentQuotaSupplier.get().reserve(FileUploadValidator.incomingBytes(files));

        try {
            for (MultipartFile file : files) {
                if (file.isEmpty()) {
                    continue;
                }
                FileStorageService.StoredObject stored = storageService.storeForCompensation(file, targetPath);
                storedObjects.add(stored);
                fileDetailRepository.save(buildFileDetail(master, fileSequence++, targetPath, stored.filename(), file));
            }
        } catch (RuntimeException failure) {
            compensateStoredFiles(targetPath, storedObjects, failure);
            throw failure;
        }
        List<FileStorageService.StoredObject> storedInThisCall = List.copyOf(storedObjects);
        TransactionUtils.runAfterRollback(() -> compensateStoredFiles(
                targetPath, storedInThisCall, new IllegalStateException("upload rolled back")));
    }

    @FunctionalInterface
    private interface ShortTxPersister {
        void persist(FileMaster managedMaster, List<UploadedEntry> uploaded);
    }

    private void uploadAndPersistOutsideTransaction(
            Long masterId,
            List<MultipartFile> files,
            String targetPath,
            boolean deleteEmptyMasterOnFailure,
            ShortTxPersister persister) {
        List<FileStorageService.StoredObject> storedObjects = new ArrayList<>();
        List<UploadedEntry> uploaded = new ArrayList<>();
        try {
            stageFilesToStorage(files, targetPath, storedObjects, uploaded);
        } catch (RuntimeException failure) {
            compensateStoredFiles(targetPath, storedObjects, failure);
            if (deleteEmptyMasterOnFailure) {
                deleteMasterIfEmptyBestEffort(masterId, failure);
            }
            throw failure;
        }

        // Phase 3: 메타데이터 INSERT 만 짧은 쓰기 TX 로 커밋한다(커밋 결과 불명확 시 실물 보상 생략).
        boolean[] txCallbackStarted = new boolean[1];
        boolean[] confirmedRollback = new boolean[1];
        List<FileStorageService.StoredObject> storedInThisCall = List.copyOf(storedObjects);
        try {
            executeWriteWithoutResult(() -> {
                txCallbackStarted[0] = true;
                TransactionUtils.runAfterRollback(() -> {
                    confirmedRollback[0] = true;
                    compensateStoredFiles(targetPath, storedInThisCall, new IllegalStateException("upload rolled back"));
                });
                FileMaster managedMaster = fileMasterRepository.findByIdForUpdate(masterId)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                attachmentQuotaSupplier.get().reserve(uploaded.stream().mapToLong(UploadedEntry::size).sum());
                persister.persist(managedMaster, uploaded);
            });
        } catch (RuntimeException failure) {
            if (!txCallbackStarted[0]) {
                compensateStoredFiles(targetPath, storedObjects, failure);
                if (deleteEmptyMasterOnFailure) {
                    deleteMasterIfEmptyBestEffort(masterId, failure);
                }
            } else if (confirmedRollback[0] && deleteEmptyMasterOnFailure) {
                deleteMasterIfEmptyBestEffort(masterId, failure);
            }
            throw failure;
        }
    }

    private void stageFilesToStorage(
            List<MultipartFile> files,
            String targetPath,
            List<FileStorageService.StoredObject> storedObjects,
            List<UploadedEntry> uploaded) {
        for (MultipartFile file : files) {
            if (file.isEmpty()) {
                continue;
            }
            FileStorageService.StoredObject stored = storageService.storeForCompensation(file, targetPath);
            storedObjects.add(stored);
            uploaded.add(new UploadedEntry(
                    stored.filename(),
                    file.getOriginalFilename(),
                    StringUtils.getFilenameExtension(file.getOriginalFilename()),
                    file.getSize()));
        }
    }

    void persistUploadedEntries(
            FileMaster managedMaster, String targetPath, List<UploadedEntry> uploaded, int firstSequence) {
        int sequence = firstSequence;
        for (UploadedEntry entry : uploaded) {
            FileDetail detail = FileDetail.builder()
                    .fileMaster(managedMaster)
                    .atchFileSeq(sequence++)
                    .fileStrgPath(targetPath)
                    .strgFileNm(entry.savedFilename())
                    .orgnlFileNm(entry.originalFilename())
                    .fileEstn(entry.extension())
                    .fileSz(entry.size())
                    .build();
            fileDetailRepository.save(detail);
        }
    }

    private static FileDetail buildFileDetail(
            FileMaster master, int fileSequence, String targetPath, String savedFilename, MultipartFile file) {
        return FileDetail.builder()
                .fileMaster(master)
                .atchFileSeq(fileSequence)
                .fileStrgPath(targetPath)
                .strgFileNm(savedFilename)
                .orgnlFileNm(file.getOriginalFilename())
                .fileEstn(StringUtils.getFilenameExtension(file.getOriginalFilename()))
                .fileSz(file.getSize())
                .build();
    }

    int maxFileSequence(FileMaster master) {
        return fileDetailRepository.findByFileMaster(Objects.requireNonNull(master, "master 는 null 일 수 없습니다")).stream()
                .mapToInt(FileDetail::getAtchFileSeq)
                .max()
                .orElse(0);
    }

    void deleteMasterIfEmptyBestEffort(Long masterId, RuntimeException failure) {
        try {
            // runAfterRollback 시점에는 종료 중인 바깥 TX 표지가 아직 남아 있어 항상 REQUIRES_NEW 로 정리한다.
            executeRequiresNewWithoutResult(() -> fileMasterRepository.findByIdForUpdate(masterId).ifPresent(locked -> {
                if (fileDetailRepository.findByFileMaster(locked).isEmpty()) {
                    fileMasterRepository.delete(locked);
                }
            }));
        } catch (RuntimeException cleanupFailure) {
            failure.addSuppressed(cleanupFailure);
            log.error("Failed to remove empty file master after upload failure", cleanupFailure);
        }
    }

    void compensateStoredFiles(
            String targetPath, List<FileStorageService.StoredObject> storedObjects, RuntimeException failure) {
        for (int index = storedObjects.size() - 1; index >= 0; index--) {
            FileStorageService.StoredObject stored = storedObjects.get(index);
            try {
                storageService.deleteUploaded(stored.filename(), targetPath, stored.identity());
            } catch (RuntimeException cleanupFailure) {
                failure.addSuppressed(cleanupFailure);
                log.error("Upload compensation failed for a stored file (path={})", targetPath, cleanupFailure);
            }
        }
    }

    record UploadedEntry(String savedFilename, String originalFilename, String extension, long size) {}
}
