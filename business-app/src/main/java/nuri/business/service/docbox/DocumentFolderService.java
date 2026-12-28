package nuri.business.service.docbox;

import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderRenameRequest;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 문서함의 폴더 만들기·이름 바꾸기·지우기. 문서함 행을 잠그므로 같은 이름을 동시에 만들지 못한다. */
@Service
@Transactional(readOnly = true)
public class DocumentFolderService {

    /** 화면이 폴더 전체를 한 번에 읽는다. */
    static final int MAX_FOLDERS = 200;

    private final DocumentFolderRepository folders;
    private final StoredDocumentRepository documents;
    private final DocumentAccess access;

    public DocumentFolderService(DocumentBoxRepository boxes, DocumentBoxTargetRepository targets, DocumentFolderRepository folders,
                                 StoredDocumentRepository documents) {
        this.folders = folders;
        this.documents = documents;
        this.access = new DocumentAccess(boxes, targets);
    }

    @Transactional
    public Long createDocumentFolder(Long docBoxSn, DocumentFolderCreateRequest input) {
        DocumentBox box = access.lockWritable(docBoxSn);
        DocumentFolder parent = folders.findByDocFldrSnAndDocBoxSn(input.upDocFldrSn(), box.getDocBoxSn())
                .orElseThrow(() -> DocumentAccess.invalid("upDocFldrSn", "이 문서함에 없는 폴더입니다. 폴더를 다시 골라 주세요."));
        if (parent.deepest()) {
            throw DocumentAccess.invalid("upDocFldrSn", "폴더는 " + DocumentFolder.MAX_DEPTH + "단계까지 만들 수 있습니다.");
        }
        if (folders.countByDocBoxSn(box.getDocBoxSn()) > MAX_FOLDERS) {
            throw DocumentAccess.conflict("문서함 하나에 폴더는 " + MAX_FOLDERS + "개까지 만들 수 있습니다.");
        }
        String name = input.fldrNm().strip();
        assertNameFree(parent.getDocFldrSn(), name, null);
        return folders.save(parent.child(name)).getDocFldrSn();
    }

    @Transactional
    public void renameDocumentFolder(Long docBoxSn, Long docFldrSn, DocumentFolderRenameRequest input) {
        DocumentFolder folder = lockFolder(docBoxSn, docFldrSn, input.version());
        String name = input.fldrNm().strip();
        assertNameFree(folder.getUpDocFldrSn(), name, docFldrSn);
        folder.rename(name);
    }

    /** 안에 문서와 폴더가 없을 때만 지운다. 여기서 휴지통으로 간 문서는 맨 위 폴더로 옮겨 두어 되돌릴 자리를 남긴다. */
    @Transactional
    public void deleteDocumentFolder(Long docBoxSn, Long docFldrSn, Integer version) {
        DocumentFolder folder = lockFolder(docBoxSn, docFldrSn, version);
        if (folders.existsByUpDocFldrSn(docFldrSn) || documents.existsByDocFldrSnAndDelDtIsNull(docFldrSn)) {
            throw DocumentAccess.conflict("폴더 안에 문서나 폴더가 있습니다. 먼저 옮기거나 지워 주세요.");
        }
        Long root = folders.findByDocBoxSnAndUpDocFldrSnIsNull(docBoxSn).orElseThrow(DocumentAccess::missing).getDocFldrSn();
        documents.moveTrashToRoot(docFldrSn, root, SecurityUtil.getCurrentLoginId().orElse("SYSTEM"), ServiceTime.now());
        folders.deleteById(folder.getDocFldrSn());
    }

    private DocumentFolder lockFolder(Long docBoxSn, Long docFldrSn, Integer version) {
        DocumentBox box = access.lockWritable(docBoxSn);
        DocumentFolder folder = folders.findByDocFldrSnAndDocBoxSn(docFldrSn, box.getDocBoxSn()).orElseThrow(DocumentAccess::missing);
        if (folder.root()) {
            throw DocumentAccess.conflict("맨 위 폴더는 바꾸거나 지울 수 없습니다.");
        }
        EntityVersions.assertCurrent(version, folder.getVersion());
        return folder;
    }

    private void assertNameFree(Long parentSn, String name, Long exceptSn) {
        if (folders.findByUpDocFldrSnAndFldrNm(parentSn, name).filter(found -> !found.getDocFldrSn().equals(exceptSn)).isPresent()) {
            throw DocumentAccess.invalid("fldrNm", "같은 이름의 폴더가 있습니다.");
        }
    }
}
