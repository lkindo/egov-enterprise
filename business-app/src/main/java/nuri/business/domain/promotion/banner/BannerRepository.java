package nuri.business.domain.promotion.banner;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import java.util.List;

/**
 * 배너 관리 Repository
 */
public interface BannerRepository extends JpaRepository<Banner, Long> {
    Page<Banner> findByBnrNmContaining(String bnrNm, Pageable pageable);

    @Query("""
            SELECT b FROM Banner b
            WHERE (:keywordPattern IS NULL OR LOWER(b.bnrNm) LIKE :keywordPattern ESCAPE '!')
              AND (:rfltYn IS NULL
                   OR (:rfltYn = 'Y' AND b.rfltYn = 'Y')
                   OR (:rfltYn = 'N' AND (b.rfltYn IS NULL OR b.rfltYn <> 'Y')))
            """)
    Page<Banner> searchBanners(
            @Param("keywordPattern") String keywordPattern,
            @Param("rfltYn") String rfltYn,
            Pageable pageable);

    /** 순서가 같은 배너도 요청마다 같은 차례로 보이게 고유키를 마지막에 둔다. */
    List<Banner> findByRfltYnOrderBySortOrdrAscBnrSnAsc(String rfltYn);
}
