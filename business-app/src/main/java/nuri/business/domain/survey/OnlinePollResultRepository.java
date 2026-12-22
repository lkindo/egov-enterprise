package nuri.business.domain.survey;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import java.util.List;

/**
 * 온라인설문 결과 Repository
 */
public interface OnlinePollResultRepository extends JpaRepository<OnlinePollResult, Long> {
    boolean existsByPollSn(Long pollSn);

    /** 항목별 투표수 배치 집계 — N+1 제거용. 반환: [pollArtclSn, count]. */
    @Query("SELECT r.pollArtclSn, COUNT(r) FROM OnlinePollResult r WHERE r.pollArtclSn IN :artclSns GROUP BY r.pollArtclSn")
    List<Object[]> countByPollArtclSnIn(@Param("artclSns") java.util.Collection<Long> artclSns);

    @Query("SELECT COUNT(r) FROM OnlinePollResult r WHERE r.pollSn = :pollSn AND r.frstRgtrId = :frstRgtrId")
    long countByPollSnAndFrstRegisterId(@Param("pollSn") Long pollSn, @Param("frstRgtrId") String frstRegisterId);

    @Query("SELECT DISTINCT r.pollSn FROM OnlinePollResult r WHERE r.pollSn IN :pollSns AND r.frstRgtrId = :frstRegisterId")
    List<Long> findVotedPollSnsByLoginId(@Param("pollSns") java.util.Collection<Long> pollSns, @Param("frstRegisterId") String frstRegisterId);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM OnlinePollResult r WHERE r.pollSn = :pollSn")
    void deleteByPollSn(@Param("pollSn") Long pollSn);
}
