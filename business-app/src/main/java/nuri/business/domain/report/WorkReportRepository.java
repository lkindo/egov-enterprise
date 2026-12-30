package nuri.business.domain.report;

import java.util.Collection;
import java.util.List;
import nuri.foundation.core.report.ReportBoxKey;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/** 업무 보고. 보고함의 질의는 등록자의 로그인 ID({@code frstRgtrId})와 받는 사람의 내부 번호로만 거른다. */
public interface WorkReportRepository extends JpaRepository<WorkReport, Long>, WorkReportRepositoryCustom {

    String KEY = "select new nuri.foundation.core.report.ReportBoxKey(nuri.foundation.core.report.ReportBoxKind.WORK, w.rptpSn, w.crtDt) ";
    String RECEIVED = "from WorkReport w, WorkReportReceiver r where r.rptpSn = w.rptpSn and r.rcvrId = :me"
            + " and (:unread = false or r.inqDt is null)"
            + " and (:answeredFilter = 'ALL' or (:answeredFilter = 'Y' and r.opnnCn is not null)"
            + " or (:answeredFilter = 'N' and r.opnnCn is null))";
    /** 받는 사람의 계정이 모두 지워진 보고도 보낸 보고다. */
    String SENT = "from WorkReport w where w.frstRgtrId = :me"
            + " and exists (select 1 from WorkReportReceiver r where r.rptpSn = w.rptpSn)"
            + " and (:answeredFilter = 'ALL'"
            + " or (:answeredFilter = 'Y' and exists (select 1 from WorkReportReceiver r2 where r2.rptpSn = w.rptpSn and r2.opnnCn is not null))"
            + " or (:answeredFilter = 'N' and not exists (select 1 from WorkReportReceiver r2 where r2.rptpSn = w.rptpSn and r2.opnnCn is not null)))";
    String TITLE = " and (:title is null or w.rptTtl ilike :title escape '!')";
    String NEWEST_FIRST = " order by case when w.crtDt is null then 1 else 0 end, w.crtDt desc, w.rptpSn desc";

    @Query(KEY + RECEIVED + TITLE + NEWEST_FIRST)
    List<ReportBoxKey> findReceivedKeys(@Param("me") String esntlId, @Param("unread") boolean unread,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern, Limit limit);

    @Query("select count(w) " + RECEIVED + TITLE)
    long countReceived(@Param("me") String esntlId, @Param("unread") boolean unread,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern);

    @Query(KEY + SENT + TITLE + NEWEST_FIRST)
    List<ReportBoxKey> findSentKeys(@Param("me") String loginId,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern, Limit limit);

    @Query("select count(w) " + SENT + TITLE)
    long countSent(@Param("me") String loginId,
            @Param("answeredFilter") String answeredFilter, @Param("title") String titlePattern);

    /** 보고마다 받는 사람과 의견, 읽은 사람의 수. 받는 사람이 없는 보고는 빠진다. 계정이 지워진 사람은 의견의 수에만 든다. */
    @Query("select new nuri.business.domain.report.WorkReportTally(r.rptpSn, count(r.rcvrId), count(r.opnnCn),"
            + " sum(case when r.rcvrId is not null and r.inqDt is not null then 1 else 0 end))"
            + " from WorkReportReceiver r where r.rptpSn in :rptpSns group by r.rptpSn")
    List<WorkReportTally> tally(@Param("rptpSns") Collection<Long> rptpSns);
}
