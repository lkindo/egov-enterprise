package nuri.business.service.file;

import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.file.FileMaster;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.stereotype.Component;

/**
 * 🔒 첨부파일 <b>도달성 기반 인가</b> 정책.
 *
 * <p>[막는 위협] 인증 여부만 보면 <b>로그인한 누구나 임의의 {@code atchFileSn} 로 남의 첨부를 목록 조회·다운로드</b>할 수
 * 있다(수평 IDOR). {@code atch_file_sn} 는 게시글 목록 응답 등으로 자연히 노출되므로 열거도 필요 없다.
 *
 * <p>[판정 표] 위에서부터 먼저 성립하는 것이 결론이다.
 * <ol>
 *   <li>사용 중({@code use_yn=Y})인 파일만 열람한다.</li>
 *   <li><b>업로더 본인</b>({@code tb_file_master.frst_rgtr_id} = loginId) → <b>어느 업무 행에도 붙지 않았을 때만</b> 허용.
 *       업로드 직후의 <b>미첨부 창(window)</b>을 여는 유일한 근거다. 이게 없으면 "파일 올리고 → 미리보기 → 글 저장" 흐름이 자기
 *       파일에 대해 403 이 된다. 업무 행에 붙은 뒤에는 그 참조의 판정을 따른다 — 업로더라는 이유로 사용 안 함 게시판의 잠금
 *       (ADR-0040 결정 1)을 지나면 안 된다.</li>
 *   <li><b>참조원 조회 실패</b> — 하나라도 판정할 수 없으면 다른 소유·공유 근거와 무관하게 불허.</li>
 *   <li>연결된 첨부는 같은 업무에서 본문 조회 권한과 첨부 열람 근거를 모두 갖춰야 한다.</li>
 *   <li><b>개인 소유 근거</b> — 개인 귀속(PERSONAL) 참조가 있으면 그 참조의 소유자·당사자만 허용.
 *       같은 파일을 가리키는 공유 참조의 소유자는 개인 첨부를 열 수 없다. 열람 전용 당사자(메모보고 수신자)도 열람은
 *       하지만 삭제 근거는 아니다({@link #assertDeletable}).</li>
 *   <li><b>비개인 참조원의 본문 제한</b> — 일정의 작성자·전체 열람 권한자·같은 부서 공유 독자가 아니거나 결재 임시저장의
 *       기안자 본인이 아니면 다른 공유 참조와 FILE_READ_ALL로 첨부만 열 수 없다. 개인 참조 당사자 판정·삭제 권한은 그대로다.</li>
 *   <li><b>비개인 소유·공유 근거</b> — 개인 참조가 없을 때 참조 행 소유자 또는 공유 콘텐츠 독자 허용.</li>
 *   <li><b>관리자</b>({@code FILE_READ_ALL}) → 조회 권한이 있는 업무에 연결된 첨부에 한해 허용. <b>단 개인 귀속(PERSONAL) 참조원이 하나라도 있으면 불허</b> —
 *       쪽지·상벌·업무보고 첨부를 관리자가 열람하는 것은 표준화가 아니라 프라이버시 회귀다(AGENTS.md Evidence guardrails H3).</li>
 *   <li>그 외 → <b>403</b>. 참조원을 모르는 첨부는 열지 않는다(fail-closed).</li>
 * </ol>
 *
 * <p>[의도적으로 보수적인 지점] 개인 귀속 도메인의 소유 축은 전 컬럼 실측이 끝난
 * {@code frst_rgtr_id}(loginId) 와 쪽지의 발신/수신(esntlId), 결재 참조원 전용 조회의 기안자({@code aplcnt_id}, esntlId)만
 * 채택했다. {@code user_id}·{@code rwrd_user_id} 등 축이 미확정인 컬럼은 <b>근거로 쓰지 않는다</b> — 축을 잘못 고르면 뚫리거나
 * 잠기는데, 잠김은 눈에 보이고 뚫림은 보이지 않는다. 잔여는 운영 문서에 이월한다.
 * 메모보고 수신자 {@code rptr_id} 는 등록 경로가 활성 사용자의 esntlId 로만 받고
 * ({@code MemoReportService.createMemoReport}), 메모 열람 판정도 같은 축으로 비교하므로 열람 전용 당사자로 채택했다.
 */
