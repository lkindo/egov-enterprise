package nuri.business.domain.schedule;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface ScheduleAttendeeRepository extends JpaRepository<ScheduleAttendee, ScheduleAttendeeId> {

    /** 상세에 보일 참석자. 연락처와 로그인 ID 는 싣지 않는다. */
    record AttendeeView(String esntlId, String userNm, String deptNm, String atndRspnsCd, LocalDateTime rspnsDt) {
    }

    record AttendeeCount(Long schdlSn, Long count) {
    }

    record ResponseOf(Long schdlSn, String atndRspnsCd) {
    }

    /**
     * 잠글 사람을 고르려고 참석자의 내부 번호만 읽는다. 엔티티로 읽으면 잠그기 전의 응답이 영속성 컨텍스트에 남아, 잠근 뒤에 다시 읽어도
     * 그 사이 바뀐 응답을 보지 못한다.
     */
    @Query("SELECT a.id.userInsdIdntfr FROM ScheduleAttendee a WHERE a.id.schdlSn = :schdlSn")
    List<String> findAttendeeIds(@Param("schdlSn") Long schdlSn);

    /** 참석자 행. 일정 행을 잠근 뒤에만 부른다. */
    @Query("SELECT a FROM ScheduleAttendee a WHERE a.id.schdlSn = :schdlSn ORDER BY a.id.userInsdIdntfr ASC")
    List<ScheduleAttendee> findBySchedule(@Param("schdlSn") Long schdlSn);

    @Query("SELECT a FROM ScheduleAttendee a WHERE a.id.schdlSn IN :schdlSns ORDER BY a.id.schdlSn ASC, a.id.userInsdIdntfr ASC")
    List<ScheduleAttendee> findBySchedules(@Param("schdlSns") Collection<Long> schdlSns);

    /** 여러 일정의 참석자 가운데 잠글 사람. 엔티티로 읽지 않는 이유는 {@link #findAttendeeIds} 와 같다. */
    @Query("SELECT DISTINCT a.id.userInsdIdntfr FROM ScheduleAttendee a WHERE a.id.schdlSn IN :schdlSns")
    List<String> findAttendeeIdsIn(@Param("schdlSns") Collection<Long> schdlSns);

    /** 상세가 반복의 회차를 견줄 때 읽는 참석자. */
    record AttendeeOf(Long schdlSn, String esntlId, String atndRspnsCd) {
    }

    @Query("SELECT new nuri.business.domain.schedule.ScheduleAttendeeRepository$AttendeeOf(a.id.schdlSn, a.id.userInsdIdntfr, a.atndRspnsCd) "
            + "FROM ScheduleAttendee a WHERE a.id.schdlSn IN :schdlSns")
    List<AttendeeOf> findAttendeesOf(@Param("schdlSns") Collection<Long> schdlSns);

    @Query("SELECT new nuri.business.domain.schedule.ScheduleAttendeeRepository$AttendeeView(u.esntlId, u.userNm, o.ognzNm, "
            + "a.atndRspnsCd, a.rspnsDt) FROM ScheduleAttendee a JOIN User u ON u.esntlId = a.id.userInsdIdntfr "
            + "LEFT JOIN OrganizationManage o ON o.ognzId = u.ognzId "
            + "WHERE a.id.schdlSn = :schdlSn ORDER BY u.userNm ASC, u.esntlId ASC")
    List<AttendeeView> findViews(@Param("schdlSn") Long schdlSn);

    /** 목록에 보일 참석자 수를 한 번에 센다. 참석자가 없는 일정은 나오지 않는다. */
    @Query("SELECT new nuri.business.domain.schedule.ScheduleAttendeeRepository$AttendeeCount(a.id.schdlSn, COUNT(a)) "
            + "FROM ScheduleAttendee a WHERE a.id.schdlSn IN :schdlSns GROUP BY a.id.schdlSn")
    List<AttendeeCount> countBySchedules(@Param("schdlSns") Collection<Long> schdlSns);

    @Query("SELECT new nuri.business.domain.schedule.ScheduleAttendeeRepository$ResponseOf(a.id.schdlSn, a.atndRspnsCd) "
            + "FROM ScheduleAttendee a WHERE a.id.schdlSn IN :schdlSns AND a.id.userInsdIdntfr = :esntlId")
    List<ResponseOf> findResponses(@Param("schdlSns") Collection<Long> schdlSns, @Param("esntlId") String esntlId);

    /** 계정을 지우기 전에 그 사람의 참석자 행을 지운다. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("DELETE FROM ScheduleAttendee a WHERE a.id.userInsdIdntfr IN :esntlIds")
    int deleteByAttendeeIn(@Param("esntlIds") Collection<String> esntlIds);
}
