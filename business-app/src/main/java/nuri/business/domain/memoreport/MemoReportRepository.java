package nuri.business.domain.memoreport;

import nuri.foundation.core.report.ReportBoxKey;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.Lock;
import jakarta.persistence.LockModeType;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface MemoReportRepository extends JpaRepository<MemoReport, Long> {
    /** 최초 열람과 본문·지시 변경·삭제를 같은 보고 행에서 직렬화한다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select m from MemoReport m where m.memoRptSn = :memoRptSn")
    Optional<MemoReport> findByIdForUpdate(@Param("memoRptSn") Long memoRptSn);

    /**
     * 작성자·관리자 상세 열람 — 공유 잠금이라 열람끼리는 서로 기다리지 않고, 진행 중인 수정·지시·삭제가 커밋된 뒤의 한 버전을 읽는다.
     * 같은 트랜잭션에서 이 행을 고치는 경로에는 쓰지 않는다 — 공유 잠금을 쓰기 잠금으로 올리면 교착이 생긴다.
     */
    @Lock(LockModeType.PESSIMISTIC_READ)
    @Query("select m from MemoReport m where m.memoRptSn = :memoRptSn")
    Optional<MemoReport> findByIdForShare(@Param("memoRptSn") Long memoRptSn);

    /**
     * 수신자의 최초 열람 시각만 기록한다. 관리 엔티티를 더럽히지 않아 열람만으로 @Version 이나 최종수정자 감사 필드가
     * 바뀌어 작성자의 진행 중 수정을 거짓 409 로 막지 않게 한다.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update MemoReport m set m.rptrInqDt = :readAt where m.memoRptSn = :memoRptSn and m.rptrInqDt is null")
    int recordFirstReadIfUnread(@Param("memoRptSn") Long memoRptSn, @Param("readAt") LocalDateTime readAt);

    /** 보고의 당사자 — 상세 조회가 잠그기 전에 거절할 요청을 거르고 수신자 열람일 때만 쓰기 잠금을 고르도록 먼저 읽는다. */
    @Query("select new nuri.business.domain.memoreport.MemoReportParties(m.userId, m.rptrId) from MemoReport m where m.memoRptSn = :memoRptSn")
    Optional<MemoReportParties> findParties(@Param("memoRptSn") Long memoRptSn);

    String LIST_FILTER = "(:title is null or m.rptTtl ilike :title escape '!')"
            + " and (:unreadOnly = false or m.rptrInqDt is null)"
            + " and (:instructedFilter = 'ALL'"
            + " or (:instructedFilter = 'Y' and coalesce(length(trim(m.drctnMttr)), 0) > 0)"
            + " or (:instructedFilter = 'N' and coalesce(length(trim(m.drctnMttr)), 0) = 0))";

    @Query("select m from MemoReport m where " + LIST_FILTER)
    Page<MemoReport> searchAll(@Param("title") String titlePattern, @Param("unreadOnly") boolean unreadOnly,
            @Param("instructedFilter") String instructedFilter, Pageable pageable);

    @Query("select m from MemoReport m where m.userId = :userId and " + LIST_FILTER)
    Page<MemoReport> searchByWriter(@Param("userId") String userId, @Param("title") String titlePattern,
            @Param("unreadOnly") boolean unreadOnly, @Param("instructedFilter") String instructedFilter, Pageable pageable);

    @Query("select m from MemoReport m where m.rptrId = :rptrId and " + LIST_FILTER)
    Page<MemoReport> searchByRecipient(@Param("rptrId") String rptrId, @Param("title") String titlePattern,
            @Param("unreadOnly") boolean unreadOnly, @Param("instructedFilter") String instructedFilter, Pageable pageable);

    /* ---- 보고함(ADR-0073) — 내가 받거나 보낸 것만, 등록 시각 순으로 번호를 내준다 */

    String BOX_KEY = "select new nuri.foundation.core.report.ReportBoxKey(nuri.foundation.core.report.ReportBoxKind.MEMO, m.memoRptSn, m.crtDt) ";
    String BOX_RECEIVED = "from MemoReport m where m.rptrId = :me and (:unread = false or m.rptrInqDt is null)";
    String BOX_SENT = "from MemoReport m where m.userId = :me";
    String BOX_ANSWERED = " and (:answeredFilter = 'ALL'"
            + " or (:answeredFilter = 'Y' and coalesce(length(trim(m.drctnMttr)), 0) > 0)"
            + " or (:answeredFilter = 'N' and coalesce(length(trim(m.drctnMttr)), 0) = 0))";
    String BOX_TITLE = " and (:title is null or m.rptTtl ilike :title escape '!')";
    String BOX_ORDER = " order by case when m.crtDt is null then 1 else 0 end, m.crtDt desc, m.memoRptSn desc";

    @Query(BOX_KEY + BOX_RECEIVED + BOX_ANSWERED + BOX_TITLE + BOX_ORDER)
    List<ReportBoxKey> findReceivedKeys(@Param("me") String esntlId, @Param("unread") boolean unread,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern, Limit limit);

    @Query("select count(m) " + BOX_RECEIVED + BOX_ANSWERED + BOX_TITLE)
    long countReceived(@Param("me") String esntlId, @Param("unread") boolean unread,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern);

    @Query(BOX_KEY + BOX_SENT + BOX_ANSWERED + BOX_TITLE + BOX_ORDER)
    List<ReportBoxKey> findSentKeys(@Param("me") String esntlId,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern, Limit limit);

    @Query("select count(m) " + BOX_SENT + BOX_ANSWERED + BOX_TITLE)
    long countSent(@Param("me") String esntlId,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern);
}
