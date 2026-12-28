package nuri.business.domain.auth;

import java.util.Collection;
import java.util.List;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AccessReviewTargetRepository extends JpaRepository<AccessReviewTarget, Long> {

    /** 한 점검의 모든 줄, 담은 차례대로. */
    List<AccessReviewTarget> findAllByAcsChckSnOrderByAcsChckTrgtSn(Long acsChckSn);

    @Query("SELECT t FROM AccessReviewTarget t WHERE t.acsChckSn = :acsChckSn AND t.acsChckTrgtSn IN :targetSns ORDER BY t.acsChckTrgtSn")
    List<AccessReviewTarget> findSelected(@Param("acsChckSn") Long acsChckSn, @Param("targetSns") Collection<Long> targetSns);

    /**
     * 점검의 줄. {@code pending} 이 참이면 끝내려면 손대야 하는 줄(판정 전이거나 조치를 적지 않은 확인 필요)만 고른다. 검색어는 이름·로그인 ID·
     * 부서·그룹 이름의 일부다({@code %}·{@code _} 는 부르는 쪽이 가린다).
     */
    @Query("SELECT t FROM AccessReviewTarget t WHERE t.acsChckSn = :acsChckSn "
            + "AND (:pending = false OR t.jgmtCd IS NULL OR (t.jgmtCd = 'CHECK' AND t.actnCn IS NULL)) "
            + "AND (:decision IS NULL OR t.jgmtCd = :decision) "
            + "AND (:keyword IS NULL OR lower(t.userNm) LIKE :keyword ESCAPE '!' OR lower(t.userId) LIKE :keyword ESCAPE '!' "
            + "OR lower(t.ognzNm) LIKE :keyword ESCAPE '!' OR lower(t.authrtNm) LIKE :keyword ESCAPE '!')")
    Page<AccessReviewTarget> search(@Param("acsChckSn") Long acsChckSn, @Param("pending") boolean pending,
                                    @Param("decision") AccessReviewDecision decision, @Param("keyword") String keyword, Pageable pageable);

    /** 판정마다의 줄 수. 판정 전은 {@code decision} 이 null 이다. */
    record DecisionCount(Long acsChckSn, AccessReviewDecision decision, long count, long self, long withoutAction) {
    }

    @Query("SELECT new nuri.business.domain.auth.AccessReviewTargetRepository$DecisionCount(t.acsChckSn, t.jgmtCd, count(t), "
            + "sum(CASE WHEN t.onslfYn = 'Y' THEN 1L ELSE 0L END), sum(CASE WHEN t.jgmtCd = 'CHECK' AND t.actnCn IS NULL THEN 1L ELSE 0L END)) "
            + "FROM AccessReviewTarget t WHERE t.acsChckSn IN :reviewSns GROUP BY t.acsChckSn, t.jgmtCd")
    List<DecisionCount> countDecisions(@Param("reviewSns") Collection<Long> reviewSns);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("DELETE FROM AccessReviewTarget t WHERE t.acsChckSn IN :reviewSns")
    int deleteByReviews(@Param("reviewSns") Collection<Long> reviewSns);
}
