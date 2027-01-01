package nuri.business.domain.deptjob;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

/**
 * 부서업무함 저장소. 검색어({@code keyword})는 {@link nuri.foundation.core.util.LikePatterns#literal} 로 바꾼 값이다.
 */
@Repository
public interface DeptJobBoxRepository extends JpaRepository<DeptJobBox, Long> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT d FROM DeptJobBox d WHERE d.deptTaskBoxSn = :deptTaskBoxSn")
    Optional<DeptJobBox> findByIdForUpdate(@Param("deptTaskBoxSn") Long deptTaskBoxSn);

    /** 선검사 단계에서 엔티티를 L1 캐시에 올리지 않고 업무함 존재 여부와 소속 부서 ID 만 조회한다. */
    @Query("SELECT d.deptId FROM DeptJobBox d WHERE d.deptTaskBoxSn = :deptTaskBoxSn")
    List<String> findDeptIdByBoxSn(@Param("deptTaskBoxSn") Long deptTaskBoxSn);

    @Query("SELECT d FROM DeptJobBox d WHERE d.deptId = :deptId ORDER BY d.sortOrdr ASC, d.deptTaskBoxSn ASC")
    Page<DeptJobBox> findByDeptId(@Param("deptId") String deptId, Pageable pageable);

    @Query("SELECT d FROM DeptJobBox d WHERE d.deptId = :deptId " +
            "AND (:keyword IS NULL OR :keyword = '' OR LOWER(d.deptTaskBoxNm) LIKE LOWER(CONCAT('%', :keyword, '%')) ESCAPE '!') " +
            "ORDER BY d.sortOrdr ASC, d.deptTaskBoxSn ASC")
    Page<DeptJobBox> findByDeptIdAndKeyword(@Param("deptId") String deptId,
            @Param("keyword") String keyword, Pageable pageable);

    @Query("SELECT d, u.ognzId FROM DeptJobBox d JOIN User u ON u.esntlId = :esntlId " +
            "WHERE d.deptTaskBoxSn = :deptTaskBoxSn " +
            "AND NULLIF(u.ognzId, '') IS NOT NULL " +
            "AND d.deptId = u.ognzId")
    List<Object[]> findSameDeptByIdAndUser(@Param("deptTaskBoxSn") Long deptTaskBoxSn,
            @Param("esntlId") String esntlId);

    default Optional<DeptJobBox> findAccessibleByIdAndUser(Long deptTaskBoxSn, String esntlId) {
        if (deptTaskBoxSn == null || esntlId == null || esntlId.isBlank()) {
            return Optional.empty();
        }
        return findSameDeptByIdAndUser(deptTaskBoxSn, esntlId).stream()
                .filter(row -> {
                    String deptId = (String) row[1];
                    return deptId != null && !deptId.isBlank();
                })
                .map(row -> (DeptJobBox) row[0])
                .findFirst();
    }

    @Query("SELECT u.ognzId FROM User u WHERE u.esntlId = :esntlId AND NULLIF(u.ognzId, '') IS NOT NULL")
    Optional<String> findUserDeptId(@Param("esntlId") String esntlId);

    @Query("SELECT d FROM DeptJobBox d " +
            "WHERE d.deptId = :deptId " +
            "AND EXISTS (" +
            "  SELECT 1 FROM User u " +
            "  WHERE u.esntlId = :esntlId " +
            "    AND NULLIF(u.ognzId, '') IS NOT NULL " +
            "    AND u.ognzId = :deptId" +
            ") " +
            "AND (:keyword IS NULL OR :keyword = '' OR LOWER(d.deptTaskBoxNm) LIKE LOWER(CONCAT('%', :keyword, '%')) ESCAPE '!') " +
            "ORDER BY d.sortOrdr ASC, d.deptTaskBoxSn ASC")
    Page<DeptJobBox> findSameDeptByUserAndDeptIdAndKeyword(@Param("esntlId") String esntlId,
            @Param("deptId") String deptId, @Param("keyword") String keyword, Pageable pageable);

    default Page<DeptJobBox> findAccessibleByUserAndKeyword(String esntlId, String keyword, Pageable pageable) {
        if (esntlId == null || esntlId.isBlank()) {
            return Page.empty(pageable);
        }
        String deptId = findUserDeptId(esntlId).orElse(null);
        if (deptId == null || deptId.isBlank()) {
            return Page.empty(pageable);
        }
        return findSameDeptByUserAndDeptIdAndKeyword(esntlId, deptId, keyword, pageable);
    }

    @Query("SELECT d FROM DeptJobBox d " +
            "WHERE d.deptId = :deptId " +
            "AND EXISTS (" +
            "  SELECT 1 FROM User u " +
            "  WHERE u.esntlId = :esntlId " +
            "    AND NULLIF(u.ognzId, '') IS NOT NULL " +
            "    AND u.ognzId = :deptId" +
            ") " +
            "ORDER BY d.sortOrdr ASC, d.deptTaskBoxSn ASC")
    Page<DeptJobBox> findSameDeptByUserAndDeptId(@Param("esntlId") String esntlId,
            @Param("deptId") String deptId, Pageable pageable);

    default Page<DeptJobBox> findAccessibleByUserAndDeptId(String esntlId, String deptId, Pageable pageable) {
        if (esntlId == null || esntlId.isBlank() || deptId == null || deptId.isBlank()) {
            return Page.empty(pageable);
        }
        return findSameDeptByUserAndDeptId(esntlId, deptId, pageable);
    }

    @Query("SELECT d FROM DeptJobBox d WHERE d.deptId = :deptId ORDER BY d.sortOrdr ASC, d.deptTaskBoxSn ASC")
    List<DeptJobBox> findByDeptId(@Param("deptId") String deptId);

    long countByDeptId(String deptId);

    @Query("SELECT d FROM DeptJobBox d WHERE " +
            "(:keyword IS NULL OR :keyword = '' OR LOWER(d.deptTaskBoxNm) LIKE LOWER(CONCAT('%', :keyword, '%')) ESCAPE '!') " +
            "ORDER BY d.sortOrdr ASC, d.deptTaskBoxSn ASC")
    Page<DeptJobBox> findByKeyword(@Param("keyword") String keyword, Pageable pageable);
}
