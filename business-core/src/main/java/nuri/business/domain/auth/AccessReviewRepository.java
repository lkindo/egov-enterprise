package nuri.business.domain.auth;

import jakarta.persistence.LockModeType;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AccessReviewRepository extends JpaRepository<AccessReview, Long>, AccessReviewRepositoryCustom {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM AccessReview r WHERE r.acsChckSn = :acsChckSn")
    Optional<AccessReview> findByIdForUpdate(@Param("acsChckSn") Long acsChckSn);

    @Query("SELECT r FROM AccessReview r WHERE r.chckSeCd IN :types AND r.chckSttsCd IN :statuses")
    Page<AccessReview> search(@Param("types") Collection<AccessReviewType> types,
                              @Param("statuses") Collection<AccessReviewStatus> statuses, Pageable pageable);

    /** 종류마다 마지막으로 완료한 때. */
    record LastCompletion(AccessReviewType type, LocalDateTime completedAt) {
    }

    @Query("SELECT new nuri.business.domain.auth.AccessReviewRepository$LastCompletion(r.chckSeCd, max(r.chckCmptnDt)) "
            + "FROM AccessReview r WHERE r.chckSeCd IN :types AND r.chckSttsCd = 'DONE' GROUP BY r.chckSeCd")
    List<LastCompletion> findLastCompletions(@Param("types") Collection<AccessReviewType> types);

    /** 끝난 지 오래된 점검. 완료하지도 취소하지도 않은 점검은 없다. */
    @Query("SELECT r.acsChckSn FROM AccessReview r WHERE r.chckCmptnDt < :cutoff OR r.rtrcnDt < :cutoff ORDER BY r.acsChckSn")
    List<Long> findFinishedBefore(@Param("cutoff") LocalDateTime cutoff, Limit limit);

    @Query("SELECT r.acsChckSn FROM AccessReview r WHERE r.chckSttsCd = 'DOING' AND r.chckBgngDt < :cutoff ORDER BY r.acsChckSn")
    List<Long> findOpenStartedBefore(@Param("cutoff") LocalDateTime cutoff, Limit limit);
}
