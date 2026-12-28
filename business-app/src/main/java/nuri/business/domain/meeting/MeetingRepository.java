package nuri.business.domain.meeting;

import jakarta.persistence.LockModeType;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MeetingRepository extends JpaRepository<Meeting, Long>, MeetingRepositoryCustom {

    /** 잠그기 전에 판정과 잠금에 쓸 값만 읽는다. 엔티티로 읽으면 잠근 뒤에도 옛 값이 남는다. */
    record Reference(Long mtgSn, Integer version, String userInsdIdntfr, Long atchFileSn) {
    }

    @Query("SELECT new nuri.business.domain.meeting.MeetingRepository$Reference(m.mtgSn, m.version, m.userInsdIdntfr, m.atchFileSn) FROM Meeting m "
            + "WHERE m.mtgSn = :mtgSn")
    Optional<Reference> findReference(@Param("mtgSn") Long mtgSn);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT m FROM Meeting m WHERE m.mtgSn = :mtgSn")
    Optional<Meeting> findByIdForUpdate(@Param("mtgSn") Long mtgSn);

    /** 작성자이거나 참석자인 회의록. 목록·상세·내 할 일·검색이 모두 이 조건으로 판정한다. */
    String PARTY = "(m.userInsdIdntfr = :me OR EXISTS (SELECT 1 FROM MeetingAttendee a WHERE a.mtgSn = m.mtgSn AND a.userInsdIdntfr = :me))";

    @Query("SELECT count(m) > 0 FROM Meeting m WHERE m.mtgSn = :mtgSn AND " + PARTY)
    boolean isParty(@Param("mtgSn") Long mtgSn, @Param("me") String me);

    /** 목록 한 줄. 작성자 이름은 지금의 것이고, 계정이 지워졌으면 비어 있다. */
    record Row(Long mtgSn, String mtgNm, String mtgYmd, String mtgBgngHm, String mtgEndHm, String mtgPlcNm, String mtgSttsCd, String authorId,
               String authorNm, long attendees, long acknowledged) {
    }

    String LISTED = " FROM Meeting m LEFT JOIN User u ON u.esntlId = m.userInsdIdntfr "
            + "WHERE (:everyone = TRUE OR " + PARTY + ") AND (:status IS NULL OR m.mtgSttsCd = :status) "
            + "AND (:pattern IS NULL OR LOWER(m.mtgNm) LIKE :pattern ESCAPE '!')";

    @Query(value = "SELECT new nuri.business.domain.meeting.MeetingRepository$Row(m.mtgSn, m.mtgNm, m.mtgYmd, m.mtgBgngHm, m.mtgEndHm, m.mtgPlcNm, "
            + "m.mtgSttsCd, m.userInsdIdntfr, u.userNm, (SELECT count(p) FROM MeetingAttendee p WHERE p.mtgSn = m.mtgSn), "
            + "(SELECT count(c) FROM MeetingAttendee c WHERE c.mtgSn = m.mtgSn AND c.idntyDt IS NOT NULL))" + LISTED,
            countQuery = "SELECT count(m)" + LISTED)
    Page<Row> search(@Param("everyone") boolean everyone, @Param("me") String me, @Param("status") String status, @Param("pattern") String pattern,
                     Pageable pageable);

    /** 회의록은 남기고 누가 적었는지만 비운다. 벌크 갱신은 버전과 감사 열을 채우지 않으므로 함께 쓴다. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE Meeting m SET m.userInsdIdntfr = null, m.version = m.version + 1, m.lastMdfrId = :actorLoginId, m.mdfcnDt = :now "
            + "WHERE m.userInsdIdntfr IN :esntlIds")
    int releaseAuthors(@Param("esntlIds") Collection<String> esntlIds, @Param("actorLoginId") String actorLoginId, @Param("now") LocalDateTime now);
}
