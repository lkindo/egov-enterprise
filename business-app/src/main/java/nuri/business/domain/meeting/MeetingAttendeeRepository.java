package nuri.business.domain.meeting;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MeetingAttendeeRepository extends JpaRepository<MeetingAttendee, MeetingAttendeeId> {

    /** 참석자의 번호만 읽는다. 잠그기 전에 엔티티로 읽으면 잠근 뒤에도 옛 명단이 남는다. */
    @Query("SELECT a.userInsdIdntfr FROM MeetingAttendee a WHERE a.mtgSn = :mtgSn ORDER BY a.userInsdIdntfr ASC")
    List<String> findEsntlIds(@Param("mtgSn") Long mtgSn);

    record Line(String esntlId, String userNm, String ognzNm, LocalDateTime idntyDt) {
    }

    record Tally(Long mtgSn, long attendees, long acknowledged) {
    }

    @Query("SELECT new nuri.business.domain.meeting.MeetingAttendeeRepository$Tally(a.mtgSn, count(a), "
            + "coalesce(sum(case when a.idntyDt is not null then 1L else 0L end), 0L)) "
            + "FROM MeetingAttendee a WHERE a.mtgSn IN :mtgSns GROUP BY a.mtgSn")
    List<Tally> tally(@Param("mtgSns") Collection<Long> mtgSns);

    @Query("SELECT new nuri.business.domain.meeting.MeetingAttendeeRepository$Line(u.esntlId, u.userNm, o.ognzNm, a.idntyDt) FROM MeetingAttendee a "
            + "JOIN User u ON u.esntlId = a.userInsdIdntfr LEFT JOIN OrganizationManage o ON o.ognzId = u.ognzId "
            + "WHERE a.mtgSn = :mtgSn ORDER BY u.userNm ASC, u.esntlId ASC")
    List<Line> findLines(@Param("mtgSn") Long mtgSn);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE MeetingAttendee a SET a.idntyDt = null, a.lastMdfrId = :actorLoginId, a.mdfcnDt = :now WHERE a.mtgSn = :mtgSn AND a.idntyDt IS NOT NULL")
    int forgetAcknowledgements(@Param("mtgSn") Long mtgSn, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM MeetingAttendee a WHERE a.mtgSn = :mtgSn AND a.userInsdIdntfr IN :esntlIds")
    int removeFrom(@Param("mtgSn") Long mtgSn, @Param("esntlIds") Collection<String> esntlIds);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM MeetingAttendee a WHERE a.mtgSn = :mtgSn")
    int removeAll(@Param("mtgSn") Long mtgSn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM MeetingAttendee a WHERE a.userInsdIdntfr IN :esntlIds")
    int removeEverywhere(@Param("esntlIds") Collection<String> esntlIds);
}
