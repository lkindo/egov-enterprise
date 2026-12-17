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

    record SubmissionOption(SurveyQuestion question, Long articleId, String etcAnsYn) {}

    // 제출 잠금 안에서는 항목 본문과 정렬이 필요 없다. 항목이 없는 문항도 소속 검증에 남긴다.
    @Query("""
            select new nuri.business.domain.survey.SurveyQuestionRepository$SubmissionOption(q, a.srvyArtclSn, a.etcAnsYn)
            from SurveyQuestion q left join SurveyArticle a on a.srvyQstnSn = q.srvyQstnSn
            where q.srvySn = :srvySn
            """)
    List<SubmissionOption> findSubmissionOptions(@Param("srvySn") Long srvySn);

    // [V2_13 결속] 설문 삭제 시 문항 선정리용 벌크 삭제
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM SurveyQuestion q WHERE q.srvySn = :srvySn")
    void deleteBySrvySn(@Param("srvySn") Long srvySn);
}
