package nuri.business.service.cms;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.cms.CmsContentFile;
import nuri.business.domain.cms.CmsContentFileRepository;
import nuri.business.domain.cms.CmsContentRevisionFileRepository;
import nuri.business.domain.file.FileDetail;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.FileService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 콘텐츠 페이지가 쓰는 첨부의 귀속(ADR-0039 결정 8, ADR-0042).
 *
 * <p>문서의 이미지 칸과 내려받기 파일 칸은 기존 업로드 API 로 올린 첨부를 가리킨다. 초안을 저장할 때 아직 이 페이지에 속하지 않은 첨부를
 * 귀속시킨다: 원 업로더만(첨부 할당 정책), 다른 페이지에 속하지 않은 것만, 파일이 하나뿐인 첨부만, 칸 종류가 받는 확장자만. 첨부 열람은
 * 마스터 단위로 판정되므로 파일 하나 규칙이 다른 파일을 함께 공개하는 일을 막는다 — 마스터를 잠근 뒤 세어 같은 마스터에 파일을 더하는
 * 요청과 경합하지 않는다. 귀속 행의 FK 가 일반 파일 API 의 삭제를 막는다.
 *
 * <p>귀속을 푸는 길은 둘이다(ADR-0042). 초안 저장은 초안에도 어느 게시본에도 쓰이지 않는 첨부의 귀속을 풀고, 페이지 삭제·파기는 페이지의
 * 귀속을 모두 푼다. 푼 첨부는 다른 업무 참조가 남지 않았을 때만 파일까지 지운다(파일 서비스가 판정한다). 참조를 확인하지 못하면
 * (조회 실패) 작업 전체가 되돌아간다 — 저장·삭제·파기가 실패로 끝나고 아무것도 지우지 않는다.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class CmsContentFileService {

    /** 이미지 칸이 받는 확장자. SVG 는 문서 안에서 스크립트를 실을 수 있어, bmp 는 화면이 그리지 않는 형식이라 받지 않는다. */
    static final Set<String> IMAGE_EXTENSIONS = Set.of("png", "jpg", "jpeg", "gif");
    /** 내려받기 파일 칸이 받는 확장자. 일반 업로드가 받는 문서 형식이고, 안을 볼 수 없는 압축 파일은 받지 않는다. */
    static final Set<String> FILE_EXTENSIONS = Set.of("pdf", "hwp", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt");

    private final CmsContentFileRepository contentFileRepository;
    private final CmsContentRevisionFileRepository revisionFileRepository;
    private final FileMasterRepository fileMasterRepository;
    private final FileDetailRepository fileDetailRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final FileService fileService;
    private @Nullable PlatformTransactionManager transactionManager;

    @Autowired(required = false)
    public void setTransactionManager(@Nullable PlatformTransactionManager transactionManager) {
        this.transactionManager = transactionManager;
    }

    public static boolean supportsOutsideTransactionDiscard(@Nullable CmsContentFileService service) {
        if (service == null || TransactionSynchronizationManager.isActualTransactionActive()) {
            return false;
        }
        CmsContentFileService target = unwrapTarget(service);
        return (target.fileService != null && target.fileService.isStandaloneTransaction())
                || target.transactionManager != null;
    }

    private static CmsContentFileService unwrapTarget(CmsContentFileService service) {
        if (service instanceof org.springframework.aop.framework.Advised advised) {
            try {
                Object target = advised.getTargetSource().getTarget();
                if (target instanceof CmsContentFileService unwrapped) {
                    return unwrapped;
                }
            } catch (Exception ignored) {
                return service;
            }
        }
        return service;
    }

    public List<Long> findAllAttachmentIds(Long contsSn) {
        return contentFileRepository.findAttachmentIdsByContsSn(contsSn);
    }

    public List<Long> findUnusedAttachmentIds(Long contsSn, Set<Long> keep) {
        return contentFileRepository.findRevisionUnreferencedAttachmentIds(contsSn).stream()
                .filter(id -> !keep.contains(id))
                .toList();
    }

    public List<Long> findAttachmentIdsUnusedOutsideRevision(Long contsSn, Long excludedRvsnSn, Set<Long> keep) {
        return contentFileRepository.findAttachmentIdsUnusedOutsideRevision(contsSn, excludedRvsnSn).stream()
                .filter(id -> !keep.contains(id))
                .toList();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public <T> T callWithPreparedDiscard(Supplier<Collection<Long>> masterIdsSupplier, Supplier<T> action) {
        if (fileService != null && fileService.isStandaloneTransaction()) {
            return fileService.callWithPreparedDiscard(masterIdsSupplier, action);
        }
        if (transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive()) {
            return new TransactionTemplate(transactionManager).execute(status -> action.get());
        }
        return action.get();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void runWithPreparedDiscard(Supplier<Collection<Long>> masterIdsSupplier, Runnable action) {
        callWithPreparedDiscard(masterIdsSupplier, () -> {
            action.run();
            return null;
        });
    }

    private static final String IMAGE_EXTENSION_MESSAGE = "이미지 파일(png·jpg·gif)만 쓸 수 있습니다";
    private static final String FILE_EXTENSION_MESSAGE =
            "내려받기 파일은 pdf·hwp·doc·docx·xls·xlsx·ppt·pptx·txt 만 쓸 수 있습니다";

    /** 문서가 가리키는 첨부 가운데 아직 이 페이지에 속하지 않은 것을 귀속시킨다. 칸 종류마다 받는 형식이 다르다. */
    @Transactional
    public void claim(Long contsSn, CmsDocumentValidator.Normalized document) {
        claimAttachments(contsSn, document, document.attachments(), null);
    }

    /** 초안 저장 안에서 새 첨부 귀속과 미사용 첨부 회수 후보 탐색을 한 번에 수행한다. */
    @Transactional
    public int syncDraftAttachments(Long contsSn, CmsDocumentValidator.Normalized document) {
        Set<Long> keptAttachments = document.attachments();
        List<CmsContentFile> unused = findUnused(contsSn, keptAttachments);
        claimAttachments(contsSn, document, keptAttachments, unused);
        release(unused);
        return unused.size();
    }

    private void claimAttachments(Long contsSn, CmsDocumentValidator.Normalized document, Set<Long> keptAttachments,
            @Nullable List<CmsContentFile> precomputedUnused) {
        Map<Long, CmsContentFile> owned = owned(contsSn, keptAttachments);
        String loginId = SecurityUtil.getCurrentLoginId().orElse(null);
        List<Long> orderedAttachments = keptAttachments.stream().sorted().toList();
        Set<Long> imageAttachments = document.images();
        List<Long> toClaim = new ArrayList<>();
        for (Long atchFileSn : orderedAttachments) {
            boolean image = imageAttachments.contains(atchFileSn);
            Set<String> extensions = image ? IMAGE_EXTENSIONS : FILE_EXTENSIONS;
            String extensionMessage = image ? IMAGE_EXTENSION_MESSAGE : FILE_EXTENSION_MESSAGE;
            CmsContentFile existing = owned.get(atchFileSn);
            if (existing != null) {
                // 이미 귀속된 첨부라도 칸 종류가 받는 형식이어야 한다 — 이미지로 귀속된 파일을 내려받기 칸으로 옮겨도 같은 규칙을 본다.
                assertExtension(fileDetailRepository.findByFileMasterAtchFileSnAndAtchFileSeq(atchFileSn,
                        existing.getAtchFileSeq()).orElse(null), extensions, extensionMessage);
                continue;
            }
            if (contentFileRepository.findByAtchFileSn(atchFileSn).isPresent()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "다른 페이지에 쓰인 파일입니다. 파일을 새로 올려 주세요");
            }
            // 잠금 획득 전 비관적 잠금 없이 존재·귀속 가능 여부를 선검사해 거부 시 다른 첨부 행 잠금을 잡지 않는다.
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            toClaim.add(atchFileSn);
        }
        if (toClaim.isEmpty()) {
            return;
        }
        // 같은 초안 저장 안에서 새로 붙이는 첨부와 빠지는 첨부(releaseUnused 대상)의 FileMaster 를
        // 식별자 오름차순으로 함께 선잠금해 DeptJobService 등 타 도메인과의 교착을 막는다.
        Set<Long> claimSet = new HashSet<>(toClaim);
        TreeSet<Long> lockOrder = new TreeSet<>(toClaim);
        List<CmsContentFile> releaseCandidates = precomputedUnused != null
                ? precomputedUnused
                : findUnused(contsSn, keptAttachments);
        for (CmsContentFile file : releaseCandidates) {
            if (file.getAtchFileSn() != null) {
                lockOrder.add(file.getAtchFileSn());
            }
        }
        Map<Long, FileMaster> lockedMasters = new HashMap<>();
        for (Long lockId : lockOrder) {
            Optional<FileMaster> locked = fileMasterRepository.findByIdForUpdate(lockId);
            if (claimSet.contains(lockId)) {
                FileMaster master = locked.orElseThrow(
                        () -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "파일을 찾을 수 없습니다"));
                lockedMasters.put(lockId, master);
            }
        }
        for (Long atchFileSn : toClaim) {
            boolean image = imageAttachments.contains(atchFileSn);
            Set<String> extensions = image ? IMAGE_EXTENSIONS : FILE_EXTENSIONS;
            String extensionMessage = image ? IMAGE_EXTENSION_MESSAGE : FILE_EXTENSION_MESSAGE;
            if (contentFileRepository.findByAtchFileSn(atchFileSn).isPresent()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "다른 페이지에 쓰인 파일입니다. 파일을 새로 올려 주세요");
            }
            FileMaster master = lockedMasters.get(atchFileSn);
            attachmentAssignmentPolicy.assertLockedAssignable(atchFileSn);
            List<FileDetail> details = fileDetailRepository.findByFileMaster(master);
            if (details.size() != 1) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "파일은 하나씩 올려 주세요");
            }
            FileDetail detail = details.get(0);
            assertExtension(detail, extensions, extensionMessage);
            contentFileRepository.save(CmsContentFile.create(contsSn, atchFileSn, detail.getAtchFileSeq(),
                    loginId, LocalDateTime.now()));
        }
    }

    private static void assertExtension(FileDetail detail, Set<String> extensions, String message) {
        String extension = detail == null || detail.getFileEstn() == null ? "" : detail.getFileEstn().toLowerCase(Locale.ROOT);
        if (!extensions.contains(extension)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message);
        }
    }

    /** 이 페이지에 이미 속한 첨부. 게시는 문서의 모든 첨부가 여기 있어야 한다. */
    public Map<Long, CmsContentFile> owned(Long contsSn, Set<Long> atchFileSns) {
        if (atchFileSns.isEmpty()) {
            return new HashMap<>();
        }
        return contentFileRepository.findByContsSnAndAtchFileSnIn(contsSn, atchFileSns).stream()
                .collect(Collectors.toMap(CmsContentFile::getAtchFileSn, Function.identity()));
    }

    /**
     * 초안에도 어느 게시본에도 쓰이지 않는 첨부의 귀속을 푼다(초안 저장 직후). 게시본이 쓰는 첨부는 게시본이 지워지지 않는 한 남는다 —
     * 지난 게시본을 편집기로 불러와도 그 이미지가 그대로 열린다. 귀속을 푼 첨부는 다른 업무 참조가 없으면 파일까지 지운다.
     *
     * @return 귀속을 푼 첨부 수
     */
    @Transactional
    public int releaseUnused(Long contsSn, Set<Long> keep) {
        List<CmsContentFile> unused = findUnused(contsSn, keep);
        release(unused);
        return unused.size();
    }

    private List<CmsContentFile> findUnused(Long contsSn, Set<Long> keep) {
        return contentFileRepository.findByContsSn(contsSn).stream()
                .filter(file -> !keep.contains(file.getAtchFileSn()))
                .filter(file -> !revisionFileRepository.existsByIdContsFileSn(file.getContsFileSn()))
                .toList();
    }

    /** 페이지의 귀속을 모두 푼다(페이지 삭제·파기 — 게시본 첨부 집합을 먼저 지운 뒤 부른다). */
    @Transactional
    public void releaseAll(Long contsSn) {
        release(contentFileRepository.findByContsSn(contsSn));
    }

    private void release(List<CmsContentFile> files) {
        if (files.isEmpty()) {
            return;
        }
        List<Long> orderedAtchFileSns = files.stream()
                .map(CmsContentFile::getAtchFileSn)
                .filter(Objects::nonNull)
                .distinct()
                .sorted()
                .toList();
        contentFileRepository.deleteAll(files);
        // 파일 서비스는 JDBC 로 남은 참조를 센다 — 귀속 행 삭제를 먼저 내보내야 이 페이지의 참조가 남은 것으로 읽히지 않는다.
        contentFileRepository.flush();
        for (Long atchFileSn : orderedAtchFileSns) {
            fileService.discardUnreferencedAttachment(atchFileSn);
        }
    }
}
