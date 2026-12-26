package nuri.business.domain.workrequest;

import jakarta.persistence.LockModeType;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface WorkRequestRepository extends JpaRepository<WorkRequest, Long> {

    /** 잠그기 전에 판정과 잠금에 쓸 값만 읽는다. 엔티티로 읽으면 잠근 뒤에도 옛 값이 남는다. */
    record Reference(Long taskDmndSn, Long dmndCnterSn, String dmndUserId, String picId, Long atchFileSn) {
    }

    @Query("SELECT new nuri.business.domain.workrequest.WorkRequestRepository$Reference(r.taskDmndSn, r.dmndCnterSn, r.dmndUserId, "
            + "r.picId, r.atchFileSn) FROM WorkRequest r WHERE r.taskDmndSn = :taskDmndSn")
    Optional<Reference> findReference(@Param("taskDmndSn") Long taskDmndSn);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM WorkRequest r WHERE r.taskDmndSn = :taskDmndSn")
    Optional<WorkRequest> findByIdForUpdate(@Param("taskDmndSn") Long taskDmndSn);

    /** 목록 한 줄과 상세의 머리. 이름은 지금의 것이고, 계정이 지워졌으면 비어 있다. */
    record Row(Long taskDmndSn, Integer version, Long dmndCnterSn, String dmndCnterNm, String dmndUserId, String requesterNm,
               String requesterDeptNm, String picId, String handlerNm, String dmndTtl, String hopeYmd, String dmndSttsCd,
               LocalDateTime crtDt, LocalDateTime rcptDt, LocalDateTime cmptnDt) {
    }

    /** 목록과 상세가 함께 쓰는 조회의 앞부분. */
    String ROW = "SELECT new nuri.business.domain.workrequest.WorkRequestRepository$Row(r.taskDmndSn, r.version, d.dmndCnterSn, "
            + "d.dmndCnterNm, r.dmndUserId, u.userNm, o.ognzNm, r.picId, p.userNm, r.dmndTtl, r.hopeYmd, r.dmndSttsCd, r.crtDt, r.rcptDt, r.cmptnDt) "
            + "FROM WorkRequest r JOIN RequestDesk d ON d.dmndCnterSn = r.dmndCnterSn "
            + "LEFT JOIN User u ON u.esntlId = r.dmndUserId LEFT JOIN OrganizationManage o ON o.ognzId = u.ognzId "
            + "LEFT JOIN User p ON p.esntlId = r.picId ";

    @Query(ROW + "WHERE r.taskDmndSn = :taskDmndSn")
    Optional<Row> findRow(@Param("taskDmndSn") Long taskDmndSn);

    @Query(value = ROW + "WHERE r.dmndUserId = :me AND r.dmndSttsCd IN :statuses",
            countQuery = "SELECT count(r) FROM WorkRequest r WHERE r.dmndUserId = :me AND r.dmndSttsCd IN :statuses")
    Page<Row> findMine(@Param("me") String me, @Param("statuses") Collection<String> statuses, Pageable pageable);

    @Query(value = ROW + "WHERE r.dmndCnterSn IN :deskSns AND r.dmndSttsCd IN :statuses",
            countQuery = "SELECT count(r) FROM WorkRequest r WHERE r.dmndCnterSn IN :deskSns AND r.dmndSttsCd IN :statuses")
    Page<Row> findInbox(@Param("deskSns") Collection<Long> deskSns, @Param("statuses") Collection<String> statuses, Pageable pageable);

    record OpenCount(Long dmndCnterSn, long count) {
    }

    @Query("SELECT new nuri.business.domain.workrequest.WorkRequestRepository$OpenCount(r.dmndCnterSn, count(r)) FROM WorkRequest r "
            + "WHERE r.dmndCnterSn IN :deskSns AND r.dmndSttsCd IN ('WAIT', 'DOING') GROUP BY r.dmndCnterSn")
    List<OpenCount> countOpen(@Param("deskSns") Collection<Long> deskSns);

    /** 고른 사람 가운데 이 창구에서 끝나지 않은 요청을 맡고 있는 사람. 창구 행을 잠근 뒤에 부른다. */
    @Query("SELECT DISTINCT r.picId FROM WorkRequest r WHERE r.dmndCnterSn = :deskSn AND r.dmndSttsCd = 'DOING' AND r.picId IN :picIds")
    List<String> findBusyAmong(@Param("deskSn") Long deskSn, @Param("picIds") Collection<String> picIds);

    /** 지울 계정이 맡고 있는 끝나지 않은 요청. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM WorkRequest r WHERE r.picId IN :picIds AND r.dmndSttsCd = 'DOING' ORDER BY r.taskDmndSn ASC")
    List<WorkRequest> lockOpenAssigned(@Param("picIds") Collection<String> picIds);

    /** 끝난 요청에서 지울 계정을 담당자에서 뗀다. 벌크 갱신은 버전과 감사 열을 채우지 않으므로 함께 쓴다. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE WorkRequest r SET r.picId = null, r.version = r.version + 1, r.lastMdfrId = :actorLoginId, r.mdfcnDt = :now "
            + "WHERE r.picId IN :esntlIds")
    int releaseHandlers(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);

    /** 요청은 창구가 한 일의 기록이라 남기고, 누가 요청했는지만 비운다. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE WorkRequest r SET r.dmndUserId = null, r.version = r.version + 1, r.lastMdfrId = :actorLoginId, r.mdfcnDt = :now "
            + "WHERE r.dmndUserId IN :esntlIds")
    int releaseRequesters(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);
}
