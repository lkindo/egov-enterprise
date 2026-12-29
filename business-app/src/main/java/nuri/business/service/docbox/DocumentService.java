package nuri.business.service.docbox;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.domain.docbox.StoredDocument;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.service.docbox.dto.DocumentBoxDto;
import nuri.business.service.docbox.dto.DocumentBoxViewDto;
import nuri.business.service.docbox.dto.DocumentBoxViewDto.DocumentFolderDto;
import nuri.business.service.docbox.dto.DocumentDto;
import nuri.business.service.docbox.dto.DocumentDto.DocumentVersionDto;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentUpdateRequest;
import nuri.business.service.docbox.dto.DocumentSummaryDto;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 문서함과 문서 읽기, 제목·설명·폴더 바꾸기, 휴지통으로 옮기고 되돌리기(ADR-0088).
 *
 * <p>조회는 볼 수 있는지의 판정과 자료를 같은 시점으로 읽는다. 따로 읽으면 방금 대상에서 빠진 사람이 그 뒤에 올린 문서를 받는다. 쓰기는 문서함을
 * 기다린 뒤 방금 끝난 저장을 보아야 하므로 READ COMMITTED 다.</p>
 */
@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class DocumentService {

    private static final Sort BY_TITLE = Sort.by(Sort.Order.asc("docTtl"), Sort.Order.asc("kpngDocSn"));
    private static final Sort LATEST_TRASH = Sort.by(Sort.Order.desc("delDt"), Sort.Order.desc("kpngDocSn"));

    private final DocumentBoxRepository boxes;
    private final DocumentFolderRepository folders;
    private final StoredDocumentRepository documents;
    private final DocumentVersionRepository versions;
    private final DocumentAccess access;

    public DocumentService(DocumentBoxRepository boxes, DocumentBoxTargetRepository targets, DocumentFolderRepository folders,
                           StoredDocumentRepository documents, DocumentVersionRepository versions) {
        this.boxes = boxes;
        this.folders = folders;
        this.documents = documents;
        this.versions = versions;
        this.access = new DocumentAccess(boxes, targets);
    }

    public List<DocumentBoxDto> getDocumentBoxes() {
        return boxes.findReadable(DocumentAccess.currentUser(), null).stream().map(DocumentService::describe).toList();
    }

    public DocumentBoxViewDto getDocumentBox(Long docBoxSn) {
        DocumentBoxRepository.Row box = boxes.findReadable(DocumentAccess.currentUser(), Objects.requireNonNull(docBoxSn)).stream().findFirst()
                .orElseThrow(DocumentAccess::missing);
        return new DocumentBoxViewDto(describe(box), folders.findRows(docBoxSn).stream()
                .map(row -> new DocumentFolderDto(row.docFldrSn(), row.version(), row.upDocFldrSn(), row.fldrNm(), row.fldrDpth(), row.documents())).toList());
    }

    /**
     * 볼 수 있는 문서함의 문서. 휴지통은 쓰기 대상인 문서함의 것만 나온다.
     *
     * @param docBoxSn  비우면 볼 수 있는 모든 문서함
     * @param docFldrSn 비우면 모든 폴더
     */
    public Page<DocumentSummaryDto> getDocuments(Long docBoxSn, Long docFldrSn, boolean trash, String keyword, Pageable pageable) {
        if (docBoxSn != null) {
            access.assertReadable(docBoxSn);
        }
        return documents.search(DocumentAccess.currentUser(), docBoxSn, docFldrSn, trash, likePattern(keyword),
                PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), trash ? LATEST_TRASH : BY_TITLE))
                .map(row -> new DocumentSummaryDto(row.kpngDocSn(), row.version(), row.docTtl(), row.docBoxSn(), row.docBoxNm(), row.docFldrSn(),
                        row.upDocFldrSn() == null ? null : row.fldrNm(), row.verSeq(), row.orgnlFileNm(), row.fileSz(),
                        row.delDt() == null ? row.atchFileSn() : null, row.uploaderNm(), row.uploadedDt(), row.delDt(), purgeDt(row.delDt())));
    }

    /** 휴지통의 문서는 쓰기 대상에게만 보인다. */
    public DocumentDto getDocument(Long kpngDocSn) {
        StoredDocument document = documents.findById(Objects.requireNonNull(kpngDocSn)).orElseThrow(DocumentAccess::missing);
        DocumentAccess.Standing standing = access.standing(document.getDocBoxSn());
        if (document.trashed() ? !standing.writes() : !standing.reads()) {
            throw DocumentAccess.missing();
        }
        DocumentBox box = boxes.findById(document.getDocBoxSn()).orElseThrow(DocumentAccess::missing);
        return new DocumentDto(kpngDocSn, document.getVersion(), box.getDocBoxSn(), box.getDocBoxNm(), document.getDocFldrSn(), document.getDocTtl(),
                document.getDocCn(), document.getVerSeq(), document.getDelDt(), purgeDt(document.getDelDt()), standing.writes() && box.inUse(),
                versions.findLines(kpngDocSn).stream().map(line -> new DocumentVersionDto(line.verSeq(), line.orgnlFileNm(), line.fileSz(),
                        document.trashed() ? null : line.atchFileSn(), line.chgCn(), line.uploaderNm(), line.uploadedDt())).toList());
    }

    /** 제목과 설명을 바꾸고 같은 문서함의 다른 폴더로 옮긴다. 버전을 만들지 않는다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void updateDocument(Long kpngDocSn, DocumentUpdateRequest input) {
        DocumentBox box = access.lockWritable(boxOf(kpngDocSn));
        StoredDocument document = live(kpngDocSn, input.version());
        document.describe(folderIn(box, input.docFldrSn()), input.docTtl().strip(), DocumentAccess.blankToNull(input.docCn()));
    }

    /** 휴지통으로 옮긴다. 휴지통의 문서도 저장 한도에 센다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void discardDocument(Long kpngDocSn, Integer version) {
        access.lockWritable(boxOf(kpngDocSn));
        live(kpngDocSn, version).discard(ServiceTime.now());
    }

    /** 휴지통에서 되돌린다. 있던 폴더가 지워졌으면 맨 위 폴더로 온다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void restoreDocument(Long kpngDocSn, Integer version) {
        access.lockWritable(boxOf(kpngDocSn));
        StoredDocument document = documents.findById(kpngDocSn).orElseThrow(DocumentAccess::missing);
        EntityVersions.assertCurrent(version, document.getVersion());
        if (!document.trashed()) {
            throw DocumentAccess.conflict("이미 되돌린 문서입니다.");
        }
        document.restore();
    }

    private Long boxOf(Long kpngDocSn) {
        return documents.findDocBoxSn(Objects.requireNonNull(kpngDocSn)).orElseThrow(DocumentAccess::missing);
    }

    private StoredDocument live(Long kpngDocSn, Integer version) {
        return liveIn(documents, kpngDocSn, version);
    }

    /** 문서함을 잠근 뒤에 부른다. 휴지통에 있는 문서는 되돌리거나 지울 수만 있다. */
    static StoredDocument liveIn(StoredDocumentRepository documents, Long kpngDocSn, Integer version) {
        StoredDocument document = documents.findById(kpngDocSn).orElseThrow(DocumentAccess::missing);
        EntityVersions.assertCurrent(version, document.getVersion());
        if (document.trashed()) {
            throw DocumentAccess.conflict("휴지통에 있는 문서입니다. 되돌린 뒤 바꿔 주세요.");
        }
        return document;
    }

    private DocumentFolder folderIn(DocumentBox box, Long docFldrSn) {
        return folders.findByDocFldrSnAndDocBoxSn(docFldrSn, box.getDocBoxSn())
                .orElseThrow(() -> DocumentAccess.invalid("docFldrSn", "이 문서함에 없는 폴더입니다. 폴더를 다시 골라 주세요."));
    }

    private static LocalDateTime purgeDt(LocalDateTime delDt) {
        return delDt == null ? null : delDt.plusDays(StoredDocument.TRASH_DAYS);
    }

    private static DocumentBoxDto describe(DocumentBoxRepository.Row row) {
        return new DocumentBoxDto(row.docBoxSn(), row.docBoxNm(), row.docBoxExpln(), row.useYn(), row.limSz(), row.usedSz(), row.documents(),
                row.writes() > 0 && "Y".equals(row.useYn()));
    }

    private static String likePattern(String keyword) {
        String text = keyword == null ? "" : keyword.strip().toLowerCase(Locale.ROOT);
        return text.isEmpty() ? null : "%" + text.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }
}
