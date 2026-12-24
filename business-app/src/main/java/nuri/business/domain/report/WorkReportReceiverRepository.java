package nuri.business.domain.report;

import jakarta.persistence.LockModeType;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface WorkReportReceiverRepository extends JpaRepository<WorkReportReceiver, Long> {

    List<WorkReportReceiver> findByRptpSnOrderByRcvrSnAsc(Long rptpSn);

    Optional<WorkReportReceiver> findByRptpSnAndRcvrId(Long rptpSn, String rcvrId);

    boolean existsByRptpSnAndRcvrId(Long rptpSn, String rcvrId);

    boolean existsByRptpSn(Long rptpSn);

    /** 의견을 남긴 사람의 번호. 지워진 계정이면 null 이다. 보고를 잠그기 전에 읽으므로 잠근 뒤의 조회가 옛 상태를 돌려주지 않게 엔티티로 읽지 않는다. */
    @Query("select r.rcvrId from WorkReportReceiver r where r.rptpSn = :rptpSn and r.opnnCn is not null")
    List<String> findAnswererIds(@Param("rptpSn") Long rptpSn);

    List<WorkReportReceiver> findByRptpSnInAndRcvrId(Collection<Long> rptpSns, String rcvrId);

    /** 보낸 보고 목록에 이름을 보일 한 사람. 계정이 지워진 사람은 건너뛴다. */
    @Query("select r from WorkReportReceiver r where r.rcvrSn in (select min(x.rcvrSn) from WorkReportReceiver x"
            + " where x.rptpSn in :rptpSns and x.rcvrId is not null group by x.rptpSn)")
    List<WorkReportReceiver> findFirstReceivers(@Param("rptpSns") Collection<Long> rptpSns);

    /** 의견을 적을 자기 행. 읽은 때를 적는 갱신과 계정 삭제가 그 사이 이 행을 바꾸지 못하게 잠그고 읽는다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select r from WorkReportReceiver r where r.rptpSn = :rptpSn and r.rcvrId = :rcvrId")
    Optional<WorkReportReceiver> lockMine(@Param("rptpSn") Long rptpSn, @Param("rcvrId") String rcvrId);

    /** 처음 연 때만 적는다. 열람으로 감사 열의 수정자가 바뀌지 않게 엔티티를 거치지 않는다. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update WorkReportReceiver r set r.inqDt = :readAt where r.rcvrSn = :rcvrSn and r.inqDt is null")
    int recordFirstRead(@Param("rcvrSn") Long rcvrSn, @Param("readAt") LocalDateTime readAt);

    /** 작성자가 내용을 고쳤다. 받은 사람이 읽은 것은 고치기 전의 내용이다. 벌크 갱신은 감사 열을 채우지 않으므로 함께 쓴다. */
    @Modifying(flushAutomatically = true)
    @Query("update WorkReportReceiver r set r.inqDt = null, r.lastMdfrId = :actorLoginId, r.mdfcnDt = :now"
            + " where r.rptpSn = :rptpSn and r.inqDt is not null")
    int forgetReads(@Param("rptpSn") Long rptpSn, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);

    /**
     * 지우는 계정을 받는 사람에서 뗀다. 남긴 의견은 보고의 일부라 지우지 않는다. 외래키가 막으므로 사용자 행을 지우기 전에 부른다.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update WorkReportReceiver r set r.rcvrId = null, r.lastMdfrId = :actorLoginId, r.mdfcnDt = :now where r.rcvrId in :esntlIds")
    int releaseReceivers(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId,
            @Param("now") LocalDateTime now);
}
