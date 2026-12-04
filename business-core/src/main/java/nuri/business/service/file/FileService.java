package nuri.business.service.file;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.core.service.BaseAbstractService;
import nuri.foundation.core.storage.FileStorageService;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import tools.jackson.databind.ObjectMapper;
import nuri.foundation.core.util.TransactionUtils;
import nuri.business.domain.file.FileDetail;

import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.service.file.dto.FileDto;
import nuri.business.service.file.dto.FileReadSnapshot;
import lombok.extern.slf4j.Slf4j;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.StringUtils;
import org.springframework.util.unit.DataSize;
import org.springframework.web.multipart.MultipartFile;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.function.Supplier;
import java.util.stream.Collectors;

/**
 * 파일 저장 서비스 구현체
 * - 전자정부 표준프레임워크 5.0 호환성 인증 요건 충족을 위한 서비스 구현
 */
@Slf4j
@Service
@Transactional(readOnly = true)
public class FileService extends BaseAbstractService {

    private final FileMasterRepository fileMasterRepository;
    private final FileDetailRepository fileDetailRepository;
    private final FileStorageService storageService;
    private final FileAccessPolicy accessPolicy;
    private final DurableWorkPort durableWork;
    private final ObjectMapper objectMapper;
    private final PlatformTransactionManager transactionManager;
    /** 업로드 내용 검사 연동 지점(UploadContentScanner). 기관이 빈을 등록하지 않으면 형식 검사만 적용된다. */
    private UploadContentScanner uploadContentScanner = UploadContentScanner.ALLOW_ALL;
    /** 사람당 첨부 저장 한도. 스프링이 늘 주입하고, 시험이 직접 만든 서비스만 한도 없이 돈다. */
    private AttachmentQuota attachmentQuota = AttachmentQuota.disabled();

    // [Security] 허용된 파일 확장자 화이트리스트
    private static final List<String> ALLOWED_EXTENSIONS = Arrays.asList(
            "jpg", "jpeg", "png", "gif", "bmp", // 이미지
            "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "hwp", "txt", // 문서
            "zip", "7z", "rar" // 압축
    );
    private static final int MAX_FILES_PER_REQUEST = 20;
    /** FileDetail.orgnlFileNm의 @Column(length = 300)과 같은 상한. */
    private static final int MAX_ORIGINAL_FILENAME_LENGTH = 300;
    private static final long MAX_FILE_SIZE_BYTES = 10L * 1024 * 1024;
    private static final long MAX_REQUEST_SIZE_BYTES = 50L * 1024 * 1024;
    private long maxFileSizeBytes = MAX_FILE_SIZE_BYTES;
    private long maxRequestSizeBytes = MAX_REQUEST_SIZE_BYTES;
    private static final String NO_FILE_MESSAGE = "올릴 파일이 없습니다. 내용이 있는 파일을 선택해 주세요.";
    private static final int SIGNATURE_READ_SIZE = 16;

