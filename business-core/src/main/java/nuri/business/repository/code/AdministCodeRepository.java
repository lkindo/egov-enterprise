package nuri.business.repository.code;

import nuri.business.domain.code.AdministCode;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface AdministCodeRepository extends JpaRepository<AdministCode, String>, AdministCodeRepositoryCustom {
    Page<AdministCode> findByAdmdstZoneNmContaining(String admdstZoneNm, Pageable pageable);

    /**
     * 행정구역명 또는 식별 코드 대소문자 무시 부분 일치와 구분·사용 여부 필터를 함께 적용한다.
     * 와일드카드 문자는 호출부에서 {@code !} 로 이스케이프해 전달한다.
     */
    @Query("""
            SELECT a FROM AdministCode a
            WHERE (:keywordPattern IS NULL
                   OR LOWER(a.admdstZoneNm) LIKE :keywordPattern ESCAPE '!'
                   OR LOWER(a.admdstCd) LIKE :keywordPattern ESCAPE '!')
              AND (:admdstSeCd IS NULL OR a.admdstSeCd = :admdstSeCd)
              AND (:useYn IS NULL OR a.useYn = :useYn)
            """)
    Page<AdministCode> searchAdministCodes(
            @Param("keywordPattern") String keywordPattern,
            @Param("admdstSeCd") String admdstSeCd,
            @Param("useYn") String useYn,
            Pageable pageable);

    /**
     * 이 코드를 상위로 두는 하위 코드 수.
     *
     * <p>V2_102 의 자기참조 FK 도 부모 삭제를 막지만, 서비스에서 먼저 검사해
     * 참조 중인 하위 코드 수와 함께 RESOURCE_IN_USE 를 반환한다.
     */
    long countByUpAdmdstCd(String upAdmdstCd);
}
