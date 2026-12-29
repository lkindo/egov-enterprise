package nuri.business.domain.meeting;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MeetingTodoRepository extends JpaRepository<MeetingTodo, Long> {

    /** 회의 행을 잠근 뒤에 읽는다. 할 일을 바꾸는 저장은 모두 회의 행을 먼저 잠근다. */
    List<MeetingTodo> findByMtgSnOrderBySortSeqAsc(Long mtgSn);

    Optional<MeetingTodo> findByMtgTodoSnAndMtgSn(Long mtgTodoSn, Long mtgSn);

    /** 할 일을 맡은 사람의 번호만 읽는다. 잠그기 전에 쓴다. */
    @Query("SELECT DISTINCT t.picId FROM MeetingTodo t WHERE t.mtgSn = :mtgSn AND t.picId IS NOT NULL")
    List<String> findAssignees(@Param("mtgSn") Long mtgSn);

    record Line(Long mtgTodoSn, String todoNm, String picId, String picNm, String ddlnYmd, LocalDateTime cmptnDt, Long deptTaskSn) {
    }

    @Query("SELECT new nuri.business.domain.meeting.MeetingTodoRepository$Line(t.mtgTodoSn, t.todoNm, t.picId, u.userNm, t.ddlnYmd, t.cmptnDt, t.deptTaskSn) "
            + "FROM MeetingTodo t LEFT JOIN User u ON u.esntlId = t.picId WHERE t.mtgSn = :mtgSn ORDER BY t.sortSeq ASC")
    List<Line> findLines(@Param("mtgSn") Long mtgSn);

    String LINKED = "EXISTS (SELECT 1 FROM DeptJob j WHERE j.deptTaskSn = t.deptTaskSn)";

    /** 내가 맡은 할 일 한 줄. 확정한 회의록의 것만 보인다. */
    record MyLine(Long mtgTodoSn, String todoNm, String ddlnYmd, LocalDateTime cmptnDt, Long deptTaskSn, Long mtgSn, String mtgNm, String mtgYmd,
                  int cfmtnCycl) {
    }

    /** 할 일의 상태. 부서 업무로 만든 할 일은 그 업무가 있는 동안 회의록에서 끝내지 않으므로 따로 나눈다. */
    String STATE = "(:state = 'ALL' OR (:state = 'JOB' AND " + LINKED + ") OR (:state = 'DONE' AND t.cmptnDt IS NOT NULL AND NOT " + LINKED
            + ") OR (:state = 'OPEN' AND t.cmptnDt IS NULL AND NOT " + LINKED + "))";

    String MINE = " FROM MeetingTodo t JOIN Meeting m ON m.mtgSn = t.mtgSn WHERE t.picId = :me AND m.mtgSttsCd = 'CFMTN' AND " + MeetingRepository.PARTY
            + " AND " + STATE;

    @Query(value = "SELECT new nuri.business.domain.meeting.MeetingTodoRepository$MyLine(t.mtgTodoSn, t.todoNm, t.ddlnYmd, t.cmptnDt, t.deptTaskSn, m.mtgSn, "
            + "m.mtgNm, m.mtgYmd, m.cfmtnCycl)" + MINE + " ORDER BY CASE WHEN t.ddlnYmd IS NULL THEN 1 ELSE 0 END ASC, t.ddlnYmd ASC, t.mtgTodoSn ASC",
            countQuery = "SELECT count(t)" + MINE)
    Page<MyLine> findMine(@Param("me") String me, @Param("state") String state, Pageable pageable);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM MeetingTodo t WHERE t.mtgSn = :mtgSn")
    int removeAll(@Param("mtgSn") Long mtgSn);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE MeetingTodo t SET t.picId = null, t.lastMdfrId = :actorLoginId, t.mdfcnDt = :now WHERE t.picId IN :esntlIds")
    int releaseAssignees(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);
}
