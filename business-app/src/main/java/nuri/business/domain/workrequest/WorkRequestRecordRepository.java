package nuri.business.domain.workrequest;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface WorkRequestRecordRepository extends JpaRepository<WorkRequestRecord, Long> {

    /** 기록 한 줄. 이름은 지금의 것이고, 계정이 지워졌으면 비어 있다. */
    record Line(Long taskDmndPrcsHstrySn, String prcsSeCd, String prcsCn, String actorId, String actorNm, String handlerId, String handlerNm,
                String dmndCnterNm, LocalDateTime crtDt, LocalDateTime delDt) {
    }

    @Query(value = "SELECT new nuri.business.domain.workrequest.WorkRequestRecordRepository$Line(h.taskDmndPrcsHstrySn, h.prcsSeCd, "
            + "h.prcsCn, h.userInsdIdntfr, a.userNm, h.picId, p.userNm, d.dmndCnterNm, h.crtDt, h.delDt) FROM WorkRequestRecord h "
            + "JOIN RequestDesk d ON d.dmndCnterSn = h.dmndCnterSn LEFT JOIN User a ON a.esntlId = h.userInsdIdntfr "
            + "LEFT JOIN User p ON p.esntlId = h.picId WHERE h.taskDmndSn = :taskDmndSn ORDER BY h.taskDmndPrcsHstrySn DESC",
            countQuery = "SELECT count(h) FROM WorkRequestRecord h WHERE h.taskDmndSn = :taskDmndSn")
    Page<Line> findLines(@Param("taskDmndSn") Long taskDmndSn, Pageable pageable);

    Optional<WorkRequestRecord> findByTaskDmndPrcsHstrySnAndTaskDmndSn(Long taskDmndPrcsHstrySn, Long taskDmndSn);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE WorkRequestRecord h SET h.userInsdIdntfr = null, h.lastMdfrId = :actorLoginId, h.mdfcnDt = :now WHERE h.userInsdIdntfr IN :esntlIds")
    int releaseActors(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE WorkRequestRecord h SET h.picId = null, h.lastMdfrId = :actorLoginId, h.mdfcnDt = :now WHERE h.picId IN :esntlIds")
    int releaseHandlers(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);
}
