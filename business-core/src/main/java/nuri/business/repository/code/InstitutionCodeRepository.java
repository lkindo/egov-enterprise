package nuri.business.repository.code;

import java.util.Locale;
import nuri.business.domain.code.InstitutionCode;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface InstitutionCodeRepository extends JpaRepository<InstitutionCode, String> {
    /**
     * 기관명·식별 코드 양쪽 모두 대소문자 무시 부분 일치와 폐지 여부 필터를 적용한다.
     * 파생 메서드명의 {@code IgnoreCase} 는 마지막 절에만 걸리므로 명시 JPQL 로 두 열에 모두 적용한다.
     */
    @Query("""
            SELECT i FROM InstitutionCode i
            WHERE (:keywordPattern IS NULL
                   OR LOWER(i.allInstNm) LIKE :keywordPattern ESCAPE '!'
                   OR LOWER(i.instCd) LIKE :keywordPattern ESCAPE '!')
              AND (:ablYn IS NULL OR i.ablYn = :ablYn)
            """)
    Page<InstitutionCode> searchByFilter(
            @Param("keywordPattern") String keywordPattern,
            @Param("ablYn") String ablYn,
            Pageable pageable);

    default Page<InstitutionCode> searchInstitutionCodes(String searchKeyword, String ablYn, Pageable pageable) {
        String trimmed = (searchKeyword == null || searchKeyword.isBlank()) ? null : searchKeyword.trim();
        String pattern = trimmed == null
                ? null
                : "%" + trimmed.toLowerCase(Locale.ROOT).replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
        return searchByFilter(pattern, ablYn, pageable);
    }
}