@Slf4j
@Component
public class FileAccessPolicy {

    private final AttachmentReferenceResolver referenceResolver;

    public FileAccessPolicy(AttachmentReferenceResolver referenceResolver) {
        this.referenceResolver = referenceResolver;
    }

    /**
     * 현재 인증 주체가 이 첨부를 열람할 수 있는지 검증한다.
     *
     * @param master 대상 첨부 마스터(존재 검증은 호출부에서 이미 수행)
     * @throws BusinessException ACCESS_DENIED(403) — 도달 근거가 없을 때
     */
    public void assertReadable(FileMaster master) {
        Long atchFileSn = master.getAtchFileSn();
        String loginId = SecurityUtil.getCurrentLoginId().orElse(null);
        String esntlId = SecurityUtil.getCurrentEsntlId().orElse(null);

        if (!"Y".equals(master.getUseYn()) || (loginId == null && esntlId == null)) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }

        // 참조원을 한 번만 훑는다 — 미첨부 창 판정(참조 여부)과 근거를 같은 조회에서 얻는다.
        AttachmentReferenceResolver.Grants grants = referenceResolver.resolve(atchFileSn, loginId, esntlId);

        // 1. 업로더 본인 — 미첨부 창.
        if (isUnattachedUpload(master, loginId, grants)) {
            return;
        }

        // 2. 참조원 하나라도 판정하지 못했다면 앞뒤에서 확인한 모든 근거보다 실패가 우선한다.
        if (grants.resolutionFailed()) {
            log.warn("[FileAccess] 첨부 열람 거부 — 참조원 조회 실패 atchFileSn={}", atchFileSn);
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }

        if (!grants.referenced() || grants.bodyReadDenied()) {
            log.warn("[FileAccess] 첨부 열람 거부 — 업무 열람 근거 없음 personalRef={}", grants.personalReference());
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }

