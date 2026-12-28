package nuri.business.service.docbox;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTarget;
import nuri.business.domain.docbox.DocumentBoxTarget.Kind;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentFolder;
import nuri.business.domain.docbox.DocumentFolderRepository;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.docbox.dto.DocumentBoxAdminDetailDto;
import nuri.business.service.docbox.dto.DocumentBoxAdminDetailDto.DocumentBoxTargetDto;
import nuri.business.service.docbox.dto.DocumentBoxAdminDto;
import nuri.business.service.docbox.dto.DocumentBoxSaveRequest;
import nuri.business.service.docbox.dto.DocumentBoxSaveRequest.DocumentBoxTargetInput;
import nuri.business.service.user.NotificationReceivers;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 문서함의 관리(ADR-0088). 문서의 제목과 내용은 보이지 않고 쓰는 양과 건수만 보인다.
 *
 * <p>대상을 바꿔 자기에게 새로 열리는 변경은 하지 못한다. 관리 권한만으로 남의 부서 문서를 보게 되기 때문이다. 새 문서함에는 아직 문서가 없으므로 막지
 * 않는다. 사용자(번호 순) → 부서(번호 순) → 문서함 순으로 잠근다. 조회는 이름·버전과 대상을 같은 시점으로 읽고, 쓰기는 문서함을 기다린 뒤 방금 끝난 저장을
 * 보아야 하므로 READ COMMITTED 다.</p>
 */
