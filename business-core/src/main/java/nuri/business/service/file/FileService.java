package nuri.business.service.file;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.file.FileDetail;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.FileUploadValidator.UploadProfile;
import nuri.business.service.file.dto.FileDto;
import nuri.business.service.file.dto.FileReadSnapshot;
import nuri.business.service.file.dto.MyAttachmentUsage;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import nuri.foundation.core.response.PageResponse;
import nuri.foundation.core.storage.FileStorageService;
import nuri.foundation.core.util.TransactionUtils;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.springframework.util.unit.DataSize;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.ObjectMapper;

/** 첨부 묶음(FileMaster)과 상세(FileDetail)의 업로드·조회·다운로드·삭제. */
@Slf4j
@Service
@Transactional(readOnly = true)
public class FileService extends BaseAbstractService {

    static final List<String> ALLOWED_EXTENSIONS = Arrays.asList(
            "jpg", "jpeg", "png", "gif", "bmp",
            "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "hwp", "txt",
            "zip", "7z", "rar"
    );
    static final int MAX_FILES_PER_REQUEST = 20;
    static final long MAX_FILE_SIZE_BYTES = 10L * 1024 * 1024;
    static final long MAX_REQUEST_SIZE_BYTES = 50L * 1024 * 1024;

    private final FileMasterRepository fileMasterRepository;
    private final FileDetailRepository fileDetailRepository;
    private final FileStorageService storageService;
    private final FileAccessPolicy accessPolicy;
    private final DurableWorkPort durableWork;
    private final ObjectMapper objectMapper;
    private final FileUploadValidator uploadValidator = new FileUploadValidator();
    private final FileStorageTxCoordinator storageCoordinator;
    private final FileReadSupport readSupport;
    /** 사람당 첨부 저장 한도. 스프링이 늘 주입하고, 시험이 직접 만든 서비스만 한도 없이 돈다. */
    private AttachmentQuota attachmentQuota = AttachmentQuota.disabled();

    public FileService(FileMasterRepository fileMasterRepository,
            FileDetailRepository fileDetailRepository,
            FileStorageService storageService,
            FileAccessPolicy accessPolicy,
            DurableWorkPort durableWork,
            ObjectMapper objectMapper) {
        this(fileMasterRepository, fileDetailRepository, storageService, accessPolicy, durableWork, objectMapper, null);
    }

    @Autowired
    public FileService(FileMasterRepository fileMasterRepository,
            FileDetailRepository fileDetailRepository,
            FileStorageService storageService,
            FileAccessPolicy accessPolicy,
            DurableWorkPort durableWork,
            ObjectMapper objectMapper,
            PlatformTransactionManager transactionManager) {
        this.fileMasterRepository = required(fileMasterRepository, "fileMasterRepository 는 null 일 수 없습니다");
        this.fileDetailRepository = required(fileDetailRepository, "fileDetailRepository 는 null 일 수 없습니다");
        this.storageService = required(storageService, "storageService 는 null 일 수 없습니다");
        this.accessPolicy = required(accessPolicy, "accessPolicy 는 null 일 수 없습니다");
        this.durableWork = required(durableWork, "durableWork 는 null 일 수 없습니다");
        this.objectMapper = required(objectMapper, "objectMapper 는 null 일 수 없습니다");
        this.storageCoordinator = new FileStorageTxCoordinator(
                this.fileMasterRepository, this.fileDetailRepository, this.storageService,
                this.accessPolicy, transactionManager, this.uploadValidator, () -> this.attachmentQuota);
        this.readSupport = new FileReadSupport(
                this.fileMasterRepository, this.fileDetailRepository, this.storageService,
                this.accessPolicy, this.storageCoordinator);
    }

    /** 기관이 등록한 업로드 내용 검사기를 쓴다(없으면 {@link UploadContentScanner#ALLOW_ALL}). */
    @Autowired(required = false)
    public void setUploadContentScanner(UploadContentScanner uploadContentScanner) {
        uploadValidator.setUploadContentScanner(uploadContentScanner);
    }

    @Autowired
    public void setAttachmentQuota(AttachmentQuota attachmentQuota) {
        this.attachmentQuota = required(attachmentQuota, "attachmentQuota 는 null 일 수 없습니다");
    }

    /** spring.servlet.multipart 상한을 주입받아 HTTP 파서와 서비스 선검증 기준을 맞춘다(0 이하·미지정은 기본값 유지). */
    @Autowired
    public void setMultipartSizeLimits(
            @Value("${spring.servlet.multipart.max-file-size:10MB}") DataSize maxFileSize,
            @Value("${spring.servlet.multipart.max-request-size:50MB}") DataSize maxRequestSize) {
        uploadValidator.setMultipartSizeLimits(maxFileSize, maxRequestSize);
    }

