package nuri.business.domain.meeting;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MeetingChangeRepository extends JpaRepository<MeetingChange, Long> {

    record Line(String chgTypeCd, int cfmtnCycl, String actorNm, String chgRsn, LocalDateTime crtDt) {
    }

    @Query("SELECT new nuri.business.domain.meeting.MeetingChangeRepository$Line(c.chgTypeCd, c.cfmtnCycl, u.userNm, c.chgRsn, c.crtDt) FROM MeetingChange c "
            + "LEFT JOIN User u ON u.esntlId = c.userInsdIdntfr WHERE c.mtgSn = :mtgSn ORDER BY c.mtgChgHstrySn DESC")
    List<Line> findLines(@Param("mtgSn") Long mtgSn);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE MeetingChange c SET c.userInsdIdntfr = null, c.lastMdfrId = :actorLoginId, c.mdfcnDt = :now WHERE c.userInsdIdntfr IN :esntlIds")
    int releaseActors(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);
}
