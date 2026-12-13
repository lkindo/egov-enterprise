package nuri.business.domain.promotion.banner;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;

/**
 * 배너 관리 Repository
 */
public interface BannerRepository extends JpaRepository<Banner, Long> {
    Page<Banner> findByBnrNmContaining(String bnrNm, Pageable pageable);
    /** 순서가 같은 배너도 요청마다 같은 차례로 보이게 고유키를 마지막에 둔다. */
    List<Banner> findByRfltYnOrderBySortOrdrAscBnrSnAsc(String rfltYn);
}