    /** C0/DEL/C1 제어문자와 줄바꿈·양방향 제어 문자인지 판정한다. */
    public static boolean isUnsafeFilenameControlChar(char ch) {
        return FileUploadValidator.isUnsafeFilenameControlChar(ch);
    }

    @Transactional(propagation = Propagation.SUPPORTS)
    public Long uploadFiles(List<MultipartFile> files) throws IOException {
        return createFileGroup(files, UploadProfile.GENERAL);
    }

    /** 게시판의 기존 첨부 형식에 MP4·WebM을 더한다. 다른 업무의 허용 범위는 그대로 둔다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public Long uploadBoardFiles(List<MultipartFile> files) throws IOException {
        return createFileGroup(files, UploadProfile.BOARD);
    }

    /** DB 트랜잭션 밖에서 물리 저장을 마친 게시글 첨부 스테이징 토큰. */
    public static final class PreparedBoardUpload {
        private final Long masterId;
        private final boolean createdMaster;
        private final String targetPath;
        private final List<FileStorageService.StoredObject> storedObjects;
        private final List<FileStorageTxCoordinator.UploadedEntry> uploadedEntries;
        private final long totalBytes;
        private final boolean personal;

        private PreparedBoardUpload(Long masterId, boolean createdMaster, String targetPath,
                List<FileStorageService.StoredObject> storedObjects,
                List<FileStorageTxCoordinator.UploadedEntry> uploadedEntries, long totalBytes, boolean personal) {
            this.masterId = masterId;
            this.createdMaster = createdMaster;
            this.targetPath = targetPath;
            this.storedObjects = List.copyOf(storedObjects);
            this.uploadedEntries = List.copyOf(uploadedEntries);
            this.totalBytes = totalBytes;
            this.personal = personal;
        }

        public Long masterId() { return masterId; }
        public boolean hasUploadedEntries() { return !uploadedEntries.isEmpty(); }
        boolean createdMaster() { return createdMaster; }
        String targetPath() { return targetPath; }
        List<FileStorageService.StoredObject> storedObjects() { return storedObjects; }
        List<FileStorageTxCoordinator.UploadedEntry> uploadedEntries() { return uploadedEntries; }
        long totalBytes() { return totalBytes; }
        /** 올린 사람의 저장 한도에 드는가. */
        boolean personal() { return personal; }
    }

    /**
     * 게시글 첨부 1~2단계: 형식/한도/권한을 검증하고 물리 파일만 DB 트랜잭션 밖에서 저장한다.
     * 후속 게시글 쓰기 트랜잭션에서 {@link #commitPreparedBoardUpload} 로 메타데이터를 확정하고,
     * 실패하면 {@link #compensatePreparedBoardUpload} 로 스테이징 파일을 정리한다.
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public PreparedBoardUpload prepareBoardFiles(@Nullable Long existingFileGroupId, List<MultipartFile> files)
            throws IOException {
        boolean creatingGroup = (existingFileGroupId == null);
        if (!creatingGroup) {
            storageCoordinator.executeReadOnly(() -> {
                FileMaster master = fileMasterRepository.findById(existingFileGroupId)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                accessPolicy.assertAppendable(master);
                return null;
            });
        }

        uploadValidator.validateUploadBatch(files, creatingGroup, UploadProfile.BOARD);
        if (!FileUploadValidator.hasNonEmptyFile(files)) {
            return new PreparedBoardUpload(
                    existingFileGroupId, false, "general/" + existingFileGroupId, List.of(), List.of(), 0L, true);
        }
        attachmentQuota.precheck(FileUploadValidator.incomingBytes(files));
        return storeForLaterCommit(existingFileGroupId, files, true);
    }

    /**
     * 자기 저장 한도를 따로 세는 업무({@link nuri.business.domain.file.PersonalQuotaExemption})가 파일 하나를 새 묶음으로 올린다. 올린 사람의 한도는 보지
     * 않으므로 그 업무가 자기 한도를 확정 트랜잭션에서 본다. 확정과 보상은 게시글과 같이 {@link #commitPreparedBoardUpload}·
     * {@link #compensatePreparedBoardUpload} 로 한다.
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public PreparedBoardUpload prepareOutsidePersonalQuota(MultipartFile file) throws IOException {
        List<MultipartFile> files = List.of(file);
        uploadValidator.validateUploadBatch(files, true, UploadProfile.GENERAL);
        return storeForLaterCommit(null, files, false);
    }

    private PreparedBoardUpload storeForLaterCommit(@Nullable Long existingFileGroupId, List<MultipartFile> files, boolean personal)
            throws IOException {
        boolean creatingGroup = existingFileGroupId == null;
        long totalBytes = FileUploadValidator.incomingBytes(files);
        Long targetId = creatingGroup
                ? required(storageCoordinator.executeWrite(() -> fileMasterRepository.save(FileMaster.create()))
                        .getAtchFileSn(), "자동 생성된 atchFileSn 은 null 일 수 없습니다")
                : existingFileGroupId;
        String targetPath = "general/" + targetId;
        List<FileStorageService.StoredObject> storedObjects = new ArrayList<>();
        List<FileStorageTxCoordinator.UploadedEntry> uploaded = new ArrayList<>();
        try {
            for (MultipartFile file : files) {
                if (file.isEmpty()) {
                    continue;
                }
                FileStorageService.StoredObject stored = storageService.storeForCompensation(file, targetPath);
                storedObjects.add(stored);
                uploaded.add(new FileStorageTxCoordinator.UploadedEntry(
                        stored.filename(), file.getOriginalFilename(),
                        StringUtils.getFilenameExtension(file.getOriginalFilename()), file.getSize()));
            }
        } catch (RuntimeException failure) {
            storageCoordinator.compensateStoredFiles(targetPath, storedObjects, failure);
            if (creatingGroup) {
                storageCoordinator.deleteMasterIfEmptyBestEffort(targetId, failure);
            }
            throw failure;
        }
        return new PreparedBoardUpload(targetId, creatingGroup, targetPath, storedObjects, uploaded, totalBytes, personal);
    }

    /** 게시글 쓰기 트랜잭션(Phase 3) 안에서 부모 잠금·재인가·할당량 예약 및 상세 메타데이터를 확정한다. */
    @Transactional
    public Long commitPreparedBoardUpload(PreparedBoardUpload prepared) {
        PreparedBoardUpload checked = required(prepared, "prepared 는 null 일 수 없습니다");
        if (!checked.hasUploadedEntries()) {
            return checked.masterId();
        }
        FileMaster managedMaster = fileMasterRepository.findByIdForUpdate(checked.masterId())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        if (!checked.createdMaster()) {
            accessPolicy.assertAppendable(managedMaster);
        }
        if (checked.personal()) {
            attachmentQuota.reserve(checked.totalBytes());
        }
        int nextSequence = checked.createdMaster() ? 1 : storageCoordinator.maxFileSequence(managedMaster) + 1;
        storageCoordinator.persistUploadedEntries(
                managedMaster, checked.targetPath(), checked.uploadedEntries(), nextSequence);
        return checked.masterId();
    }

