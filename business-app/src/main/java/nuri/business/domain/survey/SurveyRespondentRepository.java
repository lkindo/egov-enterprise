package nuri.business.domain.survey;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/**
 * 설문 응답자 정보 Repository
 *
 * <p>응답자 API·화면은 걷혔다. 남은 소비자는 설문 템플릿 변경 가드(existsBySrvySn)와
 * 설문 삭제 시 FK 선정리(deleteBySrvySn)뿐이다.
 */
public interface SurveyRespondentRepository extends JpaRepository<SurveyRespondent, SurveyRespondentId> {

    boolean existsBySrvySn(Long srvySn);

    // [V2_13 결속] 설문 삭제 시 응답자 선정리용 벌크 삭제 (fk_tb_srvy_rspdnt_tb_srvy_info NO ACTION)
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM SurveyRespondent r WHERE r.srvySn = :srvySn")
    void deleteBySrvySn(@Param("srvySn") Long srvySn);
}
