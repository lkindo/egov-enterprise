package nuri.business.domain.deptjob;

import java.time.LocalDateTime;
import java.util.List;

import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.querydsl.QuerydslPredicateExecutor;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface DeptJobRepository extends JpaRepository<DeptJob, Long>, QuerydslPredicateExecutor<DeptJob> {

    /**
     * 해당 업무함에 속한 부서업무가 하나라도 있는지.
     *
     * <p>업무함 삭제가 산하 업무를 고아로 남기는 것을 막기 위한 선(先)검사다
     * ({@code DeptJobBoxService.deleteDeptJobBox}).</p>
     */
    boolean existsByDeptTaskBoxSn(Long deptTaskBoxSn);

    /**
     * 사용자 삭제 시 그 사용자가 담당자인 부서업무를 <b>담당자 공석</b>(pic_id=NULL)으로 되돌린다.
     *
     * <p>[V2_32 FK 결속] {@code fk_tb_dept_task_info_tb_user_info}(pic_id→esntl_id, NO ACTION)
     * 하에서 담당자 행을 지우려면 자식의 참조를 먼저 끊어야 한다. 업무 자체는 <b>부서 자산</b>이므로
     * 삭제하지 않고 담당자만 비운다 — 담당자 공석은 이미 정상 상태이며, 그 경우 인가는
     * 등록자(frstRgtrId) 기준으로 판정된다({@code DeptJobService.assertPicOrAdmin}).</p>
     *
     * <p>[2026-10-18 V2_133] 벌크 UPDATE 는 {@code @Version} 을 올리지 않으므로 직접 올린다 — 담당자가 바뀐 업무를
     * 그 전에 열어 둔 화면이 저장하면 409 로 다시 불러오게 한다(백엔드 헌법 제15조 1항의 벌크 연산 대안 검증).</p>
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("UPDATE DeptJob d SET d.picId = null, d.version = d.version + 1 WHERE d.picId IN :esntlIds")
    int releasePicByPicIdIn(@Param("esntlIds") List<String> esntlIds);

    /** 마감 알림 후보 한 건. 받는 사람을 잠그기 전에 엔티티를 올리지 않으려고 필요한 값만 읽는다. */
    record ReminderCandidate(Long deptTaskSn, String picId, String frstRgtrId) {
    }

    /**
     * 마감일이 {@code today}·{@code tomorrow} 인 미완료 업무 가운데 {@code startOfToday} 뒤로 알림을 보낸 적 없는 것을
     * 번호 순으로 이어 읽는다. 여기서 고른 뒤 상태가 바뀔 수 있으므로 보낼지는 {@link #markReminded} 가 다시 정한다.
     */
    @Query("""
            SELECT new nuri.business.domain.deptjob.DeptJobRepository$ReminderCandidate(d.deptTaskSn, d.picId, d.frstRgtrId)
            FROM DeptJob d
            WHERE d.deptTaskSttsCd <> 'DONE' AND d.ddlnYmd IN (:today, :tomorrow)
              AND (d.notiDt IS NULL OR d.notiDt < :startOfToday) AND d.deptTaskSn > :afterSn
            ORDER BY d.deptTaskSn
            """)
    List<ReminderCandidate> findReminderCandidates(@Param("today") String today, @Param("tomorrow") String tomorrow,
            @Param("startOfToday") LocalDateTime startOfToday, @Param("afterSn") Long afterSn, Limit limit);

    /**
     * 마감 알림을 보낸 것으로 표시한다. 미완료·마감일·담당자가 후보를 고를 때와 같고 오늘 표시한 적이 없을 때만 바뀐다 —
     * 0 이면 보내지 않는다. 버전과 수정일시는 올리지 않는다(사유는 {@link DeptJob} 의 {@code notiDt}).
     *
     * @param picId 후보의 담당자. 공석이면 null 이다. 형 없는 null 바인딩을 피하려고 문장을 나눈다.
     */
    default int markReminded(Long deptTaskSn, String picId, String today, String tomorrow,
            LocalDateTime startOfToday, LocalDateTime now) {
        return picId == null
                ? markRemindedWithoutAssignee(deptTaskSn, today, tomorrow, startOfToday, now)
                : markRemindedForAssignee(deptTaskSn, picId, today, tomorrow, startOfToday, now);
    }

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            UPDATE DeptJob d SET d.notiDt = :now
            WHERE d.deptTaskSn = :deptTaskSn AND d.picId = :picId AND d.deptTaskSttsCd <> 'DONE'
              AND d.ddlnYmd IN (:today, :tomorrow) AND (d.notiDt IS NULL OR d.notiDt < :startOfToday)
            """)
    int markRemindedForAssignee(@Param("deptTaskSn") Long deptTaskSn, @Param("picId") String picId,
            @Param("today") String today, @Param("tomorrow") String tomorrow,
            @Param("startOfToday") LocalDateTime startOfToday, @Param("now") LocalDateTime now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            UPDATE DeptJob d SET d.notiDt = :now
            WHERE d.deptTaskSn = :deptTaskSn AND d.picId IS NULL AND d.deptTaskSttsCd <> 'DONE'
              AND d.ddlnYmd IN (:today, :tomorrow) AND (d.notiDt IS NULL OR d.notiDt < :startOfToday)
            """)
    int markRemindedWithoutAssignee(@Param("deptTaskSn") Long deptTaskSn,
            @Param("today") String today, @Param("tomorrow") String tomorrow,
            @Param("startOfToday") LocalDateTime startOfToday, @Param("now") LocalDateTime now);
}
