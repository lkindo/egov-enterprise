package nuri.business.domain.reservation;

import jakarta.persistence.LockModeType;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface ReservationRepository extends JpaRepository<Reservation, Long> {

    /** 잠그기 전에 판정과 잠금에 쓸 값만 읽는다. 엔티티로 읽으면 잠근 뒤에도 옛 값이 남는다. */
    record Reference(Long rsvtSn, String bkrId, Long rsrcSn) {
    }

    @Query("SELECT new nuri.business.domain.reservation.ReservationRepository$Reference(r.rsvtSn, r.bkrId, r.rsrcSn) "
            + "FROM Reservation r WHERE r.rsvtSn = :rsvtSn")
    Optional<Reference> findReference(@Param("rsvtSn") Long rsvtSn);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM Reservation r WHERE r.rsvtSn = :rsvtSn")
    Optional<Reservation> findByIdForUpdate(@Param("rsvtSn") Long rsvtSn);

    /** 같은 자원에 겹치는 살아 있는 예약이 있는가. 자원 행을 잠근 뒤에 부른다. {@code exceptSn} 은 고치는 예약 자신이고 없으면 -1 이다. */
    @Query("SELECT count(r) > 0 FROM Reservation r WHERE r.rsrcSn = :rsrcSn AND r.rsvtRtrcnDt IS NULL AND r.rsvtSn <> :exceptSn "
            + "AND r.rsvtBgngDt < :end AND r.rsvtEndDt > :begin")
    boolean existsOverlap(@Param("rsrcSn") Long rsrcSn, @Param("begin") LocalDateTime begin, @Param("end") LocalDateTime end,
                          @Param("exceptSn") Long exceptSn);

    /** 시간표의 막대 하나. 예약자 이름과 부서를 함께 읽는다. */
    record Booking(Long rsvtSn, Long rsrcSn, String bkrId, String bkrNm, String deptNm, String rsvtNm,
                   LocalDateTime begin, LocalDateTime end) {
    }

    @Query("SELECT new nuri.business.domain.reservation.ReservationRepository$Booking(r.rsvtSn, r.rsrcSn, r.bkrId, u.userNm, "
            + "d.ognzNm, r.rsvtNm, r.rsvtBgngDt, r.rsvtEndDt) FROM Reservation r JOIN User u ON u.esntlId = r.bkrId "
            + "LEFT JOIN OrganizationManage d ON d.ognzId = u.ognzId "
            + "WHERE r.rsvtRtrcnDt IS NULL AND r.rsvtBgngDt < :end AND r.rsvtEndDt > :begin ORDER BY r.rsvtBgngDt ASC, r.rsvtSn ASC")
    List<Booking> findBookings(@Param("begin") LocalDateTime begin, @Param("end") LocalDateTime end);

    String MINE_BASE = "SELECT r FROM Reservation r JOIN ReservationResource res ON res.rsrcSn = r.rsrcSn "
            + "WHERE r.bkrId = :bkrId "
            + "AND (:rsrcSeCd = 'ALL' OR res.rsrcSeCd = :rsrcSeCd) "
            + "AND (:cancelledFilter = 'ALL' OR (:cancelledFilter = 'Y' AND r.rsvtRtrcnDt IS NOT NULL) "
            + "OR (:cancelledFilter = 'N' AND r.rsvtRtrcnDt IS NULL)) "
            + "AND (:keyword IS NULL OR r.rsvtNm ILIKE :keyword ESCAPE '!' OR res.rsrcNm ILIKE :keyword ESCAPE '!') ";

    @Query(MINE_BASE + "AND r.rsvtEndDt > :now ORDER BY r.rsvtBgngDt ASC, r.rsvtSn ASC")
    Page<Reservation> findUpcoming(@Param("bkrId") String bkrId, @Param("now") LocalDateTime now,
            @Param("rsrcSeCd") String rsrcSeCd, @Param("cancelledFilter") String cancelledFilter,
            @Param("keyword") String keywordPattern, Pageable pageable);

    @Query(MINE_BASE + "AND r.rsvtEndDt <= :now ORDER BY r.rsvtBgngDt DESC, r.rsvtSn DESC")
    Page<Reservation> findPast(@Param("bkrId") String bkrId, @Param("now") LocalDateTime now,
            @Param("rsrcSeCd") String rsrcSeCd, @Param("cancelledFilter") String cancelledFilter,
            @Param("keyword") String keywordPattern, Pageable pageable);
}
