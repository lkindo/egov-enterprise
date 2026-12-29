package nuri.business.service.docbox;

import java.io.IOException;
import java.util.Objects;
import java.util.function.Function;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.DocumentVersion;
import nuri.business.domain.docbox.DocumentVersion.StoredFile;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.domain.docbox.StoredDocument;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentVersionRequest;
import nuri.business.service.file.FileService;
import nuri.foundation.core.util.TransactionUtils;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

/**
 * 문서와 새 버전 올리기(ADR-0088).
 *
 * <p>짧은 조회로 올릴 수 있는지 먼저 보고, 트랜잭션 밖에서 파일을 저장한 뒤, 첨부·문서·버전을 한 트랜잭션에서 확정한다. 파일을 저장하는 동안 DB 연결과
 * 문서함의 잠금을 쥐지 않는다. 자격·버전·폴더·한도는 문서함을 잠근 뒤 같은 순서로 다시 본다.</p>
 *
 * <p>먼저 보는 조회는 한 시점의 자료로 읽는다. 버전을 본 뒤 다른 사람의 새 버전이 저장되면, 늘어난 사용량만 보고 충돌을 한도 초과로 답한다.</p>
 */
@Service
@Transactional(readOnly = true)
public class DocumentUploadService {

    private final DocumentBoxRepository boxes;
    private final DocumentFolderRepository folders;
    private final StoredDocumentRepository documents;
    private final DocumentVersionRepository versions;
    private final FileService fileService;
    private final DocumentAccess access;
    private final TransactionTemplate reading;
    private final TransactionTemplate writing;

    public DocumentUploadService(DocumentBoxRepository boxes, DocumentBoxTargetRepository targets, DocumentFolderRepository folders,
                                 StoredDocumentRepository documents, DocumentVersionRepository versions, FileService fileService,
                                 PlatformTransactionManager transactionManager) {
        this.boxes = boxes;
        this.folders = folders;
        this.documents = documents;
        this.versions = versions;
        this.fileService = fileService;
        this.access = new DocumentAccess(boxes, targets);
        this.reading = new TransactionTemplate(transactionManager);
        this.reading.setReadOnly(true);
        this.reading.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        this.writing = new TransactionTemplate(transactionManager);
    }

    @Transactional(propagation = Propagation.NEVER)
    public Long createDocument(DocumentCreateRequest input, MultipartFile file) throws IOException {
        String me = DocumentAccess.currentUser();
        Long docBoxSn = reading.execute(status -> {
            Long found = folders.findDocBoxSn(input.docFldrSn()).orElseThrow(DocumentAccess::missing);
            access.assertRoom(writable(found), file.getSize());
            return found;
        });
        return store(file, stored -> {
            DocumentBox box = access.lockWritable(docBoxSn);
            DocumentFolder folder = folders.findByDocFldrSnAndDocBoxSn(input.docFldrSn(), docBoxSn)
                    .orElseThrow(() -> DocumentAccess.invalid("docFldrSn", "그사이 지워진 폴더입니다. 폴더를 다시 골라 주세요."));
            access.assertRoom(box, stored.size());
            StoredDocument document = documents.saveAndFlush(StoredDocument.first(folder, input.docTtl().strip(), DocumentAccess.blankToNull(input.docCn())));
            versions.save(DocumentVersion.of(document, document.getVerSeq(), stored, null, me));
            return document.getKpngDocSn();
        });
    }

    /** @return 새 버전의 번호 */
    @Transactional(propagation = Propagation.NEVER)
    public int createDocumentVersion(Long kpngDocSn, DocumentVersionRequest input, MultipartFile file) throws IOException {
        String me = DocumentAccess.currentUser();
        Long docBoxSn = reading.execute(status -> {
            Long found = documents.findDocBoxSn(Objects.requireNonNull(kpngDocSn)).orElseThrow(DocumentAccess::missing);
            DocumentBox box = writable(found);
            extendable(kpngDocSn, input.version());
            access.assertRoom(box, file.getSize());
            return found;
        });
        return store(file, stored -> {
            DocumentBox box = access.lockWritable(docBoxSn);
            StoredDocument document = extendable(kpngDocSn, input.version());
            access.assertRoom(box, stored.size());
            versions.save(DocumentVersion.of(document, document.nextVersion(), stored, DocumentAccess.blankToNull(input.chgCn()), me));
            return document.getVerSeq();
        });
    }

    private DocumentBox writable(Long docBoxSn) {
        DocumentBox box = boxes.findById(docBoxSn).orElseThrow(DocumentAccess::missing);
        access.assertWritable(box);
        return box;
    }

    private StoredDocument extendable(Long kpngDocSn, Integer version) {
        StoredDocument document = DocumentService.liveIn(documents, kpngDocSn, version);
        if (document.getVerSeq() >= StoredDocument.MAX_VERSIONS) {
            throw DocumentAccess.conflict("한 문서에 버전은 " + StoredDocument.MAX_VERSIONS + "개까지 올릴 수 있습니다. 새 문서로 올려 주세요.");
        }
        return document;
    }

    private <T> T store(MultipartFile file, Function<StoredFile, T> commit) throws IOException {
        FileService.PreparedBoardUpload prepared = fileService.prepareOutsidePersonalQuota(file);
        boolean[] started = new boolean[1];
        try {
            return writing.execute(status -> {
                started[0] = true;
                TransactionUtils.runAfterRollback(() -> fileService.compensatePreparedBoardUpload(prepared, new IllegalStateException("문서 저장을 되돌렸습니다.")));
                Long atchFileSn = fileService.commitPreparedBoardUpload(prepared);
                return commit.apply(new StoredFile(atchFileSn, Objects.requireNonNull(file.getOriginalFilename()), file.getSize()));
            });
        } catch (RuntimeException failure) {
            if (!started[0]) {
                fileService.compensatePreparedBoardUpload(prepared, failure);
            }
            throw failure;
        }
    }
}
