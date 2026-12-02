package nuri.business.domain.survey;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import java.util.List;

@Repository
public interface SurveyQuestionRepository extends JpaRepository<SurveyQuestion, Long> {
    List<SurveyQuestion> findBySrvySnOrderByQstnSnAsc(Long srvySn);

    boolean existsBySrvySn(Long srvySn);

    // [V2_13 결속] 설문 삭제 시 문항 선정리용 벌크 삭제
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM SurveyQuestion q WHERE q.srvySn = :srvySn")
    void deleteBySrvySn(@Param("srvySn") Long srvySn);
}
