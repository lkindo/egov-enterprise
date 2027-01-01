package nuri.business.domain.survey;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;

@Repository
public interface SurveyResultRepository extends JpaRepository<SurveyResult, Long>, SurveyResultRepositoryCustom {
    long countBySrvyArtclSn(Long srvyArtclSn);

    /** 문항 삭제 차단 판정용(응답이 있는 문항은 지우지 않는다). */
    long countBySrvyQstnSn(Long srvyQstnSn);

    // [V2_14 결속] 설문/문항/항목 삭제 시 응답 선정리용 벌크 삭제(clearAutomatically 생략으로 잠긴 부모 SurveyInfo 유지)
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM SurveyResult r WHERE r.srvySn = :srvySn")
    void deleteBySrvySn(@Param("srvySn") Long srvySn);

    /** 이 설문에 응답이 있는지 — 응답이 모인 뒤에는 문항·선택 항목을 더하지 않는다. */
    boolean existsBySrvySn(Long srvySn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM SurveyResult r WHERE r.srvyQstnSn = :srvyQstnSn")
    void deleteBySrvyQstnSn(@Param("srvyQstnSn") Long srvyQstnSn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM SurveyResult r WHERE r.srvyArtclSn = :srvyArtclSn")
    void deleteBySrvyArtclSn(@Param("srvyArtclSn") Long srvyArtclSn);

    /**
     * 설문(선택)·응답자명 부분일치(선택). 설문을 주지 않으면 관리 목록은 설문 경계를 넘어 조회한다 — 응답 내용에는 신상이 없다.
     * 행과 총건수가 같은 조건을 쓰도록 건수 질의는 이 질의에서 파생시킨다. 검색어는
     * {@link nuri.foundation.core.util.LikePatterns#literal} 로 바꾼 값이다.
     */
    @Query("""
            SELECT r FROM SurveyResult r
            WHERE (:srvySn IS NULL OR r.srvySn = :srvySn)
              AND (:keyword IS NULL OR :keyword = '' OR LOWER(r.rspnsNm) LIKE LOWER(CONCAT('%', :keyword, '%')) ESCAPE '!')
            """)
    Page<SurveyResult> searchResponses(@Param("srvySn") Long srvySn, @Param("keyword") String keyword, Pageable pageable);

    /**
     * 항목별 응답 수 집계.
     *
     * <p>항목마다 개별 집계 메서드를 부르면 항목 수만큼 쿼리가 나간다(N+1).
     * 설문 하나를 한 번의 group by 로 집계한다.
     */
    @Query("""
            SELECT r.srvyArtclSn AS srvyArtclSn, COUNT(r) AS cnt
            FROM SurveyResult r
            WHERE r.srvySn = :srvySn
            GROUP BY r.srvyArtclSn
            """)
    List<ArticleCount> countGroupedByArticle(@Param("srvySn") Long srvySn);

    /** 문항별 응답자 수(한 사람이 여러 항목을 골라도 1명). 복수선택 문항의 비율 분모다. */
    @Query("""
            SELECT r.srvyQstnSn AS srvyQstnSn, COUNT(DISTINCT r.frstRgtrId) AS cnt
            FROM SurveyResult r
            WHERE r.srvySn = :srvySn
            GROUP BY r.srvyQstnSn
            """)
    List<QuestionRespondentCount> countRespondentsGroupedByQuestion(@Param("srvySn") Long srvySn);

    /** {@link #countRespondentsGroupedByQuestion} 전용 투영. */
    interface QuestionRespondentCount {
        Long getSrvyQstnSn();

        long getCnt();
    }

    /** {@link #countGroupedByArticle} 전용 투영. */
    interface ArticleCount {
        Long getSrvyArtclSn();

        long getCnt();
    }

    /**
     * 같은 사용자가 같은 설문에 이미 응답했는지.
     *
     * <p>{@code frstRgtrId} 는 {@code BaseEntity} 의 {@code @CreatedBy} 감사 컬럼이다.
     * 이 테이블에는 응답자 사용자 ID 컬럼이 따로 없어, 제출자 식별자는 사실상 이 감사 컬럼뿐이다.
     */
    boolean existsBySrvySnAndFrstRgtrId(Long srvySn, String frstRgtrId);

    /** 주어진 설문 가운데 이 사용자가 응답한 설문 번호 — 목록 한 페이지의 '응답 완료' 표시를 한 번에 채운다. */
    @Query("select distinct r.srvySn from SurveyResult r where r.frstRgtrId = :loginId and r.srvySn in :srvySns")
    List<Long> findRespondedSurveySns(@Param("loginId") String loginId,
            @Param("srvySns") Collection<Long> srvySns);

    List<SurveyResult> findBySrvySnAndFrstRgtrId(Long srvySn, String frstRgtrId);
}
