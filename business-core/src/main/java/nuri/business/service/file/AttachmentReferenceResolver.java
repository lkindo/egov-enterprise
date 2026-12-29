package nuri.business.service.file;

/**
 * 첨부({@code atchFileSn})를 참조하는 업무 행을 조회해 <b>열람 근거</b>로 환원하는 포트.
 *
 * <p>판정(정책)과 조회(SQL)를 분리한 이유는 하나다 — 정책의 결정 표를 DB 없이 검증할 수 있어야
 * 하기 때문이다. DB 를 띄워야만 검증되는 인가 로직은 사실상 검증되지 않는다.
 *
 * @see FileAccessPolicy
 * @see JdbcAttachmentReferenceResolver
 */
public interface AttachmentReferenceResolver {

    /**
     * @param atchFileSn 첨부파일 일련번호
     * @param loginId    현재 사용자 loginId ({@code frst_rgtr_id} 축)
     * @param esntlId    현재 사용자 esntlId ({@code user_id}·{@code sndr_id}·{@code rcvr_id} 축)
     */
    Grants resolve(Long atchFileSn, String loginId, String esntlId);

    /**
     * 어느 업무 참조원이든 이 첨부를 가리키는가(파생 로그 제외). 첨부 묶음을 통째로 지울지 판정할 때 쓴다 — 조회에 실패한 참조원이
     * 하나라도 있으면 참조가 있는 것으로 본다(fail-closed, 지우지 않는다). 같은 트랜잭션에서 조회하므로 PostgreSQL 에서는 그 실패가
     * 트랜잭션을 중단시켜 호출한 작업 전체가 되돌아간다(아무것도 지우지 않는다). 기본 구현은 늘 참조가 있다고 답한다.
     */
    default boolean referenced(Long atchFileSn) {
        return true;
    }

    /** 사용량 한 페이지에서 어느 업무도 가리키지 않는 묶음만 반환한다. */
    default java.util.Set<Long> unreferenced(java.util.Set<Long> ids) {
        return ids.stream().filter(id -> !referenced(id)).collect(java.util.stream.Collectors.toSet());
    }

    /**
     * 이 묶음을 바꿀 수 없는 업무 참조원(상신한 결재 문서·결재 차수 이력·지시가 달린 메모보고·업무 요청·회의록·문서함 등)이 가리키는가. 그런 묶음은 원 업로더라도 일반 파일 경로(게시글
     * 첨부 추가 등)로 파일을 더하지 못한다 — 묶음을 바꾸는 일은 각 업무의 규칙을 따른다. 조회에 실패하면 묶인 것으로 본다
     * (fail-closed). 기본 구현은 늘 묶였다고 답한다.
     */
    default boolean frozen(Long atchFileSn) {
        return true;
    }

    /**
     * 한 업무만 쓰는 묶음(받는 사람이 있는 업무 보고, 업무 요청, 회의록, 문서함의 버전)인가. 그런 묶음은 원 업로더라도 다른 업무에 붙이지 못한다. 조회에 실패하면 그런
     * 묶음으로 본다(fail-closed). 기본 구현도 그렇게 답한다.
     */
    default boolean exclusive(Long atchFileSn) {
        return true;
    }