    private enum UploadProfile { GENERAL, BOARD }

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
        this.transactionManager = transactionManager;
    }

    /** 기관이 등록한 업로드 내용 검사기를 쓴다(없으면 {@link UploadContentScanner#ALLOW_ALL}). */
    @Autowired(required = false)
    public void setUploadContentScanner(UploadContentScanner uploadContentScanner) {
        this.uploadContentScanner = uploadContentScanner == null ? UploadContentScanner.ALLOW_ALL : uploadContentScanner;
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
        this.maxFileSizeBytes = positiveBytesOrDefault(maxFileSize, MAX_FILE_SIZE_BYTES);
        this.maxRequestSizeBytes = positiveBytesOrDefault(maxRequestSize, MAX_REQUEST_SIZE_BYTES);
    }

    private static long positiveBytesOrDefault(@Nullable DataSize configured, long defaultBytes) {
        if (configured == null) {
            return defaultBytes;
        }
        long bytes = configured.toBytes();
        return bytes > 0 ? bytes : defaultBytes;
    }

    /**
     * 파일 업로드 (멀티파트)
     */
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
        private final List<UploadedEntry> uploadedEntries;
        private final long totalBytes;

        private PreparedBoardUpload(
                Long masterId,
                boolean createdMaster,
                String targetPath,
                List<FileStorageService.StoredObject> storedObjects,
                List<UploadedEntry> uploadedEntries,
                long totalBytes) {
            this.masterId = masterId;
            this.createdMaster = createdMaster;
            this.targetPath = targetPath;
            this.storedObjects = List.copyOf(storedObjects);
            this.uploadedEntries = List.copyOf(uploadedEntries);
            this.totalBytes = totalBytes;
        }

        public Long masterId() {
            return masterId;
        }

        public boolean hasUploadedEntries() {
            return !uploadedEntries.isEmpty();
        }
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
            executeReadOnly(() -> {
                FileMaster master = fileMasterRepository.findById(existingFileGroupId)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                accessPolicy.assertAppendable(master);
                return null;
            });
        }

        validateUploadBatch(files, creatingGroup, UploadProfile.BOARD);
        if (!hasNonEmptyFile(files)) {
            return new PreparedBoardUpload(
                    existingFileGroupId, false, "general/" + existingFileGroupId, List.of(), List.of(), 0L);
        }

        long totalBytes = incomingBytes(files);
        attachmentQuota.precheck(totalBytes);

        Long targetId;
        if (creatingGroup) {
            FileMaster master = executeWrite(() -> fileMasterRepository.save(FileMaster.create()));
            targetId = required(master.getAtchFileSn(), "자동 생성된 atchFileSn 은 null 일 수 없습니다");
        } else {
            targetId = existingFileGroupId;
        }

        String targetPath = "general/" + targetId;
        List<FileStorageService.StoredObject> storedObjects = new ArrayList<>();
        List<UploadedEntry> uploaded = new ArrayList<>();
        try {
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
        } catch (RuntimeException failure) {
            compensateStoredFiles(targetPath, storedObjects, failure);
            if (creatingGroup) {
                deleteMasterIfEmptyBestEffort(targetId, failure);
            }
            throw failure;
        }
        return new PreparedBoardUpload(targetId, creatingGroup, targetPath, storedObjects, uploaded, totalBytes);
    }

    /** 게시글 쓰기 트랜잭션(Phase 3) 안에서 부모 잠금·재인가·할당량 예약 및 상세 메타데이터를 확정한다. */
    @Transactional
    public Long commitPreparedBoardUpload(PreparedBoardUpload prepared) {
        required(prepared, "prepared 는 null 일 수 없습니다");
        if (!prepared.hasUploadedEntries()) {
            return prepared.masterId();
        }
        FileMaster managedMaster = fileMasterRepository.findByIdForUpdate(prepared.masterId())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        if (!prepared.createdMaster) {
            accessPolicy.assertAppendable(managedMaster);
        }
        attachmentQuota.reserve(prepared.totalBytes);
        int nextSequence = prepared.createdMaster ? 1 : maxFileSequence(managedMaster) + 1;
        persistUploadedEntries(managedMaster, prepared.targetPath, prepared.uploadedEntries, nextSequence);
        return prepared.masterId();
    }

    /** 게시글 쓰기 트랜잭션 실패·롤백 시 TX 밖에서 저장한 스테이징 파일(및 빈 신규 마스터)을 보상 정리한다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void compensatePreparedBoardUpload(@Nullable PreparedBoardUpload prepared, RuntimeException failure) {
        if (prepared == null) {
            return;
        }
        compensateStoredFiles(prepared.targetPath, prepared.storedObjects, failure);
        if (prepared.createdMaster) {
            deleteMasterIfEmptyBestEffort(prepared.masterId(), failure);
        }
    }

    private Long createFileGroup(List<MultipartFile> files, UploadProfile profile) throws IOException {
        // 선(先) 검증 패스: 하나라도 거부되면 어떤 DB 행·파일도 쓰지 않는다(단독 호출에서는 DB 연결을 잡지 않는다).
        validateUploadBatch(files, true, profile);
        attachmentQuota.precheck(incomingBytes(files));

        FileMaster master = executeWrite(() -> fileMasterRepository.save(FileMaster.create()));
        Long atchFileSn = required(master.getAtchFileSn(), "자동 생성된 atchFileSn 은 null 일 수 없습니다");

        storeFileDetails(master, atchFileSn, files, 1, "general/" + atchFileSn);

        return atchFileSn;
    }

    /**
     * 첨부파일 목록 조회
     */
    public List<FileDto> getFileList(Long atchFileSn) {
        if (atchFileSn == null)
            return List.of();
        FileMaster master = fileMasterRepository.findById(required(atchFileSn, "atchFileSn 는 null 일 수 없습니다"))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // [IDOR] 인증만으로는 부족하다 — 이 첨부에 도달할 근거가 있는 주체인지 검증한다.
        accessPolicy.assertReadable(master);
        return fileDetailRepository.findByFileMaster(required(master, "master 는 null 일 수 없습니다")).stream()
                .map(this::convertToDto)
                .collect(Collectors.toList());
    }

    /** 일반 상세 열람은 부모를 잠그지 않고, 한 번 읽은 첨부 값만 복사한다. */
    public FileReadSnapshot getReadSnapshot(Long atchFileSn) {
        if (atchFileSn == null) return FileReadSnapshot.empty();
        FileMaster master = fileMasterRepository.findById(atchFileSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        return readSnapshot(master);
    }

    /** 내용에 결속된 저장은 append/delete와 같은 부모 잠금을 잡은 뒤 현재 값을 비교한다. */
    @Transactional
    public FileReadSnapshot getReadSnapshotForUpdate(Long atchFileSn) {
        if (atchFileSn == null) return FileReadSnapshot.empty();
        FileMaster master = fileMasterRepository.findByIdForUpdate(atchFileSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        return readSnapshot(master);
    }

    private FileReadSnapshot readSnapshot(FileMaster master) {
        accessPolicy.assertReadable(master);
        return new FileReadSnapshot(fileDetailRepository.findByFileMaster(master).stream()
                .map(FileReadSnapshot.Entry::from).toList());
    }

    /**
     * 파일 다운로드를 위한 리소스 조회 — 메타데이터 조회와 인가 판정만 읽기 트랜잭션에서 수행하고,
     * 저장소 I/O({@code loadAsResource})는 DB 연결을 반납한 뒤 실행한다.
     */
    @Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
    public Resource getFileResource(Long atchFileSn, Integer fileSn) throws IOException {
        StoredResourceRef ref = executeReadOnly(() -> {
            FileDetail detail = fileDetailRepository
                    .findByFileMasterAtchFileSnAndAtchFileSeq(required(atchFileSn, "atchFileSn 는 null 일 수 없습니다"),
                            required(fileSn, "fileSn 는 null 일 수 없습니다"))
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            // [IDOR] 다운로드는 목록보다 노출이 크다 — 같은 도달성 기준을 적용한다.
            accessPolicy.assertReadable(detail.getFileMaster());
            return new StoredResourceRef(
                    required(detail.getStrgFileNm(), "detail.getStrgFileNm() 는 null 일 수 없습니다"),
                    required(detail.getFileStrgPath(), "detail.getFileStrgPath() 는 null 일 수 없습니다"),
                    detail.getOrgnlFileNm());
        });

        Resource stored = storageService.loadAsResource(ref.storedFilename(), ref.storagePath());
        if (!StringUtils.hasText(ref.originalFilename())) {
            return stored;
        }
        return new NamedResource(stored, ref.originalFilename());
    }

    private record NamedResource(Resource delegate, String filename) implements Resource {
        @Override public boolean exists() { return delegate.exists(); }
        @Override public boolean isReadable() { return delegate.isReadable(); }
        @Override public boolean isOpen() { return delegate.isOpen(); }
        @Override public boolean isFile() { return delegate.isFile(); }
        @Override public java.net.URL getURL() throws IOException { return delegate.getURL(); }
        @Override public java.net.URI getURI() throws IOException { return delegate.getURI(); }
        @Override public java.io.File getFile() throws IOException { return delegate.getFile(); }
        @Override public java.nio.channels.ReadableByteChannel readableChannel() throws IOException { return delegate.readableChannel(); }
        @Override public long contentLength() throws IOException { return delegate.contentLength(); }
        @Override public long lastModified() throws IOException { return delegate.lastModified(); }
        @Override public Resource createRelative(String relativePath) throws IOException { return delegate.createRelative(relativePath); }
        @Override public String getFilename() { return filename; }
        @Override public String getDescription() { return delegate.getDescription(); }
        @Override public InputStream getInputStream() throws IOException { return delegate.getInputStream(); }
    }

    /**
     * 파일 삭제 (단건) — 단독 호출에서는 메타데이터 조회·인가 판정(짧은 읽기 TX) → 저장소 삭제 식별자 확보(TX/행 잠금 밖)
     * → 부모 잠금·TOCTOU 재검증·상세 삭제 및 내구 의도 저장(짧은 쓰기 TX) 3단계로 실행한다.
     * 외부 트랜잭션이 이미 열려 있으면(예: 업무 엔티티 변경과 한 커밋 경계) 기존 트랜잭션에 참여한다.
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void deleteFile(Long atchFileSn, Integer fileSn) throws IOException {
        Long masterId = required(atchFileSn, "atchFileSn 는 null 일 수 없습니다");
        Integer targetFileSn = required(fileSn, "fileSn 는 null 일 수 없습니다");
        if (transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive()) {
            deleteFileOutsideTransaction(masterId, targetFileSn);
            return;
        }
        FileMaster master = fileMasterRepository.findByIdForUpdate(masterId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // 잠금 대기 중 다른 삭제가 끝날 수 있으므로 상세는 부모 잠금을 얻은 뒤 처음 조회한다.
        FileDetail detail = fileDetailRepository
                .findByFileMasterAtchFileSnAndAtchFileSeq(master.getAtchFileSn(), targetFileSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // [인가] 삭제는 열람보다 위험하다 — 공유 근거로는 지울 수 없고, 관리자도 개인 귀속 첨부는 지우지 못한다.
        //   HTTP 로 처음 노출되는 경로(DELETE /files/{atchFileSn}/{fileSn})이므로 저장소를 건드리기 전에 판정한다.
        accessPolicy.assertDeletable(master);

        fileDetailRepository.delete(required(detail, "detail 는 null 일 수 없습니다"));
        scheduleStoredFileDeletion(detail);
    }

    private void deleteFileOutsideTransaction(Long masterId, Integer fileSn) {
        // Phase 1: 짧은 읽기 TX 로 존재·삭제 인가를 먼저 판정하고 커넥션을 반납한다.
        DeletionCandidate candidate = executeReadOnly(() -> {
            FileMaster master = fileMasterRepository.findById(masterId)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            FileDetail detail = fileDetailRepository
                    .findByFileMasterAtchFileSnAndAtchFileSeq(master.getAtchFileSn(), fileSn)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            accessPolicy.assertDeletable(master);
            return new DeletionCandidate(
                    required(detail.getId(), "file detail identity is required"),
                    required(detail.getStrgFileNm(), "detail.getStrgFileNm() 는 null 일 수 없습니다"),
                    required(detail.getFileStrgPath(), "detail.getFileStrgPath() 는 null 일 수 없습니다"));
        });

        // Phase 2: 저장소 삭제 식별자 확보(S3 HEAD 또는 로컬 하드링크+해시)는 DB 연결·FOR UPDATE 잠금 밖에서 실행한다.
        String identity = storageService.captureDeletionIdentity(candidate.storedFilename(), candidate.storagePath());

        // Phase 3: 짧은 쓰기 TX 에서 부모 잠금 + 인가/대상 일치 재검증(TOCTOU 방어) + 상세 삭제·의도 저장을 원자 확정한다.
        //   커밋 결과가 불명확한 STATUS_UNKNOWN 실패에서는 커밋된 의도의 anchor 를 잃지 않도록 보상을 생략한다.
        boolean[] txCallbackStarted = new boolean[1];
        try {
            executeWriteWithoutResult(() -> {
                txCallbackStarted[0] = true;
                TransactionUtils.runAfterRollback(() -> storageService.releaseDeletionIdentity(identity));
                FileMaster managedMaster = fileMasterRepository.findByIdForUpdate(masterId)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                FileDetail managedDetail = fileDetailRepository
                        .findByFileMasterAtchFileSnAndAtchFileSeq(managedMaster.getAtchFileSn(), fileSn)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                accessPolicy.assertDeletable(managedMaster);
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

    private static boolean matchesDeletionCandidate(DeletionCandidate candidate, FileDetail detail) {
        return candidate.detailId().equals(detail.getId())
                && candidate.storedFilename().equals(detail.getStrgFileNm())
                && candidate.storagePath().equals(detail.getFileStrgPath());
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

    /**
     * 어떤 업무 참조도 남지 않은 첨부 묶음을 통째로 지운다(ADR-0042 — 콘텐츠 페이지 파기·미사용 첨부 정리).
     *
     * <p>일반 파일 API 의 삭제와 달리 업로더·관리자 판정을 다시 보지 않는다. 호출자는 업무 권한을 확인하고 자기 참조 행을 먼저 지운 뒤
     * (JPA 변경을 flush 한 뒤) 부른다. 다른 참조원이 하나라도 가리키면 지우지 않고 false 를 준다 — 같은 업로더가 다른 업무에 함께 건
     * 첨부를 깨지 않는다. 참조원 조회 자체가 실패하면 PostgreSQL 이 트랜잭션을 중단시키므로 호출한 작업 전체가 되돌아간다(아무것도
     * 지우지 않는다). 메타데이터 삭제와 실물 삭제 의도를 같은 트랜잭션에 커밋한다(실물은 커밋 뒤 내구 작업).
     *
     * @return 지웠으면 true, 첨부가 없거나 아직 참조가 남아 지우지 않았으면 false
     */
    @Transactional
    public boolean discardUnreferencedAttachment(Long atchFileSn) {
        FileMaster master = fileMasterRepository.findByIdForUpdate(required(atchFileSn, "atchFileSn 는 null 일 수 없습니다"))
                .orElse(null);
        if (master == null || accessPolicy.referenced(atchFileSn)) {
            return false;
        }
        for (FileDetail detail : fileDetailRepository.findByFileMaster(master)) {
            fileDetailRepository.delete(required(detail, "detail 는 null 일 수 없습니다"));
            scheduleStoredFileDeletion(detail);
        }
        fileDetailRepository.flush();
        fileMasterRepository.delete(master);
        return true;
    }

    /**
     * 메타데이터 삭제와 의도를 함께 커밋한다. 저장 실패는 업무를 롤백하고, 물리 삭제 실패는
     * 내구 작업의 재시도 대상이다. 재시도는 최초 실물 식별자를 검증해 교체 파일을 보존한다.
     */
    private void scheduleStoredFileDeletion(FileDetail detail) {
        String filename = required(detail.getStrgFileNm(), "detail.getStrgFileNm() 는 null 일 수 없습니다");
        String targetPath = required(detail.getFileStrgPath(), "detail.getFileStrgPath() 는 null 일 수 없습니다");
        String identity = storageService.captureDeletionIdentity(filename, targetPath);
        // Each capture owns a distinct hard-link preparation, so compensating this rollback
        // cannot remove the identity used by another committed deletion of the same detail.
        TransactionUtils.runAfterRollback(() -> storageService.releaseDeletionIdentity(identity));
        enqueueFileDeletion(required(detail.getId(), "file detail identity is required"), filename, targetPath, identity);
    }

    private void enqueueFileDeletion(java.util.UUID detailId, String filename, String targetPath, String identity) {
        var intent = new FileDeletionIntent(filename, targetPath, identity);
        durableWork.enqueue(new DurableWork(detailId,
                FileDeletionWorkHandler.TYPE, objectMapper.writeValueAsString(intent)));
    }

    /**
     * 파일 상세 조회 (단건)
     */
    public FileDto getFileDetail(Long atchFileSn, Integer fileSn) {
        FileDetail detail = fileDetailRepository
                .findByFileMasterAtchFileSnAndAtchFileSeq(required(atchFileSn, "atchFileSn 는 null 일 수 없습니다"),
                        required(fileSn, "fileSn 는 null 일 수 없습니다"))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // [IDOR] 단건 상세도 같은 기준. (현재 HTTP 미노출이나, 노출 시 무가드가 되지 않도록 함께 닫는다.)
        accessPolicy.assertReadable(detail.getFileMaster());
        return convertToDto(detail);
    }

    /**
     * 파일 수정 (추가 업로드)
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void updateFiles(Long atchFileSn, List<MultipartFile> files) throws IOException {
        appendToFileGroup(atchFileSn, files, UploadProfile.GENERAL);
    }

    /** 게시판의 기존 묶음에 추가한다. 원 업로더 판정·상한·롤백 보상은 공용 경로와 같다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void updateBoardFiles(Long atchFileSn, List<MultipartFile> files) throws IOException {
        appendToFileGroup(atchFileSn, files, UploadProfile.BOARD);
    }

    private void appendToFileGroup(Long atchFileSn, List<MultipartFile> files, UploadProfile profile) throws IOException {
        if (transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive()) {
            appendToFileGroupOutsideTransaction(required(atchFileSn, "atchFileSn 는 null 일 수 없습니다"), files, profile);
            return;
        }
        // 외부 트랜잭션이 이미 열린 호출(예: 게시글 수정)은 상세가 없는 묶음도 같은 부모 행을 잠가 max+1 경쟁을 막는다.
        FileMaster master = fileMasterRepository.findByIdForUpdate(required(atchFileSn, "atchFileSn 는 null 일 수 없습니다"))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));

        accessPolicy.assertAppendable(master);
        validateUploadBatch(files, false, profile);

        Integer maxSn = fileDetailRepository.findByFileMaster(required(master, "master 는 null 일 수 없습니다")).stream()
                .mapToInt(FileDetail::getAtchFileSeq)
                .max()
                .orElse(0);

        storeFileDetails(master, atchFileSn, files, maxSn + 1, "general/" + atchFileSn);
    }

    private void appendToFileGroupOutsideTransaction(
            Long masterId,
            List<MultipartFile> files,
            UploadProfile profile) throws IOException {
        // Phase 1: 스토리지 쓰기 전에 짧은 읽기 트랜잭션으로 존재·추가 권한을 먼저 판정한다.
        executeReadOnly(() -> {
            FileMaster master = fileMasterRepository.findById(masterId)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            accessPolicy.assertAppendable(master);
            return null;
        });

        validateUploadBatch(files, false, profile);
        if (!hasNonEmptyFile(files)) {
            return;
        }
        attachmentQuota.precheck(incomingBytes(files));

        // Phase 2~3: 스토리지 저장은 FOR UPDATE 잠금·DB 연결 밖에서 수행하고, 짧은 쓰기 트랜잭션에서
        // 부모 잠금 + 인가 재검증(TOCTOU 방어) + max+1 계산·저장을 원자적으로 확정한다.
        String targetPath = "general/" + masterId;
        uploadAndPersistOutsideTransaction(masterId, files, targetPath, false, (managedMaster, uploaded) -> {
            accessPolicy.assertAppendable(managedMaster);
            int nextSequence = maxFileSequence(managedMaster) + 1;
            persistUploadedEntries(managedMaster, targetPath, uploaded, nextSequence);
        });
    }

    private int maxFileSequence(FileMaster master) {
        return fileDetailRepository.findByFileMaster(required(master, "master 는 null 일 수 없습니다")).stream()
                .mapToInt(FileDetail::getAtchFileSeq)
                .max()
                .orElse(0);
    }

    private static boolean hasNonEmptyFile(List<MultipartFile> files) {
        for (MultipartFile file : files) {
            if (!file.isEmpty()) {
                return true;
            }
        }
        return false;
    }

    /** 이번에 저장할 크기 — 저장 루프처럼 빈 파일은 세지 않는다. */
    private static long incomingBytes(List<MultipartFile> files) {
        long total = 0;
        for (MultipartFile file : files) {
            if (!file.isEmpty()) {
                total += file.getSize();
            }
        }
        return total;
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

    /**
     * DB 트랜잭션과 파일시스템은 하나의 원자 트랜잭션이 아니므로, 영속화 실패 시 이번 호출에서
     * 저장한 파일을 역순으로 보상 삭제한다. 그렇지 않으면 DB 롤백 뒤에도 접근 불가능한 고아 파일이 남는다.
     */
    private void storeFileDetails(
            FileMaster master,
            Long masterId,
            List<MultipartFile> files,
            int firstSequence,
            String targetPath) {
        if (transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive()) {
            storeFileDetailsOutsideTransaction(masterId, files, firstSequence, targetPath);
            return;
        }
        storeFileDetailsInTransaction(master, files, firstSequence, targetPath);
    }

    private void storeFileDetailsInTransaction(
            FileMaster master,
            List<MultipartFile> files,
            int firstSequence,
            String targetPath) {
        List<FileStorageService.StoredObject> storedObjects = new ArrayList<>();
        int fileSequence = firstSequence;
        // 바깥 트랜잭션이 사용자 행 잠금을 커밋까지 쥔다 — 같은 사람의 다른 업로드는 이 판정을 기다린 뒤 커밋된 합으로 다시 본다.
        attachmentQuota.reserve(incomingBytes(files));

        try {
            for (MultipartFile file : files) {
                if (file.isEmpty()) {
                    continue;
                }

                FileStorageService.StoredObject stored = storageService.storeForCompensation(file, targetPath);
                storedObjects.add(stored);

                FileDetail detail = buildFileDetail(master, fileSequence++, targetPath, stored.filename(), file);
                fileDetailRepository.save(detail);
            }
        } catch (RuntimeException failure) {
            compensateStoredFiles(targetPath, storedObjects, failure);
            throw failure;
        }
        List<FileStorageService.StoredObject> storedInThisCall = List.copyOf(storedObjects);
        TransactionUtils.runAfterRollback(() -> compensateStoredFiles(
                targetPath, storedInThisCall, new IllegalStateException("upload rolled back")));
    }

    private void storeFileDetailsOutsideTransaction(
            Long masterId,
            List<MultipartFile> files,
            int firstSequence,
            String targetPath) {
        uploadAndPersistOutsideTransaction(masterId, files, targetPath, true, (managedMaster, uploaded) ->
                persistUploadedEntries(managedMaster, targetPath, uploaded, firstSequence));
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

        // Phase 2: 물리 파일 저장은 DB 연결/트랜잭션 밖에서 실행한다.
        try {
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
        } catch (RuntimeException failure) {
            compensateStoredFiles(targetPath, storedObjects, failure);
            if (deleteEmptyMasterOnFailure) {
                deleteMasterIfEmptyBestEffort(masterId, failure);
            }
            throw failure;
        }

        // Phase 3: 메타데이터 INSERT 만 짧은 쓰기 TX 로 커밋한다.
        //   신규 업로드 시 Phase 1(FileMaster 생성)과 Phase 3 사이의 비정상 프로세스 종료로 남는 미참조 빈 FileMaster 는
        //   별도 수거기 없이 잔존할 수 있으며(GAP-FILE-001), 커밋 결과 불명확(STATUS_UNKNOWN) 시에는
        //   이미 커밋된 상세 행이 가리키는 실물을 잃지 않도록 보상 삭제를 생략한다.
        boolean[] txCallbackStarted = new boolean[1];
        boolean[] confirmedRollback = new boolean[1];
        List<FileStorageService.StoredObject> storedInThisCall = List.copyOf(storedObjects);
        try {
            executeWriteWithoutResult(() -> {
                txCallbackStarted[0] = true;
                TransactionUtils.runAfterRollback(() -> {
                    confirmedRollback[0] = true;
                    compensateStoredFiles(targetPath, storedInThisCall,
                            new IllegalStateException("upload rolled back"));
                });
                FileMaster managedMaster = fileMasterRepository.findByIdForUpdate(masterId)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                // 한도를 넘으면 이 트랜잭션이 되돌아가고, 위 롤백 보상이 방금 저장한 파일(새 묶음이면 빈 마스터까지)을 지운다.
                attachmentQuota.reserve(uploaded.stream().mapToLong(UploadedEntry::size).sum());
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

    private void persistUploadedEntries(
            FileMaster managedMaster,
            String targetPath,
            List<UploadedEntry> uploaded,
            int firstSequence) {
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
            FileMaster master,
            int fileSequence,
            String targetPath,
            String savedFilename,
            MultipartFile file) {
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

    private void deleteMasterIfEmptyBestEffort(Long masterId, RuntimeException failure) {
        try {
            // runAfterRollback(afterCompletion) 시점에는 종료 중인 바깥 TX 표지가 아직 남아 있어
            // 일반 executeWrite 는 새 TX 를 열지 못한다. 항상 REQUIRES_NEW 로 빈 마스터를 삭제·커밋한다.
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

    private void executeRequiresNewWithoutResult(Runnable action) {
        if (transactionManager == null) {
            action.run();
            return;
        }
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        template.executeWithoutResult(status -> action.run());
    }

    private <T> T executeReadOnly(Supplier<T> action) {
        if (transactionManager == null || TransactionSynchronizationManager.isActualTransactionActive()) {
            return action.get();
        }
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setReadOnly(true);
        return template.execute(status -> action.get());
    }

    private <T> T executeWrite(Supplier<T> action) {
        if (transactionManager == null || TransactionSynchronizationManager.isActualTransactionActive()) {
            return action.get();
        }
        return new TransactionTemplate(transactionManager).execute(status -> action.get());
    }

    private void executeWriteWithoutResult(Runnable action) {
        if (transactionManager == null || TransactionSynchronizationManager.isActualTransactionActive()) {
            action.run();
            return;
        }
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> action.run());
    }

    private record UploadedEntry(
            String savedFilename,
            String originalFilename,
            String extension,
            long size) {}

    private record StoredResourceRef(String storedFilename, String storagePath, String originalFilename) {}

    private record DeletionCandidate(java.util.UUID detailId, String storedFilename, String storagePath) {}

    private void compensateStoredFiles(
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

    /**
     * [Security] 파일 확장자 화이트리스트 검징
     */
    private void validateUploadBatch(List<MultipartFile> files, boolean requireNonEmpty, UploadProfile profile) throws IOException {
        // [2026-09-30] 한도가 있는 거부는 한도를 말한다 — 사유 없는 '입력값이 올바르지 않습니다' 로는 무엇을 줄여야 하는지 알 수 없다.
        if (files == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
        }
        if (files.size() > MAX_FILES_PER_REQUEST) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "파일은 한 번에 " + MAX_FILES_PER_REQUEST + "개까지 올릴 수 있습니다.");
        }
        if (requireNonEmpty && files.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
        }

        boolean containsFile = false;
        long totalSize = 0;
        for (MultipartFile file : files) {
            if (file == null) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
            }
            if (file.isEmpty()) {
                continue;
            }
            containsFile = true;
            long size = file.getSize();
            if (size > maxFileSizeBytes) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "파일 하나의 크기는 " + formatSizeLimit(maxFileSizeBytes) + " 이하여야 합니다.");
            }
            if (totalSize > maxRequestSizeBytes - size) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "한 번에 올리는 파일의 전체 크기는 " + formatSizeLimit(maxRequestSizeBytes) + " 이하여야 합니다.");
            }
            totalSize += size;

            String extension = validateFileExtension(file.getOriginalFilename(), profile);
            validateFileSignature(file, extension);
            validateFileContentScan(file, extension);
        }

        if (requireNonEmpty && !containsFile) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
        }
    }

    private static String formatSizeLimit(long bytes) {
        long megabyte = 1024L * 1024;
        if (bytes >= megabyte && bytes % megabyte == 0) {
            return (bytes / megabyte) + "MB";
        }
        if (bytes >= 1024L && bytes % 1024L == 0) {
            return (bytes / 1024L) + "KB";
        }
        return bytes + "B";
    }

    private String validateFileExtension(String filename, UploadProfile profile) {
        validateOriginalFilename(filename);
        String extension = StringUtils.getFilenameExtension(filename);
        if (extension == null) {
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
        extension = extension.toLowerCase(Locale.ROOT);
        if (!ALLOWED_EXTENSIONS.contains(extension)
                && !(profile == UploadProfile.BOARD && BoardMediaSignature.supportsExtension(extension))) {
            log.warn("Blocked file upload attempt with forbidden extension");
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
        return extension;
    }

    /**
     * 원본 파일명이 경로 탐색이나 HTTP 응답 헤더({@code Content-Disposition}) 제어문자 오류를 일으키지 않도록 차단한다.
     * 저장소는 UUID 이름을 쓰더라도 메타데이터({@code orgnlFileNm})가 다운로드 헤더에 그대로 실리기 때문에 저장 전에 막는다.
     */
    private void validateOriginalFilename(String filename) {
        if (filename == null || filename.isBlank()
                || filename.length() > MAX_ORIGINAL_FILENAME_LENGTH
                || !filename.contains(".")) {
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
        if (filename.contains("/") || filename.contains("\\")) {
            log.warn("Blocked file upload attempt with path separator in filename");
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE, "허용되지 않는 파일 이름입니다.");
        }
        for (int index = 0; index < filename.length(); index++) {
            char ch = filename.charAt(index);
            if (isUnsafeFilenameControlChar(ch)) {
                log.warn("Blocked file upload attempt with control character in filename");
                throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE, "허용되지 않는 파일 이름입니다.");
            }
        }
    }

    /**
     * C0/DEL/C1 제어문자와 줄바꿈·양방향 제어(bidi override/isolate) 문자인지 판정한다.
     * 업로드 검사와 기존 행 다운로드 헤더 정제가 같은 기준을 쓰도록 공개한다.
     */
    public static boolean isUnsafeFilenameControlChar(char ch) {
        return ch < 0x20
                || (ch >= 0x7F && ch <= 0x9F)
                || ch == '\u2028'
                || ch == '\u2029'
                || ch == '\u061C'
                || ch == '\u200E'
                || ch == '\u200F'
                || (ch >= '\u202A' && ch <= '\u202E')
                || (ch >= '\u2066' && ch <= '\u2069');
    }

    /**
     * 기관이 연동한 내용 검사기(악성코드 검사)를 부른다. 거부하거나 검사기가 실패하면 저장하지 않는다(fail-closed).
     * 사유 문구에 파일명·검사기 응답을 싣지 않는다.
     */
    private void validateFileContentScan(MultipartFile file, String extension) {
        boolean clean;
        try {
            clean = uploadContentScanner.isClean(file, extension);
        } catch (IOException | RuntimeException failure) {
            log.warn("Upload content scanner failed; rejecting upload (type={})", failure.getClass().getSimpleName());
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE, "파일 검사를 마치지 못해 올리지 않았습니다. 잠시 후 다시 시도해 주세요.");
        }
        if (!clean) {
            log.warn("Blocked file upload by content scanner: extension={}", extension);
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE, "파일 검사에서 차단된 파일입니다.");
        }
    }

    /**
     * 클라이언트 Content-Type은 위조 가능하므로 확장자와 파일 헤더를 직접 대조한다.
     * 이는 안티바이러스 대체가 아니라, 실행파일·다른 형식을 허용 확장자로 바꾸는 가장 흔한 우회를
     * 저장 전에 차단하는 1차 방어다.
     */
    private void validateFileSignature(MultipartFile file, String extension) throws IOException {
        byte[] header;
        try (InputStream input = file.getInputStream()) {
            header = input.readNBytes(BoardMediaSignature.supportsExtension(extension)
                    ? BoardMediaSignature.MAX_HEADER_BYTES : SIGNATURE_READ_SIZE);
        }

        boolean valid = switch (extension) {
            case "jpg", "jpeg" -> startsWith(header, 0xFF, 0xD8, 0xFF);
            case "png" -> startsWith(header, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A);
            case "gif" -> startsWithAscii(header, "GIF87a") || startsWithAscii(header, "GIF89a");
            case "bmp" -> startsWithAscii(header, "BM");
            case "mp4" -> BoardMediaSignature.isMp4(header);
            case "webm" -> BoardMediaSignature.isWebm(header);
            case "pdf" -> startsWithAscii(header, "%PDF-");
            case "doc", "xls", "ppt", "hwp" ->
                    startsWith(header, 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1);
            case "docx", "xlsx", "pptx", "zip" -> isZipSignature(header);
            case "7z" -> startsWith(header, 0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C);
            case "rar" -> startsWith(header, 0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00)
                    || startsWith(header, 0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00);
            // 텍스트는 BOM/인코딩 다양성을 허용하되 NUL 포함 바이너리와 대표 실행 포맷은 거부한다.
            case "txt" -> !containsNullByte(header)
                    && !startsWithAscii(header, "MZ")
                    && !startsWith(header, 0x7F, 0x45, 0x4C, 0x46);
            default -> false;
        };

        if (!valid) {
            log.warn("Blocked file upload with mismatched content signature: extension={}", extension);
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
    }

    private boolean isZipSignature(byte[] header) {
        return startsWith(header, 0x50, 0x4B, 0x03, 0x04)
                || startsWith(header, 0x50, 0x4B, 0x05, 0x06)
                || startsWith(header, 0x50, 0x4B, 0x07, 0x08);
    }

    private boolean startsWithAscii(byte[] bytes, String signature) {
        return startsWith(bytes, signature.chars().toArray());
    }

    private boolean startsWith(byte[] bytes, int... signature) {
        if (bytes.length < signature.length) {
            return false;
        }
        for (int i = 0; i < signature.length; i++) {
            if ((bytes[i] & 0xFF) != signature[i]) {
                return false;
            }
        }
        return true;
    }

    private boolean containsNullByte(byte[] bytes) {
        for (byte value : bytes) {
            if (value == 0) {
                return true;
            }
        }
        return false;
    }
}