        // 3·4. 개인 참조가 있으면 그 개인 참조의 당사자만 허용한다.
        // 공유 참조의 소유 근거(ownerGrant)가 섞여도 개인 파일을 공개하는 근거가 될 수 없다.
        // 열람 전용 당사자(메모보고 수신자)도 여기서 연다 — 삭제 판정(assertDeletable)은 이 근거를 보지 않는다.
        if (grants.personalReference()) {
            if (grants.personalOwnerGrant() || grants.personalReaderGrant()) {
                return;
            }
        } else if (grants.readDenied()) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        } else if (grants.ownerGrant() || (grants.sharedGrant() && !grants.personalReference())) {
            return;
        }

        // 5. 관리자 — 개인 귀속 참조원이 없을 때만.
        boolean admin = SecurityUtil.hasPermission("FILE_READ_ALL");
        if (admin && !grants.personalReference()) {
            return;
        }

        log.warn("[FileAccess] 첨부 열람 거부 — admin={} personalRef={}", admin, grants.personalReference());
        throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
    }

    /**
     * 어느 업무 참조원이든 이 첨부를 가리키는가(첨부 묶음을 통째로 지울지 판정할 때, ADR-0042). 조회에 실패하면 참조가 있는 것으로
     * 본다 — 지우지 않는다. PostgreSQL 에서는 그 실패가 호출자 트랜잭션을 중단시키므로 호출한 작업 전체가 되돌아간다.
     */
    public boolean referenced(Long atchFileSn) {
        return referenceResolver.referenced(atchFileSn);
    }

    java.util.Set<Long> unreferenced(java.util.Set<Long> ids) {
        return referenceResolver.unreferenced(ids);
    }

    /** 본인 사용량 화면에서는 관리자도 다른 사람이나 업무에 귀속된 파일을 회수할 수 없다. */
    public void assertReclaimable(FileMaster master) {
        assertAttachable(master);
        String loginId = SecurityUtil.getCurrentLoginId().orElse(null);
        var grants = referenceResolver.resolve(master.getAtchFileSn(), loginId, SecurityUtil.getCurrentEsntlId().orElse(null));
        if (!isUnattachedUpload(master, loginId, grants)) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
    }

    /**
     * 현재 인증 주체가 이 첨부를 <b>삭제</b>할 수 있는지 검증한다.
     *
     * <p>[열람과 다른 점] <b>공유 근거는 삭제 근거가 아니다.</b> 공개 게시글의 첨부를
     * 읽을 수 있어도 남의 첨부를 지울 권리는 생기지 않는다. 판정 표:
     * <ol>
     *   <li><b>업로더 본인</b>({@code frst_rgtr_id} = loginId) → 어느 업무 행에도 붙지 않았을 때만 허용. 잘못 올린 파일을 글 저장
     *       전에 되돌리는 경로다.</li>
     *   <li><b>참조원 조회 실패</b> — 하나라도 판정할 수 없으면 다른 근거와 무관하게 불허.</li>
     *   <li><b>개인 귀속 참조</b> — 당사자도 관리자도 이 경로로 지우지 못한다(ADR-0048). 같은 묶음을 여러 당사자가 보므로 쪽지
     *       수신자 한 명이 지우면 모두의 파일이 사라지고, 지시가 달린 메모는 작성자가 첨부를 빼도 지시가 남는다.</li>
     *   <li><b>비개인 소유 근거</b> — 참조 행의 소유자만 허용.</li>
     *   <li><b>관리자</b>({@code FILE_DELETE_ALL}) → 허용. 단 소유자 본인만 하나씩 빼는 참조원(결재 임시저장)이 가리키면 불허.</li>
     *   <li>그 외 → <b>403</b>. 참조원을 모르는 첨부는 지우지 않는다(fail-closed).</li>
     * </ol>
     *
     * @param master 대상 첨부 마스터(존재 검증은 호출부에서 이미 수행)
     * @throws BusinessException ACCESS_DENIED(403) — 삭제 근거가 없을 때
     */
    public void assertDeletable(FileMaster master) {
        Long atchFileSn = master.getAtchFileSn();
        String loginId = SecurityUtil.getCurrentLoginId().orElse(null);
        String esntlId = SecurityUtil.getCurrentEsntlId().orElse(null);

        if (loginId == null && esntlId == null) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }

        // 참조원을 한 번만 훑는다(열람 판정과 같다).
        AttachmentReferenceResolver.Grants grants = referenceResolver.resolve(atchFileSn, loginId, esntlId);

        // 1. 업로더 본인 — 미첨부 창.
        if (isUnattachedUpload(master, loginId, grants)) {
            return;
        }

        // 2. 참조원 하나라도 판정하지 못했다면 확인된 소유·관리자 근거보다 실패가 우선한다.
        if (grants.resolutionFailed()) {
            log.warn("[FileAccess] 첨부 삭제 거부 — 참조원 조회 실패 atchFileSn={}", atchFileSn);
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }

        // 3. 개인 귀속 첨부는 이 경로로 지우지 않는다. 묶음을 바꾸는 일은 각 업무의 수정 경로가 맡는다(ADR-0048).
        if (grants.personalReference()) {
            log.warn("[FileAccess] 첨부 삭제 거부 — 개인 귀속 참조");
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }

        // 4. 공유 근거는 삭제 근거가 아니다 — 참조 행의 소유자만 허용한다.
        if (grants.ownerGrant()) {
            return;
        }

        // 5. 관리자 — 소유자 본인만 하나씩 빼는 참조원(결재 임시저장)의 첨부는 관리자도 지우지 못한다.
        boolean admin = SecurityUtil.hasPermission("FILE_DELETE_ALL");
        if (admin && !grants.adminDeleteDenied()) {
            return;
        }

        log.warn("[FileAccess] 첨부 삭제 거부 — admin={} ownerGrant={}", admin, grants.ownerGrant());
        throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
    }

    /**
     * 내가 올렸고 아직 어느 업무 행도 가리키지 않는 첨부인가. 참조 조회에 실패하면 참조가 있는 것으로 본다(fail-closed —
     * {@link AttachmentReferenceResolver.Grants#referenced()} 가 그 실패를 참조로 센다).
     */
    private static boolean isUnattachedUpload(FileMaster master, String loginId, AttachmentReferenceResolver.Grants grants) {
        // 판정 실패를 정책에서도 한 번 더 본다 — 참조 여부를 실패와 따로 싣는 판정기가 와도 미첨부 창이 열리지 않는다.
        return loginId != null && loginId.equals(master.getFrstRgtrId())
                && !grants.referenced() && !grants.resolutionFailed();
    }

    /**
     * 현재 인증 주체가 이 첨부 묶음에 파일을 더할 수 있는지 검증한다. 원 업로더여야 하고({@link #assertAttachable}), 묶음을 바꿀 수 없는
     * 업무 참조원(상신한 결재 문서·결재 차수 이력·지시가 달린 메모보고)이 가리키지 않아야 한다.
     *
     * @param master 대상 첨부 마스터(존재 검증은 호출부에서 이미 수행)
     * @throws BusinessException ACCESS_DENIED(403) — 원 업로더가 아니거나 바꿀 수 없는 묶음일 때
     */
    public void assertAppendable(FileMaster master) {
        assertAttachable(master);
        if (referenceResolver.frozen(master.getAtchFileSn())) {
            log.warn("[FileAccess] 첨부 추가 거부 — 업무에서 변경을 제한하는 묶음 atchFileSn={}", master.getAtchFileSn());
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
    }

    /** 어느 업무도 이 첨부를 쓰지 않는지 확인한다. 참조 조회에 실패하면 쓰는 것으로 본다. */
    public void assertUnreferenced(Long atchFileSn) {
        if (referenceResolver.referenced(atchFileSn)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "다른 업무에 붙어 있는 첨부는 보낼 수 없습니다. 파일을 새로 올려 주세요.");
        }
    }

    /** 한 업무만 쓰는 묶음이 아닌지 확인한다. 다른 업무에 붙이면 보고를 받지 않았거나 요청·회의록을 볼 수 없는 사람에게 파일이 열린다. */
    public void assertShareable(Long atchFileSn) {
        if (referenceResolver.exclusive(atchFileSn)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "업무 보고나 업무 요청으로 이미 보냈거나 회의록에 붙인 첨부는 다른 업무에 붙일 수 없습니다. 파일을 새로 올려 주세요.");
        }
    }

    /**
     * 현재 인증 주체가 이 첨부를 다른 업무 자원에 연결할 수 있는지 검증한다.
     *
     * <p>열람 가능성과 재게시 가능성은 다르다. 공유 게시물의 첨부나 기존 참조의 당사자는 파일을 읽을 수
     * 있지만, 그 사실만으로 동일 파일을 새 공유 자원에 연결하도록 허용하면 개인 귀속 첨부의 접근 범위를
     * 넓힐 수 있다. 따라서 새 참조 생성은 원 업로더에게만 허용하며 소유·공유 참조와 관리자 역할은 연결
     * 근거로 사용하지 않는다.
     *
     * @param master 대상 첨부 마스터(존재 검증은 호출부에서 이미 수행)
     * @throws BusinessException ACCESS_DENIED(403) — 연결 권한이 없을 때
     */
    public void assertAttachable(FileMaster master) {
        Long atchFileSn = master.getAtchFileSn();
        String loginId = SecurityUtil.getCurrentLoginId().orElse(null);

        if ("Y".equals(master.getUseYn()) && loginId != null && loginId.equals(master.getFrstRgtrId())) {
            return;
        }

        log.warn("[FileAccess] 첨부 연결 거부 — atchFileSn={}", atchFileSn);
        throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
    }
}