    /** 게시글 쓰기 트랜잭션 실패·롤백 시 TX 밖에서 저장한 스테이징 파일(및 빈 신규 마스터)을 보상 정리한다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void compensatePreparedBoardUpload(@Nullable PreparedBoardUpload prepared, RuntimeException failure) {
        storageCoordinator.compensatePreparedBoardUpload(prepared, failure);
    }

    private Long createFileGroup(List<MultipartFile> files, UploadProfile profile) throws IOException {
        uploadValidator.validateUploadBatch(files, true, profile);
        attachmentQuota.precheck(FileUploadValidator.incomingBytes(files));
        FileMaster master = storageCoordinator.executeWrite(() -> fileMasterRepository.save(FileMaster.create()));
        Long atchFileSn = required(master.getAtchFileSn(), "자동 생성된 atchFileSn 은 null 일 수 없습니다");
        storeFileDetails(master, atchFileSn, files, 1);
        return atchFileSn;
    }

    private void storeFileDetails(FileMaster master, Long masterId, List<MultipartFile> files, int firstSequence) {
        storageCoordinator.writeFileDetails(master, masterId, files, firstSequence, "general/" + masterId);
    }

    public List<FileDto> getFileList(Long atchFileSn) {
        return readSupport.listFiles(atchFileSn, this::convertToDto);
    }

    /** 일반 상세 열람은 부모를 잠그지 않고, 한 번 읽은 첨부 값만 복사한다. */
    public FileReadSnapshot getReadSnapshot(Long atchFileSn) {
        return readSupport.snapshot(atchFileSn);
    }

    /** 내용에 결속된 저장은 append/delete와 같은 부모 잠금을 잡은 뒤 현재 값을 비교한다. */
    @Transactional
    public FileReadSnapshot getReadSnapshotForUpdate(Long atchFileSn) {
        return readSupport.snapshotForUpdate(atchFileSn);
    }

    /** 첨부 개수 상한 검사와 파일 추가를 같은 부모 잠금 아래 직렬화한다. */
    @Transactional
    public int countFilesForUpdate(@Nullable Long atchFileSn) {
        return atchFileSn == null ? 0 : readSupport.snapshotForUpdate(atchFileSn).files().size();
    }

    /** 파일 다운로드를 위한 리소스 조회 — 메타데이터 조회·인가 후 DB 연결 밖에서 저장소를 읽는다. */
    @Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
    public Resource getFileResource(Long atchFileSn, Integer fileSn) throws IOException {
        return readSupport.loadFileResource(atchFileSn, fileSn);
    }

