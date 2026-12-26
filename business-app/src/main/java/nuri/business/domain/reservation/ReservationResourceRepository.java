package nuri.business.domain.reservation;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface ReservationResourceRepository extends JpaRepository<ReservationResource, Long> {

    /** 같은 자원의 예약과 자원 수정을 한 줄로 세운다. 이 행을 잠근 뒤에 겹침과 사용 여부를 본다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM ReservationResource r WHERE r.rsrcSn = :rsrcSn")
    Optional<ReservationResource> findByIdForUpdate(@Param("rsrcSn") Long rsrcSn);

    Optional<ReservationResource> findByRsrcSeCdAndRsrcNm(String rsrcSeCd, String rsrcNm);

    @Query("SELECT r FROM ReservationResource r "
            + "WHERE (:rsrcSeCd = 'ALL' OR r.rsrcSeCd = :rsrcSeCd) "
            + "AND (:useYn = 'ALL' OR r.useYn = :useYn) "
            + "AND LOWER(r.rsrcNm) LIKE :pattern ESCAPE '!' "
            + "ORDER BY r.rsrcSeCd ASC, r.rsrcNm ASC, r.rsrcSn ASC")
    Page<ReservationResource> search(@Param("rsrcSeCd") String rsrcSeCd, @Param("useYn") String useYn,
            @Param("pattern") String namePattern, Pageable pageable);

    /** 시간표의 줄. 사용하지 않는 자원도 그날 살아 있는 예약이 있으면 함께 부른다. */
    @Query("SELECT r FROM ReservationResource r WHERE r.useYn = 'Y' OR r.rsrcSn IN :booked "
            + "ORDER BY r.rsrcSeCd ASC, r.rsrcNm ASC, r.rsrcSn ASC")
    List<ReservationResource> findForTimetable(@Param("booked") java.util.Collection<Long> booked);
}
