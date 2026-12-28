package nuri.business.service.docbox;

import java.util.List;
import java.util.Objects;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTarget;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.util.StringUtils;

/**
 * 문서함을 보고 쓸 수 있는 사람과 저장 한도를 한곳에서 정한다(ADR-0088).
 *
 * <p>쓰기는 첨부 → 문서함 순으로 잠근다. 문서함 행을 잠그면 그 문서함의 폴더와 문서를 바꾸는 저장이 한 줄로 서므로 폴더와 문서는 따로 잠그지 않고,
 * 잠근 뒤에 처음 읽는다. 볼 수 없는 문서함과 문서는 없는 것과 같은 답을 한다.</p>
 */
final class DocumentAccess {

    private static final long MEGABYTE = 1024L * 1024;

    private final DocumentBoxRepository boxes;
    private final DocumentBoxTargetRepository targets;

    DocumentAccess(DocumentBoxRepository boxes, DocumentBoxTargetRepository targets) {
        this.boxes = Objects.requireNonNull(boxes, "boxes");
        this.targets = Objects.requireNonNull(targets, "targets");
    }

    record Standing(boolean reads, boolean writes) {
    }

    static String currentUser() {
        return SecurityUtil.getCurrentEsntlId().filter(StringUtils::hasText)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }

    Standing standing(Long docBoxSn) {
        List<String> access = targets.findAccess(Objects.requireNonNull(docBoxSn), currentUser());
        return new Standing(!access.isEmpty(), access.contains(DocumentBoxTarget.WRITE));
    }

    public void assertReadable(Long docBoxSn) {
        if (!standing(docBoxSn).reads()) {
            throw missing();
        }
    }

    /** 문서함을 잠그고 지금도 쓸 수 있는지 본다. 기다리는 사이 대상에서 빠졌거나 사용 안 함이 됐을 수 있다. */
    public DocumentBox lockWritable(Long docBoxSn) {
        DocumentBox box = boxes.findByIdForUpdate(Objects.requireNonNull(docBoxSn)).orElseThrow(DocumentAccess::missing);
        assertWritable(box);
        return box;
    }

    public void assertWritable(DocumentBox box) {
        Standing standing = standing(box.getDocBoxSn());
        if (!standing.reads()) {
            throw missing();
        }
        if (!standing.writes()) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
        if (!box.inUse()) {
            throw conflict("사용하지 않는 문서함입니다. 읽고 내려받을 수만 있습니다.");
        }
    }

    /** 휴지통을 포함한 모든 버전의 합에 더할 크기를 넣어 본다. 문서함을 잠근 뒤에 부르면 함께 올린 파일까지 센다. */
    void assertRoom(DocumentBox box, long adding) {
        long used = boxes.usedBytes(box.getDocBoxSn());
        if (used > box.getLimSz() - adding) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "문서함의 저장 한도(" + megabytes(box.getLimSz()) + "MB)를 넘습니다. 지금 "
                    + megabytes(used) + "MB를 쓰고 있습니다. 휴지통의 문서를 영구 삭제하거나 문서함 관리자에게 한도를 늘려 달라고 해 주세요.");
        }
    }

    static BusinessException missing() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "문서를 찾을 수 없습니다.");
    }

    static BusinessException conflict(String message) {
        return new BusinessException(CommonErrorCode.RESOURCE_IN_USE, message);
    }

    static BusinessException invalid(String field, String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message).forField(field);
    }

    static String blankToNull(String value) {
        return StringUtils.hasText(value) ? value.strip() : null;
    }

    private static String megabytes(long bytes) {
        long tenths = Math.ceilDiv(bytes * 10, MEGABYTE);
        return tenths % 10 == 0 ? Long.toString(tenths / 10) : tenths / 10 + "." + tenths % 10;
    }
}