    public MyAttachmentUsage getMyAttachmentUsage(Pageable pageable) {
        String loginId = SecurityUtil.getCurrentLoginId().orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        var page = fileDetailRepository.findUsageByUploader(
                loginId, PageRequest.of(pageable.getPageNumber(), pageable.getPageSize()));
        var ids = page.getContent().stream().map(FileDetailRepository.UsageRow::getMasterId)
                .collect(Collectors.toSet());
        var unused = accessPolicy.unreferenced(ids);
        var files = page.map(detail -> {
            boolean reclaimable = loginId.equals(detail.getUploaderId()) && unused.contains(detail.getMasterId());
            return new MyAttachmentUsage.UsageItem(reclaimable ? detail.getDetailId() : null,
                    reclaimable ? detail.getOriginalName() : null, detail.getSizeBytes() == null ? 0L : detail.getSizeBytes());
        });
        return new MyAttachmentUsage(fileDetailRepository.sumFileSizeByUploader(loginId), attachmentQuota.limitBytes(),
                PageResponse.of(files));
    }

    @Transactional(propagation = Propagation.SUPPORTS)
    public void reclaimUnusedFile(UUID detailId) {
        var id = required(detailId, "detailId 는 null 일 수 없습니다");
        record Target(Long masterId, Integer fileSn) {}
        var target = storageCoordinator.executeReadOnly(() -> {
            var detail = fileDetailRepository.findOneById(id)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            return new Target(detail.getFileMaster().getAtchFileSn(), detail.getAtchFileSeq());
        });
        deleteFileChecked(target.masterId(), target.fileSn(), id);
    }

    @Transactional(propagation = Propagation.SUPPORTS)
    public void deleteFile(Long atchFileSn, Integer fileSn) throws IOException {
        deleteFileChecked(atchFileSn, fileSn, null);
    }

    private void deleteFileChecked(Long atchFileSn, Integer fileSn, @Nullable UUID reclaimId) {
        Long masterId = required(atchFileSn, "atchFileSn 는 null 일 수 없습니다");
        Integer targetFileSn = required(fileSn, "fileSn 는 null 일 수 없습니다");
        if (storageCoordinator.isStandaloneTransaction()) {
            deleteFileOutsideTransaction(masterId, targetFileSn, reclaimId);
            return;
        }
        FileMaster master = fileMasterRepository.findByIdForUpdate(masterId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        FileDetail detail = findDetail(master.getAtchFileSn(), targetFileSn);
        checkDeletion(master, detail, reclaimId);

        fileDetailRepository.delete(required(detail, "detail 는 null 일 수 없습니다"));
        scheduleStoredFileDeletion(detail);
    }

    private void checkDeletion(FileMaster master, FileDetail detail, @Nullable UUID reclaimId) {
        if (reclaimId == null) {
            accessPolicy.assertDeletable(master);
        } else {
            // 같은 순번으로 다시 올린 파일은 이전 화면의 삭제 대상이 아니다.
            if (!reclaimId.equals(detail.getId())) throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION);
            accessPolicy.assertReclaimable(master);
        }
    }

