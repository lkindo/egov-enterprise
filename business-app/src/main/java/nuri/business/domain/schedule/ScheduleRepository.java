package nuri.business.domain.schedule;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import java.util.List;

@Repository
public interface ScheduleRepository extends JpaRepository<Schedule, Long> {
    // [개인 축] 내가 담당자인 일정. 담당자는 반드시 맞아야 한다(비면 아무것도 돌려주지 않는다). 검색어(schdlNm 부분일치)는 비어 있으면 무시한다.
    @Query("SELECT s FROM Schedule s WHERE (:schdlSeCd IS NULL OR s.schdlSeCd = :schdlSeCd) AND s.schdlPicId = :userId "
            + "AND (:searchWrd IS NULL OR :searchWrd = '' OR LOWER(s.schdlNm) LIKE LOWER(CONCAT('%', :searchWrd, '%')) ESCAPE '!') "
            + "ORDER BY s.schdlBgngYmd ASC, s.schdlSn ASC")
    Page<Schedule> searchSchedules(@Param("schdlSeCd") String schdlSeCd, @Param("userId") String userId,
                                   @Param("searchWrd") String searchWrd, Pageable pageable);

    // [부서 축] 같은 부서(schdlDeptId)의 일정을 함께 본다.
    //   종전에는 '부서 일정' 목록도 s.schdlPicId = 내 loginId 로 걸러 사실상 '내가 만든 일정'만 보였다.
    //   화면명(부서 일정 관리)·스키마(schdlSeCd '1'=부서, schdlDeptId)와 동작이 어긋나 있던 것을 바로잡는다.
    @Query("SELECT s FROM Schedule s WHERE (:schdlSeCd IS NULL OR s.schdlSeCd = :schdlSeCd) AND s.schdlDeptId = :deptId "
            + "AND (:searchWrd IS NULL OR :searchWrd = '' OR LOWER(s.schdlNm) LIKE LOWER(CONCAT('%', :searchWrd, '%')) ESCAPE '!') "
            + "ORDER BY s.schdlBgngYmd ASC, s.schdlSn ASC")
    Page<Schedule> searchDeptSchedules(@Param("schdlSeCd") String schdlSeCd, @Param("deptId") String deptId,
                                       @Param("searchWrd") String searchWrd, Pageable pageable);

    // 기간 겹침(overlap) 조건: bgng <= 구간끝 AND end(NULL·기존 빈 문자열이면 bgng) >= 구간시작.
    // '시작 또는 종료가 구간 안'만 보던 기존 조건은 구간을 완전히 감싸는 장기 일정을 누락했다.
    // [범위] 캘린더는 '내 일정 + 우리 부서 일정 + 전사 일정'을 함께 보여준다. 내가 담당자인 건, 부서 구분('1')이며
    //   내 부서인 건, 전사 구분('3', V2_152)인 건을 합집합으로 조회한다.
    @Query("SELECT s FROM Schedule s WHERE (s.schdlPicId = :userId OR (s.schdlSeCd = '1' AND s.schdlDeptId = :deptId) OR s.schdlSeCd = '3') "
            + "AND s.schdlBgngYmd <= CONCAT(:yearMonth, '31') AND COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= CONCAT(:yearMonth, '01') "
            // [2026-09-26 DIP C7] 같은 날 일정의 표시 순서를 DB 에 맡기지 않는다 — 시작일, 등록 순.
            + "ORDER BY s.schdlBgngYmd ASC, s.schdlSn ASC")
    List<Schedule> findMonthlySchedules(@Param("userId") String userId, @Param("deptId") String deptId,
                                        @Param("yearMonth") String yearMonth);

    // 기간 겹침 + 캘린더 3단계 공개 범위(내 일정 + 현재 소속 부서 공유 '1' + 전사 '3', findMonthlySchedules 와 동일).
    // 단일 SQL 스냅샷에서 사용자 소속(u.ognzId)을 함께 읽고 Java 의 String.isBlank() 로 공백·미배정 폴백(:defaultDeptId)을 판정한다.
    @Query("SELECT s, u.ognzId FROM Schedule s LEFT JOIN User u ON (:userId IS NOT NULL AND u.userId = :userId) "
            + "WHERE ("
            + "(:userId IS NOT NULL AND s.schdlPicId = :userId) "
            + "OR (s.schdlSeCd = '1' AND ("
            + "  (s.schdlDeptId = :defaultDeptId AND ("
            + "    u.ognzId IS NULL "
            + "    OR NULLIF(TRIM(u.ognzId), '') IS NULL "
            + "    OR u.ognzId = :defaultDeptId "
            + "    OR (LOWER(u.ognzId) = UPPER(u.ognzId)"
            + "      AND u.ognzId NOT LIKE '%0%' AND u.ognzId NOT LIKE '%1%' AND u.ognzId NOT LIKE '%2%'"
            + "      AND u.ognzId NOT LIKE '%3%' AND u.ognzId NOT LIKE '%4%' AND u.ognzId NOT LIKE '%5%'"
            + "      AND u.ognzId NOT LIKE '%6%' AND u.ognzId NOT LIKE '%7%' AND u.ognzId NOT LIKE '%8%'"
            + "      AND u.ognzId NOT LIKE '%9%')"
            + "  )) "
            + "  OR (u.ognzId IS NOT NULL AND NULLIF(u.ognzId, '') IS NOT NULL AND s.schdlDeptId = u.ognzId)"
            + ")) "
            + "OR s.schdlSeCd = '3') "
            + "AND s.schdlBgngYmd <= :endDate AND COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= :startDate "
            + "ORDER BY s.schdlBgngYmd ASC, s.schdlSn ASC")
    List<Object[]> findVisibleScheduleSnapshotsByDateRange(@Param("userId") String userId,
                                                           @Param("defaultDeptId") String defaultDeptId,
                                                           @Param("startDate") String startDate,
                                                           @Param("endDate") String endDate);

    default List<Schedule> findVisibleSchedulesByDateRange(String userId, String defaultDeptId,
                                                           String startDate, String endDate) {
        String normalizedUserId = (userId != null && !userId.isBlank()) ? userId : null;
        return findVisibleScheduleSnapshotsByDateRange(normalizedUserId, defaultDeptId, startDate, endDate).stream()
                .filter(row -> {
                    Schedule s = (Schedule) row[0];
                    if (normalizedUserId != null && normalizedUserId.equals(s.getSchdlPicId())) {
                        return true;
                    }
                    if ("3".equals(s.getSchdlSeCd())) {
                        return true;
                    }
                    if (!"1".equals(s.getSchdlSeCd())) {
                        return false;
                    }
                    String snapshotDeptId = (String) row[1];
                    String effectiveDeptId = (snapshotDeptId != null && !snapshotDeptId.isBlank())
                            ? snapshotDeptId
                            : defaultDeptId;
                    return java.util.Objects.equals(s.getSchdlDeptId(), effectiveDeptId);
                })
                .map(row -> (Schedule) row[0])
                .toList();
    }

    @Query("SELECT s FROM Schedule s WHERE (:schdlSeCd IS NULL OR s.schdlSeCd = :schdlSeCd) AND s.schdlPicId = :ownerId AND s.schdlBgngYmd <= :endDate AND COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= :startDate "
            + "ORDER BY s.schdlBgngYmd ASC, s.schdlSn ASC")
    List<Schedule> findSchedulesByDateRange(@Param("schdlSeCd") String schdlSeCd, @Param("ownerId") String ownerId, @Param("startDate") String startDate, @Param("endDate") String endDate);
}
