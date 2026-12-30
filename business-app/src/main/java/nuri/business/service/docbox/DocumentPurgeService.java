package nuri.business.service.docbox;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.function.Supplier;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.domain.docbox.StoredDocument;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 휴지통의 문서를 모든 버전의 파일까지 지운다(ADR-0088).
 *
 * <p>첨부 → 문서함 순으로 잠근 뒤 아직 휴지통에 있는지 다시 본다. 다시 보지 않으면 막 되돌린 문서의 파일이 지워진다. 저장소의 파일을 지우는 일은 첨부
 * 서비스가 영속 작업으로 넘긴다.</p>
 */
@Service
@Transactional(readOnly = true)
public class DocumentPurgeService {

    private final DocumentBoxRepository boxes;
    private final StoredDocumentRepository documents;
    private final DocumentVersionRepository versions;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final DocumentAccess access;

    public DocumentPurgeService(DocumentBoxRepository boxes, DocumentBoxTargetRepository targets, StoredDocumentRepository documents,
                                DocumentVersionRepository versions, AttachmentAssignmentPolicy attachmentAssignmentPolicy) {
        this.boxes = boxes;
        this.documents = documents;
        this.versions = versions;
        this.attachmentAssignmentPolicy = attachmentAssignmentPolicy;
        this.access = new DocumentAccess(boxes, targets);
    }

    /** 쓰기 대상이 기한을 기다리지 않고 지운다. 휴지통도 한도에 세므로 이 길이 없으면 가득 찬 문서함이 한 달 동안 막힌다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void purgeDocument(Long kpngDocSn, Integer version) {
        Long docSn = Objects.requireNonNull(kpngDocSn);
        purge(docSn, () -> {
            StoredDocument document = documents.findById(docSn).orElseThrow(DocumentAccess::missing);
            DocumentBox box = boxes.findById(document.getDocBoxSn()).orElseThrow(DocumentAccess::missing);
            access.assertWritable(box);
            EntityVersions.assertCurrent(version, document.getVersion());
            if (!document.trashed()) {
                throw DocumentAccess.conflict("휴지통에 있는 문서만 영구 삭제할 수 있습니다.");
            }
            return versions.findFiles(docSn);
        }, () -> {
            // 쓰기 트랜잭션 안에서 엔티티를 잠금 전에 올리면 L1 캐시에 옛 값이 남으므로 프로젝션만 읽는다.
            Long docBoxSn = documents.findDocBoxSn(docSn).orElseThrow(DocumentAccess::missing);
            DocumentAccess.Standing standing = access.standing(docBoxSn);
            if (!standing.reads()) {
                throw DocumentAccess.missing();
            }
            if (!standing.writes()) {
                throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
            }
        }, access::lockWritable, document -> {
            EntityVersions.assertCurrent(version, document.getVersion());
            if (!document.trashed()) {
                throw DocumentAccess.conflict("휴지통에 있는 문서만 영구 삭제할 수 있습니다.");
            }
            return true;
        });
    }

    /**
     * 기한이 지난 문서를 지운다. 고른 뒤 되돌렸으면 두고 넘어간다.
     *
     * @return 지웠는가
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public boolean purgeExpired(Long kpngDocSn, LocalDateTime before) {
        Long docSn = Objects.requireNonNull(kpngDocSn);
        boolean[] purged = new boolean[1];
        purge(docSn, () -> documents.findById(docSn)
                        .filter(document -> document.trashed() && document.getDelDt().isBefore(before))
                        .map(unused -> versions.findFiles(docSn))
                        .orElseGet(List::of),
                () -> {},
                sn -> boxes.findByIdForUpdate(sn).orElseThrow(DocumentAccess::missing),
                document -> purged[0] = document.trashed() && document.getDelDt().isBefore(before));
        return purged[0];
    }

    private void purge(Long kpngDocSn, Supplier<List<Long>> candidateFiles, Runnable preLockCheck,
                       Consumer<Long> lockBox, Predicate<StoredDocument> confirmed) {
        attachmentAssignmentPolicy.runWithPreparedDiscards(candidateFiles, () -> {
            preLockCheck.run();
            List<Long> files = versions.findFiles(kpngDocSn);
            attachmentAssignmentPolicy.lockMastersInOrder(files.toArray(Long[]::new));
            lockBox.accept(documents.findDocBoxSn(kpngDocSn).orElseThrow(DocumentAccess::missing));
            StoredDocument document = documents.findById(kpngDocSn).orElseThrow(DocumentAccess::missing);
            if (!confirmed.test(document)) {
                return;
            }
            // 첨부를 잠근 뒤 문서함을 기다리는 사이 되돌려 새 버전을 올리고 다시 지웠으면 잠그지 않은 파일이 있다.
            if (!files.equals(versions.findFiles(kpngDocSn))) {
                throw DocumentAccess.conflict("그사이 문서가 바뀌었습니다. 다시 확인해 주세요.");
            }
            versions.removeAll(kpngDocSn);
            documents.delete(document);
            documents.flush();
            for (Long file : files) {
                attachmentAssignmentPolicy.releaseIfUnreferenced(file);
            }
        });
    }
}