    /**
     * 참조원 조회 결과를 열람 근거와 실패 상태로 압축한 값.
     *
     * @param sharedGrant        공유 콘텐츠(비밀글 아님 등)로서 인증 사용자에게 열람 근거가 있는가
     * @param ownerGrant         현재 사용자가 민감도와 무관하게 참조 행의 소유자·당사자인가
     * @param personalReference  개인 귀속(PERSONAL) 참조원이 하나라도 있는가 — <b>관리자 우회를 차단</b>한다
     * @param personalOwnerGrant 현재 사용자가 개인 귀속 참조 행의 소유자·당사자인가
     * @param resolutionFailed   참조원 하나라도 조회에 실패했는가 — 다른 근거보다 우선해 <b>전부 거부</b>한다
     * @param personalReaderGrant 현재 사용자가 개인 귀속 참조 행을 <b>열람만</b> 할 수 있는 당사자인가(메모보고 수신자 등).
     *                            열람 근거일 뿐 삭제 근거가 아니다
     * @param readDenied 비개인 참조원의 본문 열람 조건을 만족하지 못했는가 — 일반 공유·FILE_READ_ALL로 우회할 수 없다.
     *                   PERSONAL 당사자 판정과 삭제·재연결 권한에는 영향을 주지 않는다
     * @param adminDeleteDenied 소유자 본인만 하나씩 빼는 참조원(결재 임시저장)이 이 첨부를 가리키고 현재 사용자가 그 소유자가
     *                   아닌가 — 관리자 삭제({@code FILE_DELETE_ALL})도 막는다
     * @param referenced 어느 업무 참조원(파생 로그 제외)이든 이 첨부를 가리키는가 — {@link #referenced(Long)} 와 같은 판정을 같은
     *                   조회에서 얻는다(업로더 판정이 참조원을 두 번 훑지 않게). 조회에 실패한 참조원이 있으면
     *                   참조가 있는 것으로 본다(fail-closed). 이 값을 받지 않는 생성자는 인터페이스 기본 {@code referenced} 처럼
     *                   참조가 있다고 둔다
     * @param bodyReadDenied 같은 참조원에서 본문 조회 권한과 열람 근거가 함께 성립하지 않는가. 개인 참조가 있으면
     *                   개인 당사자 근거만 고려하며 삭제·회수에는 적용하지 않는다
     */
    record Grants(
            boolean sharedGrant,
            boolean ownerGrant,
            boolean personalReference,
            boolean personalOwnerGrant,
            boolean resolutionFailed,
            boolean personalReaderGrant,
            boolean readDenied,
            boolean adminDeleteDenied,
            boolean referenced,
            boolean bodyReadDenied) {

        /** 참조 여부를 따로 받지 않는 판정 — 참조가 있다고 둔다(미첨부 창으로 보지 않는다). */
        public Grants(boolean sharedGrant, boolean ownerGrant, boolean personalReference,
                boolean personalOwnerGrant, boolean resolutionFailed, boolean personalReaderGrant, boolean readDenied,
                boolean adminDeleteDenied) {
            this(sharedGrant, ownerGrant, personalReference, personalOwnerGrant, resolutionFailed,
                    personalReaderGrant, readDenied, adminDeleteDenied, true, false);
        }

        /** 관리자 삭제 거부 근거가 없는 판정(결재 임시저장 밖의 참조원만 걸린 첨부). */
        public Grants(boolean sharedGrant, boolean ownerGrant, boolean personalReference,
                boolean personalOwnerGrant, boolean resolutionFailed, boolean personalReaderGrant, boolean readDenied) {
            this(sharedGrant, ownerGrant, personalReference, personalOwnerGrant, resolutionFailed,
                    personalReaderGrant, readDenied, false);
        }

        public Grants(boolean sharedGrant, boolean ownerGrant, boolean personalReference,
                boolean personalOwnerGrant, boolean resolutionFailed, boolean personalReaderGrant) {
            this(sharedGrant, ownerGrant, personalReference, personalOwnerGrant, resolutionFailed,
                    personalReaderGrant, false);
        }

        /** 열람 전용 당사자 근거가 없는 판정. 기존 다섯 근거만 쓰는 판정 표가 그대로 읽힌다. */
        public Grants(boolean sharedGrant, boolean ownerGrant, boolean personalReference,
                boolean personalOwnerGrant, boolean resolutionFailed) {
            this(sharedGrant, ownerGrant, personalReference, personalOwnerGrant, resolutionFailed, false);
        }

        public static Grants none() {
            return new Grants(false, false, false, false, false, false);
        }
    }
}
