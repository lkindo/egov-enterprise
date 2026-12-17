package nuri.business.service.file;

import lombok.extern.slf4j.Slf4j;
import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.file.FileDetail;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.service.file.FileUploadValidator.UploadProfile;
import nuri.business.service.file.dto.FileDto;
import nuri.business.service.file.dto.FileReadSnapshot;
import nuri.business.service.file.dto.MyAttachmentUsage;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.PageRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import nuri.foundation.core.storage.FileStorageService;
import nuri.foundation.core.util.TransactionUtils;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.springframework.util.unit.DataSize;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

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

        private PreparedBoardUpload(Long masterId, boolean createdMaster, String targetPath,
                List<FileStorageService.StoredObject> storedObjects,
                List<FileStorageTxCoordinator.UploadedEntry> uploadedEntries, long totalBytes) {
            this.masterId = masterId;
            this.createdMaster = createdMaster;
            this.targetPath = targetPath;
            this.storedObjects = List.copyOf(storedObjects);
            this.uploadedEntries = List.copyOf(uploadedEntries);
            this.totalBytes = totalBytes;
        }

        public Long masterId() { return masterId; }
        public boolean hasUploadedEntries() { return !uploadedEntries.isEmpty(); }
        boolean createdMaster() { return createdMaster; }
        String targetPath() { return targetPath; }
        List<FileStorageService.StoredObject> storedObjects() { return storedObjects; }
        List<FileStorageTxCoordinator.UploadedEntry> uploadedEntries() { return uploadedEntries; }
        long totalBytes() { return totalBytes; }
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
                    existingFileGroupId, false, "general/" + existingFileGroupId, List.of(), List.of(), 0L);
        }

        long totalBytes = FileUploadValidator.incomingBytes(files);
        attachmentQuota.precheck(totalBytes);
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
        return new PreparedBoardUpload(targetId, creatingGroup, targetPath, storedObjects, uploaded, totalBytes);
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
        attachmentQuota.reserve(checked.totalBytes());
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
                .collect(java.util.stream.Collectors.toSet());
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
        FileDetail detail = fileDetailRepository
                .findByFileMasterAtchFileSnAndAtchFileSeq(master.getAtchFileSn(), targetFileSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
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
            FileDetail detail = fileDetailRepository
                    .findByFileMasterAtchFileSnAndAtchFileSeq(master.getAtchFileSn(), fileSn)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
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
                FileDetail managedDetail = fileDetailRepository
                        .findByFileMasterAtchFileSnAndAtchFileSeq(managedMaster.getAtchFileSn(), fileSn)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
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

    /**
     * 어떤 업무 참조도 남지 않은 첨부 묶음을 통째로 지운다(ADR-0042 — 콘텐츠 페이지 파기·미사용 첨부 정리).
     *
     * @return 지웠으면 true, 첨부가 없거나 아직 참조가 남아 지우지 않았으면 false
     */
    @Transactional
    public boolean discardUnreferencedAttachment(Long atchFileSn) {
        return readSupport.discardUnreferenced(atchFileSn, this::scheduleStoredFileDeletion);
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