    private void deleteFileOutsideTransaction(Long masterId, Integer fileSn, @Nullable UUID reclaimId) {
        DeletionCandidate candidate = storageCoordinator.executeReadOnly(() -> {
            FileMaster master = fileMasterRepository.findById(masterId)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            FileDetail detail = findDetail(master.getAtchFileSn(), fileSn);
            checkDeletion(master, detail, reclaimId);
            return new DeletionCandidate(
                    required(detail.getId(), "file detail identity is required"),
                    required(detail.getStrgFileNm(), "detail.getStrgFileNm() 는 null 일 수 없습니다"),
                    required(detail.getFileStrgPath(), "detail.getFileStrgPath() 는 null 일 수 없습니다"));
        });

        // Phase 2: 저장소 삭제 식별자 확보는 DB 연결·FOR UPDATE 잠금 밖에서 실행한다.
        String identity = storageService.captureDeletionIdentity(candidate.storedFilename(), candidate.storagePath());

        // Phase 3: STATUS_UNKNOWN 실패 시 커밋된 의도의 anchor 를 잃지 않도록 보상을 생략한다.
        boolean[] txCallbackStarted = new boolean[1];
        try {
            storageCoordinator.executeWriteWithoutResult(() -> {
                txCallbackStarted[0] = true;
                TransactionUtils.runAfterRollback(() -> storageService.releaseDeletionIdentity(identity));
                FileMaster managedMaster = fileMasterRepository.findByIdForUpdate(masterId)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                FileDetail managedDetail = findDetail(managedMaster.getAtchFileSn(), fileSn);
                checkDeletion(managedMaster, managedDetail, reclaimId);
                if (!matchesDeletionCandidate(candidate, managedDetail)) {
                    throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION);
                }
                fileDetailRepository.delete(managedDetail);
                enqueueFileDeletion(candidate.detailId(), candidate.storedFilename(), candidate.storagePath(), identity);
            });
        } catch (RuntimeException failure) {
            if (!txCallbackStarted[0]) {
                releaseDeletionIdentityBestEffort(identity, failure);
            }
            throw failure;
        }
    }

    private static final int MAX_DISCARD_ATTEMPTS = 2;
    private static final PreparedAttachmentDiscard EMPTY_PREPARED = new PreparedAttachmentDiscard(List.of(), Map.of());
    private static final ThreadLocal<PreparedAttachmentDiscard> ACTIVE_PREPARED_DISCARD = new ThreadLocal<>();

    /**
     * 어떤 업무 참조도 남지 않은 첨부 묶음을 통째로 지운다(ADR-0042 — 콘텐츠 페이지 파기·미사용 첨부 정리).
     *
     * <p>단독 호출에서는 짧은 읽기 TX → TX/잠금 밖 식별자 확보 → 부모 잠금·참조/상세 TOCTOU 재검증·삭제 3단계로 실행한다.
     * 외부 {@link #callWithPreparedDiscard} 컨텍스트 안에서는 사전 확보한 식별자를 재사용해 행 잠금 중 동기 I/O 를 피한다.
     *
     * @return 지웠으면 true, 첨부가 없거나 아직 참조가 남아 지우지 않았으면 false
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public boolean discardUnreferencedAttachment(Long atchFileSn) {
        Long masterId = required(atchFileSn, "atchFileSn 는 null 일 수 없습니다");
        PreparedAttachmentDiscard prepared = ACTIVE_PREPARED_DISCARD.get();
        if (prepared != null) {
            return readSupport.discardUnreferenced(
                    masterId, detail -> schedulePreparedOrDirectDeletion(masterId, detail, prepared));
        }
        if (storageCoordinator.isStandaloneTransaction()) {
            return discardUnreferencedOutsideTransaction(masterId);
        }
        return readSupport.discardUnreferenced(masterId, this::scheduleStoredFileDeletion);
    }

    @Transactional(propagation = Propagation.SUPPORTS)
    public boolean isStandaloneTransaction() {
        return storageCoordinator.isStandaloneTransaction();
    }

    /**
     * 도메인 삭제·교체 트랜잭션이 단독 호출될 때 후보 첨부 묶음의 삭제 식별자를 TX·행 잠금 밖에서 미리 확보한다.
     * 이미 외부 트랜잭션이 활성화된 호출에서는 기존 트랜잭션에 그대로 참여한다.
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public <T> T callWithPreparedDiscard(Supplier<Collection<Long>> masterIdsSupplier, Supplier<T> action) {
        required(masterIdsSupplier, "masterIdsSupplier 는 null 일 수 없습니다");
        required(action, "action 은 null 일 수 없습니다");
        if (!storageCoordinator.isStandaloneTransaction()) {
            return action.get();
        }
        Map<Long, List<DeletionCandidate>> candidatesByMaster = storageCoordinator.executeReadOnly(() -> {
            Collection<Long> rawIds = masterIdsSupplier.get();
            if (rawIds == null || rawIds.isEmpty()) {
                return Map.of();
            }
            Set<Long> orderedIds = new TreeSet<>();
            for (Long id : rawIds) {
                if (id != null) {
                    orderedIds.add(id);
                }
            }
            Map<Long, List<DeletionCandidate>> snapshot = new HashMap<>();
            for (Long masterId : orderedIds) {
                FileMaster master = fileMasterRepository.findById(masterId).orElse(null);
                if (master == null) {
                    continue;
                }
                List<DeletionCandidate> details = toDeletionCandidates(fileDetailRepository.findByFileMaster(master));
                if (!details.isEmpty()) {
                    snapshot.put(masterId, details);
                }
            }
            return snapshot;
        });

        if (candidatesByMaster.isEmpty()) {
            return storageCoordinator.executeWrite(() -> {
                PreparedAttachmentDiscard previous = ACTIVE_PREPARED_DISCARD.get();
                ACTIVE_PREPARED_DISCARD.set(EMPTY_PREPARED);
                try {
                    return action.get();
                } finally {
                    if (previous == null) {
                        ACTIVE_PREPARED_DISCARD.remove();
                    } else {
                        ACTIVE_PREPARED_DISCARD.set(previous);
                    }
                }
            });
        }

        PreparedAttachmentDiscard prepared = capturePreparedDiscard(candidatesByMaster);
        boolean[] txCallbackStarted = new boolean[1];
        boolean[] rollbackConfirmed = new boolean[1];
        T result;
        try {
            result = storageCoordinator.executeWrite(() -> {
                txCallbackStarted[0] = true;
                TransactionUtils.runAfterRollback(() -> {
                    rollbackConfirmed[0] = true;
                    releasePreparedBestEffort(prepared, false, null);
                });
                PreparedAttachmentDiscard previous = ACTIVE_PREPARED_DISCARD.get();
                ACTIVE_PREPARED_DISCARD.set(prepared);
                try {
                    return action.get();
                } finally {
                    if (previous == null) {
                        ACTIVE_PREPARED_DISCARD.remove();
                    } else {
                        ACTIVE_PREPARED_DISCARD.set(previous);
                    }
                }
            });
        } catch (RuntimeException failure) {
            if (!txCallbackStarted[0]) {
                releasePreparedBestEffort(prepared, false, failure);
            } else if (!rollbackConfirmed[0]) {
                // 커밋 결과 불명확(STATUS_UNKNOWN) — 이미 소비된 의도의 앵커는 보존하고 미소비 앵커만 해제한다.
                releasePreparedBestEffort(prepared, true, failure);
            }
            throw failure;
        }
        releasePreparedBestEffort(prepared, true, null);
        return result;
    }

    @Transactional(propagation = Propagation.SUPPORTS)
    public void runWithPreparedDiscard(Supplier<Collection<Long>> masterIdsSupplier, Runnable action) {
        required(action, "action 은 null 일 수 없습니다");
        callWithPreparedDiscard(masterIdsSupplier, () -> {
            action.run();
            return null;
        });
    }

    private boolean discardUnreferencedOutsideTransaction(Long masterId) {
        for (int attempt = 0; attempt < MAX_DISCARD_ATTEMPTS; attempt++) {
            List<DeletionCandidate> candidates = storageCoordinator.executeReadOnly(() -> {
                FileMaster master = fileMasterRepository.findById(masterId).orElse(null);
                if (master == null || accessPolicy.referenced(masterId)) {
                    return null;
                }
                return toDeletionCandidates(fileDetailRepository.findByFileMaster(master));
            });
            if (candidates == null) {
                return false;
            }
            List<CapturedDeletion> captured = captureDeletionIdentities(candidates);
            boolean[] txCallbackStarted = new boolean[1];
            boolean[] rollbackConfirmed = new boolean[1];
            DiscardOutcome outcome;
            try {
                outcome = storageCoordinator.executeWrite(() -> {
                    txCallbackStarted[0] = true;
                    TransactionUtils.runAfterRollback(() -> {
                        rollbackConfirmed[0] = true;
                        releaseCapturedBestEffort(captured, null);
                    });
                    FileMaster managedMaster = fileMasterRepository.findByIdForUpdate(masterId).orElse(null);
                    if (managedMaster == null || accessPolicy.referenced(masterId)) {
                        return DiscardOutcome.NOT_DISCARDED;
                    }
                    List<FileDetail> currentDetails = fileDetailRepository.findByFileMaster(managedMaster);
                    if (!matchesAllCandidates(candidates, currentDetails)) {
                        return DiscardOutcome.RETRY;
                    }
                    Map<UUID, CapturedDeletion> byDetailId = new HashMap<>();
                    for (CapturedDeletion entry : captured) {
                        byDetailId.put(entry.detailId(), entry);
                    }
                    for (FileDetail detail : currentDetails) {
                        fileDetailRepository.delete(required(detail, "detail 는 null 일 수 없습니다"));
                        CapturedDeletion match = byDetailId.get(detail.getId());
                        enqueueFileDeletion(match.detailId(), match.storedFilename(), match.storagePath(),
                                match.identity());
                    }
                    fileDetailRepository.flush();
                    fileMasterRepository.delete(managedMaster);
                    return DiscardOutcome.DELETED;
                });
            } catch (RuntimeException failure) {
                if (!txCallbackStarted[0]) {
                    releaseCapturedBestEffort(captured, failure);
                } else if (!rollbackConfirmed[0]) {
                    // STATUS_UNKNOWN — 커밋되었을 수 있는 의도의 앵커를 보존한다.
                }
                throw failure;
            }
            if (outcome == DiscardOutcome.DELETED) {
                return true;
            }
            releaseCapturedBestEffort(captured, null);
            if (outcome == DiscardOutcome.NOT_DISCARDED) {
                return false;
            }
        }
        throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                "첨부파일 상태가 변경되었습니다. 다시 시도해 주세요.");
    }

    private PreparedAttachmentDiscard capturePreparedDiscard(Map<Long, List<DeletionCandidate>> candidatesByMaster) {
        List<CapturedDeletion> allCaptured = new ArrayList<>();
        Map<UUID, CapturedDeletion> byDetailId = new HashMap<>();
        try {
            for (List<DeletionCandidate> candidates : candidatesByMaster.values()) {
                for (DeletionCandidate candidate : candidates) {
                    String identity = storageService.captureDeletionIdentity(
                            candidate.storedFilename(), candidate.storagePath());
                    CapturedDeletion entry = new CapturedDeletion(
                            candidate.detailId(), candidate.storedFilename(), candidate.storagePath(), identity);
                    allCaptured.add(entry);
                    byDetailId.put(entry.detailId(), entry);
                }
            }
            return new PreparedAttachmentDiscard(allCaptured, byDetailId);
        } catch (RuntimeException failure) {
            releaseCapturedBestEffort(allCaptured, failure);
            throw failure;
        }
    }

    private List<CapturedDeletion> captureDeletionIdentities(List<DeletionCandidate> candidates) {
        List<CapturedDeletion> captured = new ArrayList<>(candidates.size());
        try {
            for (DeletionCandidate candidate : candidates) {
                String identity = storageService.captureDeletionIdentity(
                        candidate.storedFilename(), candidate.storagePath());
                captured.add(new CapturedDeletion(
                        candidate.detailId(), candidate.storedFilename(), candidate.storagePath(), identity));
            }
            return captured;
        } catch (RuntimeException failure) {
            releaseCapturedBestEffort(captured, failure);
            throw failure;
        }
    }

    private List<DeletionCandidate> toDeletionCandidates(List<FileDetail> details) {
        List<DeletionCandidate> candidates = new ArrayList<>(details.size());
        for (FileDetail detail : details) {
            candidates.add(new DeletionCandidate(
                    required(detail.getId(), "file detail identity is required"),
                    required(detail.getStrgFileNm(), "detail.getStrgFileNm() 는 null 일 수 없습니다"),
                    required(detail.getFileStrgPath(), "detail.getFileStrgPath() 는 null 일 수 없습니다")));
        }
        return candidates;
    }

    private static boolean matchesAllCandidates(List<DeletionCandidate> candidates, List<FileDetail> currentDetails) {
        if (candidates.size() != currentDetails.size()) {
            return false;
        }
        Map<UUID, DeletionCandidate> byId = new HashMap<>();
        for (DeletionCandidate candidate : candidates) {
            byId.put(candidate.detailId(), candidate);
        }
        for (FileDetail detail : currentDetails) {
            DeletionCandidate candidate = byId.get(detail.getId());
            if (candidate == null || !matchesDeletionCandidate(candidate, detail)) {
                return false;
            }
        }
        return true;
    }

    private void schedulePreparedOrDirectDeletion(
            Long masterId, FileDetail detail, PreparedAttachmentDiscard prepared) {
        CapturedDeletion match = prepared.consumeIfMatches(detail);
        if (match == null) {
            // 동시 append 등으로 사전 확보 스냅샷에 없던 파일은 잠금 안에서 동기 스토리지 I/O 를 수행하지 않고 409 로 롤백한다.
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "첨부파일 상태가 변경되었습니다. 다시 시도해 주세요.");
        }
        enqueueFileDeletion(match.detailId(), match.storedFilename(), match.storagePath(), match.identity());
    }

    private void releasePreparedBestEffort(
            PreparedAttachmentDiscard prepared, boolean unconsumedOnly, @Nullable RuntimeException failure) {
        List<CapturedDeletion> toRelease = new ArrayList<>();
        for (CapturedDeletion entry : prepared.allCaptured()) {
            if (!unconsumedOnly || !prepared.isConsumed(entry.detailId())) {
                toRelease.add(entry);
            }
        }
        releaseCapturedBestEffort(toRelease, failure);
    }

    private void releaseCapturedBestEffort(List<CapturedDeletion> captured, @Nullable RuntimeException failure) {
        for (int index = captured.size() - 1; index >= 0; index--) {
            String identity = captured.get(index).identity();
            try {
                storageService.releaseDeletionIdentity(identity);
            } catch (RuntimeException cleanupFailure) {
                if (failure != null) {
                    failure.addSuppressed(cleanupFailure);
                }
                log.error("Failed to release deletion identity preparation (type={})",
                        cleanupFailure.getClass().getSimpleName());
            }
        }
    }

    private enum DiscardOutcome { DELETED, NOT_DISCARDED, RETRY }

    private record CapturedDeletion(UUID detailId, String storedFilename, String storagePath, String identity) {}

    private static final class PreparedAttachmentDiscard {
        private final List<CapturedDeletion> allCaptured;
        private final Map<UUID, CapturedDeletion> byDetailId;
        private final Set<UUID> consumedDetailIds = new HashSet<>();

        private PreparedAttachmentDiscard(
                List<CapturedDeletion> allCaptured, Map<UUID, CapturedDeletion> byDetailId) {
            this.allCaptured = allCaptured;
            this.byDetailId = byDetailId;
        }

        private List<CapturedDeletion> allCaptured() {
            return allCaptured;
        }

        private boolean isConsumed(UUID detailId) {
            return consumedDetailIds.contains(detailId);
        }

        private @Nullable CapturedDeletion consumeIfMatches(FileDetail detail) {
            UUID detailId = detail.getId();
            if (detailId == null) {
                return null;
            }
            CapturedDeletion candidate = byDetailId.get(detailId);
            if (candidate == null
                    || !candidate.storedFilename().equals(detail.getStrgFileNm())
                    || !candidate.storagePath().equals(detail.getFileStrgPath())
                    || !consumedDetailIds.add(detailId)) {
                return null;
            }
            return candidate;
        }
    }

    private void scheduleStoredFileDeletion(FileDetail detail) {
        String filename = required(detail.getStrgFileNm(), "detail.getStrgFileNm() 는 null 일 수 없습니다");
        String targetPath = required(detail.getFileStrgPath(), "detail.getFileStrgPath() 는 null 일 수 없습니다");
        String identity = storageService.captureDeletionIdentity(filename, targetPath);
        TransactionUtils.runAfterRollback(() -> storageService.releaseDeletionIdentity(identity));
        enqueueFileDeletion(required(detail.getId(), "file detail identity is required"), filename, targetPath, identity);
    }

    private void enqueueFileDeletion(UUID detailId, String filename, String targetPath, String identity) {
        var intent = new FileDeletionIntent(filename, targetPath, identity);
        durableWork.enqueue(new DurableWork(detailId,
                FileDeletionWorkHandler.TYPE, objectMapper.writeValueAsString(intent)));
    }

    private void releaseDeletionIdentityBestEffort(String identity, RuntimeException failure) {
        try {
            storageService.releaseDeletionIdentity(identity);
        } catch (RuntimeException cleanupFailure) {
            failure.addSuppressed(cleanupFailure);
            log.error("Failed to release deletion identity preparation (type={})",
                    cleanupFailure.getClass().getSimpleName());
        }
    }

    private static boolean matchesDeletionCandidate(DeletionCandidate candidate, FileDetail detail) {
        return candidate.detailId().equals(detail.getId())
                && candidate.storedFilename().equals(detail.getStrgFileNm())
                && candidate.storagePath().equals(detail.getFileStrgPath());
    }

    private FileDetail findDetail(Long masterId, Integer fileSn) {
        return fileDetailRepository.findByFileMasterAtchFileSnAndAtchFileSeq(masterId, fileSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    private record DeletionCandidate(UUID detailId, String storedFilename, String storagePath) {}

    public FileDto getFileDetail(Long atchFileSn, Integer fileSn) {
        return readSupport.getDetail(atchFileSn, fileSn, this::convertToDto);
    }

    /** 파일 수정 (추가 업로드) */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void updateFiles(Long atchFileSn, List<MultipartFile> files) throws IOException {
        appendToFileGroup(atchFileSn, files, UploadProfile.GENERAL);
    }

    /** 게시판의 기존 묶음에 추가한다. 원 업로더 판정·상한·롤백 보상은 공용 경로와 같다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void updateBoardFiles(Long atchFileSn, List<MultipartFile> files) throws IOException {
        appendToFileGroup(atchFileSn, files, UploadProfile.BOARD);
    }

    private void appendToFileGroup(Long atchFileSn, List<MultipartFile> files, UploadProfile profile)
            throws IOException {
        Long masterId = required(atchFileSn, "atchFileSn 는 null 일 수 없습니다");
        if (storageCoordinator.isStandaloneTransaction()) {
            storageCoordinator.appendOutsideTransaction(masterId, files, profile);
            return;
        }
        // 외부 트랜잭션이 이미 열린 호출(예: 게시글 수정)은 상세가 없는 묶음도 같은 부모 행을 잠가 max+1 경쟁을 막는다.
        FileMaster master = fileMasterRepository.findByIdForUpdate(masterId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        accessPolicy.assertAppendable(master);
        uploadValidator.validateUploadBatch(files, false, profile);

        int maxSn = fileDetailRepository.findByFileMaster(required(master, "master 는 null 일 수 없습니다"))
                .stream()
                .mapToInt(FileDetail::getAtchFileSeq)
                .max()
                .orElse(0);
        storeFileDetails(master, masterId, files, maxSn + 1);
    }

    private FileDto convertToDto(FileDetail d) {
        return FileDto.builder()
                .atchFileSn(d.getFileMaster().getAtchFileSn())
                .fileSn(d.getAtchFileSeq())
                .orignlFileNm(d.getOrgnlFileNm())
                .fileExtsn(d.getFileEstn())
                .fileMg(d.getFileSz())
                .fileCn(d.getFileCn())
                .crtDt(d.getCrtDt())
                .build();
    }
}