@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class DocumentBoxAdminService {

    private final DocumentBoxRepository boxes;
    private final DocumentBoxTargetRepository targets;
    private final DocumentFolderRepository folders;
    private final StoredDocumentRepository documents;
    private final UserRepository users;
    private final DeptManageRepository departments;
    private final SensitiveAuditPort sensitiveAudit;
    private final NotificationReceivers people;

    public DocumentBoxAdminService(DocumentBoxRepository boxes, DocumentBoxTargetRepository targets, DocumentFolderRepository folders,
                                   StoredDocumentRepository documents, UserRepository users, DeptManageRepository departments,
                                   SensitiveAuditPort sensitiveAudit) {
        this.boxes = boxes;
        this.targets = targets;
        this.folders = folders;
        this.documents = documents;
        this.users = users;
        this.departments = departments;
        this.sensitiveAudit = sensitiveAudit;
        this.people = new NotificationReceivers(users);
    }

    /** 대상 하나. 전 직원이면 번호가 없다. */
    private record Key(Kind kind, String id) {

        static Key of(DocumentBoxTarget target) {
            return new Key(target.kind(), target.targetId());
        }

        @Override
        public String toString() {
            return kind == Kind.ALL ? kind.name() : kind + ":" + id;
        }
    }

    public Page<DocumentBoxAdminDto> getDocumentBoxes(Pageable pageable) {
        SecurityUtil.assertPermission("DOC_BOX_READ");
        return boxes.findForAdmin(pageable).map(row -> new DocumentBoxAdminDto(row.docBoxSn(), row.docBoxNm(), row.useYn(), row.limSz(), row.usedSz(),
                row.documents(), row.targets()));
    }

    public DocumentBoxAdminDetailDto getDocumentBox(Long docBoxSn) {
        SecurityUtil.assertPermission("DOC_BOX_READ");
        DocumentBox box = boxes.findById(Objects.requireNonNull(docBoxSn)).orElseThrow(DocumentBoxAdminService::missing);
        return new DocumentBoxAdminDetailDto(docBoxSn, box.getVersion(), box.getDocBoxNm(), box.getDocBoxExpln(), box.getLimSz(), boxes.usedBytes(docBoxSn),
                box.getUseYn(), targets.findLines(docBoxSn).stream().map(line -> {
                    boolean person = Kind.USER.name().equals(line.trgtSeCd());
                    return new DocumentBoxTargetDto(line.trgtSeCd(), person ? line.userInsdIdntfr() : line.ognzId(), person ? line.userNm() : line.ognzNm(),
                            person ? line.userOgnzNm() : null, DocumentBoxTarget.WRITE.equals(line.authrtSeCd()));
                }).toList());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Long createDocumentBox(DocumentBoxSaveRequest input) {
        SecurityUtil.assertPermission("DOC_BOX_CREATE");
        Map<Key, Boolean> wanted = targetsOf(input);
        assertSelectable(wanted.keySet(), lock(wanted.keySet(), DocumentAccess.currentUser()));
        String name = input.docBoxNm().strip();
        assertNameFree(name, null);
        DocumentBox box = boxes.saveAndFlush(DocumentBox.open(name, DocumentAccess.blankToNull(input.docBoxExpln()), input.limSz(), "Y".equals(input.useYn())));
        folders.save(DocumentFolder.rootOf(box.getDocBoxSn()));
        wanted.forEach((key, writes) -> open(box, key, writes));
        return box.getDocBoxSn();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void updateDocumentBox(Long docBoxSn, DocumentBoxSaveRequest input) {
        SecurityUtil.assertPermission("DOC_BOX_UPDATE");
        String me = DocumentAccess.currentUser();
        Map<Key, Boolean> wanted = targetsOf(input);
        LockedUsers locked = lock(wanted.keySet(), me);
        DocumentBox box = boxes.findByIdForUpdate(Objects.requireNonNull(docBoxSn)).orElseThrow(DocumentBoxAdminService::missing);
        EntityVersions.assertCurrent(input.version(), box.getVersion());
        Map<Key, DocumentBoxTarget> current = targets.findByDocBoxSnOrderByDocBoxTrgtSnAsc(docBoxSn).stream()
                .collect(Collectors.toMap(Key::of, target -> target, (first, second) -> first, LinkedHashMap::new));
        assertNotOpeningToMyself(me, locked.find(me).map(User::getOgnzId).orElse(null), current, wanted);
        assertSelectable(wanted.keySet().stream().filter(key -> !current.containsKey(key)).toList(), locked);
        String name = input.docBoxNm().strip();
        assertNameFree(name, docBoxSn);
        box.change(name, DocumentAccess.blankToNull(input.docBoxExpln()), input.limSz(), "Y".equals(input.useYn()));

        boolean changed = false;
        for (Map.Entry<Key, DocumentBoxTarget> entry : current.entrySet()) {
            DocumentBoxTarget target = entry.getValue();
            Boolean writes = wanted.get(entry.getKey());
            if (writes == null) {
                targets.delete(target);
                record("DOC_BOX_TARGET_REMOVE", box, entry.getKey(), target.writes());
            } else if (writes != target.writes()) {
                target.allow(writes);
                record("DOC_BOX_TARGET_CHANGE", box, entry.getKey(), writes);
            } else {
                continue;
            }
            changed = true;
        }
        for (Map.Entry<Key, Boolean> entry : wanted.entrySet()) {
            if (!current.containsKey(entry.getKey())) {
                open(box, entry.getKey(), entry.getValue());
                changed = true;
            }
        }
        if (changed) {
            boxes.touch(box);
        }
    }

    /** 문서와 휴지통이 모두 비었을 때만 지운다. 남아 있으면 사용 안 함으로 바꾸게 한다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void deleteDocumentBox(Long docBoxSn, Integer version) {
        SecurityUtil.assertPermission("DOC_BOX_DELETE");
        DocumentBox box = boxes.findByIdForUpdate(Objects.requireNonNull(docBoxSn)).orElseThrow(DocumentBoxAdminService::missing);
        EntityVersions.assertCurrent(version, box.getVersion());
        if (documents.existsByDocBoxSn(docBoxSn)) {
            throw DocumentAccess.conflict("문서나 휴지통에 남은 문서가 있어 지울 수 없습니다. 사용 여부를 사용 안 함으로 바꾸면 읽기만 할 수 있습니다.");
        }
        targets.removeAll(docBoxSn);
        for (int depth = DocumentFolder.MAX_DEPTH; depth >= 0; depth--) {
            folders.removeAt(docBoxSn, depth);
        }
        boxes.delete(box);
        sensitiveAudit.recordMutation("DOC_BOX_DELETE", docBoxSn.toString());
    }

    private void open(DocumentBox box, Key key, boolean writes) {
        targets.save(DocumentBoxTarget.of(box.getDocBoxSn(), key.kind(), key.id(), writes));
        record("DOC_BOX_TARGET_ADD", box, key, writes);
    }

    /** 누구에게 열리고 닫혔는지 대상마다 한 줄씩 감사 원장에 남긴다. */
    private void record(String operation, DocumentBox box, Key key, boolean writes) {
        sensitiveAudit.recordMutation(operation, box.getDocBoxSn() + "/" + key + "/" + (writes ? DocumentBoxTarget.WRITE : DocumentBoxTarget.READ));
    }

    private static Map<Key, Boolean> targetsOf(DocumentBoxSaveRequest input) {
        Map<Key, Boolean> wanted = new LinkedHashMap<>();
        for (DocumentBoxTargetInput target : input.targets()) {
            String id = DocumentAccess.blankToNull(target.targetId());
            boolean everyone = target.trgtSeCd() == Kind.ALL;
            if (everyone != (id == null)) {
                throw DocumentAccess.invalid("targets", "볼 대상을 다시 골라 주세요.");
            }
            if (everyone && target.writes()) {
                throw DocumentAccess.invalid("targets", "전 직원에게는 읽기만 열 수 있습니다.");
            }
            if (wanted.put(new Key(target.trgtSeCd(), id), target.writes()) != null) {
                throw DocumentAccess.invalid("targets", "같은 대상을 두 번 넣었습니다.");
            }
        }
        if (!wanted.containsValue(true)) {
            throw DocumentAccess.invalid("targets", "문서를 올릴 쓰기 대상을 하나 이상 골라 주세요.");
        }
        return wanted;
    }

    private LockedUsers lock(Collection<Key> keys, String me) {
        LockedUsers locked = people.lockInOrder(Stream.concat(Stream.of(me), idsOf(keys, Kind.USER).stream()).toList());
        if (!locked.isActive(me)) {
            throw new BusinessException(CommonErrorCode.UNAUTHORIZED);
        }
        for (String ognzId : idsOf(keys, Kind.DEPT)) {
            if (departments.findByIdForUpdate(ognzId).isEmpty()) {
                throw DocumentAccess.invalid("targets", "없어진 부서가 있습니다. 볼 대상을 다시 골라 주세요.");
            }
        }
        return locked;
    }

    private void assertSelectable(Collection<Key> added, LockedUsers locked) {
        people.assertSelectable(idsOf(added, Kind.USER), locked, "DOC_READ", "문서함의 대상으로", "문서함을");
    }

    private static List<String> idsOf(Collection<Key> keys, Kind kind) {
        return keys.stream().filter(key -> key.kind() == kind).map(Key::id).sorted().toList();
    }

    private static void assertNotOpeningToMyself(String me, String myDept, Map<Key, DocumentBoxTarget> current, Map<Key, Boolean> wanted) {
        List<Key> mine = new ArrayList<>(List.of(new Key(Kind.ALL, null), new Key(Kind.USER, me)));
        if (myDept != null) {
            mine.add(new Key(Kind.DEPT, myDept));
        }
        int before = mine.stream().filter(current::containsKey).mapToInt(key -> current.get(key).writes() ? 2 : 1).max().orElse(0);
        int after = mine.stream().filter(wanted::containsKey).mapToInt(key -> wanted.get(key) ? 2 : 1).max().orElse(0);
        if (after > before) {
            throw DocumentAccess.invalid("targets", "자기에게 새로 열리도록 대상을 바꿀 수 없습니다. 문서함을 관리하는 다른 사람에게 부탁해 주세요.");
        }
    }

    /** 동시에 등록한 것은 DB 의 고유 제약이 막는다. */
    private void assertNameFree(String name, Long exceptSn) {
        if (boxes.findByDocBoxNm(name).filter(found -> !found.getDocBoxSn().equals(exceptSn)).isPresent()) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "같은 이름의 문서함이 있습니다.");
        }
    }

    private static BusinessException missing() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "문서함을 찾을 수 없습니다.");
    }
}
