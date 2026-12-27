package nuri.business.domain.code;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import nuri.business.domain.code.InstitutionCodeRecptnLog.InstitutionCodeRecptnLogId;

public interface InstitutionCodeRecptnLogRepository
        extends JpaRepository<InstitutionCodeRecptnLog, InstitutionCodeRecptnLogId> {
    /**
     * 기관명·식별 코드 양쪽 모두 대소문자 무시 부분 일치와 처리 상태 필터를 적용한다.
     * {@code procSe='0'}(대기)은 완료({@code '1'})가 아닌 모든 행(NULL·빈 값 포함)과 일치한다.
     */
    @Query("""
            SELECT l FROM InstitutionCodeRecptnLog l
            WHERE (:keywordPattern IS NULL
                   OR LOWER(l.allInstNm) LIKE :keywordPattern ESCAPE '!'
                   OR LOWER(l.id.instCd) LIKE :keywordPattern ESCAPE '!')
              AND (:procSe IS NULL
                   OR (:procSe = '1' AND l.procSe = '1')
                   OR (:procSe = '0' AND (l.procSe IS NULL OR l.procSe <> '1')))
            """)
    Page<InstitutionCodeRecptnLog> searchReceptions(
            @Param("keywordPattern") String keywordPattern,
            @Param("procSe") String procSe,
            Pageable pageable);

    /** 수신 처리를 같은 행에서 직렬화한다 — 두 관리자가 같은 건을 처리해도 처음 처리한 사람·시각이 남는다. */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT l FROM InstitutionCodeRecptnLog l WHERE l.id = :id")
    java.util.Optional<InstitutionCodeRecptnLog> findByIdForUpdate(
            @Param("id") InstitutionCodeRecptnLogId id);
}
