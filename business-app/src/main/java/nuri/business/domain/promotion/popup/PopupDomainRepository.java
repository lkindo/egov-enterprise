package nuri.business.domain.promotion.popup;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import java.time.LocalDate;
import java.util.List;

@org.springframework.stereotype.Repository("popupPopupDomainRepository")
public interface PopupDomainRepository extends JpaRepository<Popup, Long> {

    Page<Popup> findByPopupTtlNmContaining(String popupTtlNm, Pageable pageable);

    @Query("""
            SELECT p FROM PopupDomain p
            WHERE (:keywordPattern IS NULL OR LOWER(p.popupTtlNm) LIKE :keywordPattern ESCAPE '!')
              AND (:postingState IS NULL
                   OR (:postingState = 'LIVE' AND p.ntceYn = 'Y' AND p.ntceBgnde IS NOT NULL AND p.ntceEndde IS NOT NULL AND :today BETWEEN p.ntceBgnde AND p.ntceEndde)
                   OR (:postingState = 'SCHEDULED' AND p.ntceYn = 'Y' AND p.ntceBgnde IS NOT NULL AND p.ntceEndde IS NOT NULL AND :today < p.ntceBgnde)
                   OR (:postingState = 'ENDED' AND p.ntceYn = 'Y' AND p.ntceBgnde IS NOT NULL AND p.ntceEndde IS NOT NULL AND :today > p.ntceEndde)
                   OR (:postingState = 'OFF' AND (p.ntceYn IS NULL OR p.ntceYn <> 'Y'))
                   OR (:postingState = 'NO_PERIOD' AND p.ntceYn = 'Y' AND (p.ntceBgnde IS NULL OR p.ntceEndde IS NULL)))
            """)
    Page<Popup> searchPopups(
            @Param("keywordPattern") String keywordPattern,
            @Param("postingState") String postingState,
            @Param("today") LocalDate today,
            Pageable pageable);

    @Query("SELECT p FROM PopupDomain p WHERE p.ntceYn = 'Y' AND :now BETWEEN p.ntceBgnde AND p.ntceEndde")
    List<Popup> findActivePopups(@Param("now") LocalDate now);
}
