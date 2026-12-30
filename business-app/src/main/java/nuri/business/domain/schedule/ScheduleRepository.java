package nuri.business.domain.schedule;

import jakarta.persistence.LockModeType;
import java.time.LocalDateTime;
import java.util.Collection;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import java.util.List;

@Repository
public interface ScheduleRepository extends JpaRepository<Schedule, Long>, ScheduleRepositoryCustom {

    /** 표시 순서 — 시작일, 같은 날은 종일 일정 먼저, 시작 시각, 등록 순. DB 에 맡기면 화면을 열 때마다 순서가 달라질 수 있다. */
    String DISPLAY_ORDER = "ORDER BY s.schdlBgngYmd ASC, CASE WHEN s.schdlBgngHm IS NULL THEN 0 ELSE 1 END ASC, "
            + "s.schdlBgngHm ASC, s.schdlSn ASC";

    /** 최신 시작일 순 — 시작일 없는 일정은 뒤로 보내고, 같은 날은 종일 일정 먼저, 시작 시각 오름차순, 등록번호 내림차순. */
    String DISPLAY_ORDER_DESC = "ORDER BY CASE WHEN s.schdlBgngYmd IS NULL THEN 1 ELSE 0 END ASC, s.schdlBgngYmd DESC, "
            + "CASE WHEN s.schdlBgngHm IS NULL THEN 0 ELSE 1 END ASC, s.schdlBgngHm ASC, s.schdlSn DESC";

    /** 부서 일정 목록 조회 공통 조건(부서 범위·일정명 검색·기간 겹침). */
    String DEPT_SCHEDULE_WHERE = "WHERE (:schdlSeCd IS NULL OR s.schdlSeCd = :schdlSeCd) AND s.schdlDeptId = :deptId "
            + "AND (:searchWrd IS NULL OR :searchWrd = '' OR LOWER(s.schdlNm) LIKE LOWER(CONCAT('%', :searchWrd, '%')) ESCAPE '!') "
            + "AND (:startDate IS NULL OR COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= :startDate) "
            + "AND (:endDate IS NULL OR s.schdlBgngYmd <= :endDate) ";

    /**
     * 캘린더에 보이는 범위 — 내 일정, 우리 부서 일정, 전사 일정, 내가 참석자인 일정. 월별 캘린더와 통합 검색이 함께 쓴다. 상세 화면의 전체 조회
     * 권한 예외는 여기에 없다. 담당자는 로그인 ID, 참석자는 esntlId 라 사용자 행으로 잇는다.
     */
    String PERSONAL_ORGANIZER = "(s.psnSeCd IS NULL OR s.psnSeCd = '1')";
    String CALENDAR_VISIBLE = "((" + PERSONAL_ORGANIZER + " AND s.schdlPicId = :userId) OR (s.schdlSeCd = '1' AND s.schdlDeptId = :deptId) OR s.schdlSeCd = '3' "
            + "OR EXISTS (SELECT 1 FROM ScheduleAttendee a, User u WHERE a.id.schdlSn = s.schdlSn "
            + "  AND a.id.userInsdIdntfr = u.esntlId AND u.userId = :userId)) ";

    /** 통합 검색이 읽는 일정. 반복의 회차는 같은 {@code reptSchdlSn} 을 가지며 한 번짜리는 비어 있다. */
    record SearchRow(Long schdlSn, Long reptSchdlSn, String schdlNm, String schdlSeCd, String schdlBgngYmd, String schdlEndYmd) {
    }

    /**
     * 캘린더에 보이는 일정을 이름으로 찾는다. 끝나지 않은 일정이 가까운 날부터 먼저이고, 지난 일정이 최근 것부터 뒤를 잇는다. 회차를 묶는 일은
     * 부르는 쪽이 한다.
     *
     * @param pattern 소문자로 바꾸고 LIKE 의 특수 글자를 {@code !} 로 이스케이프한 검색식
     * @param today   오늘(yyyyMMdd, 한국 날짜)
     */
    @Query("SELECT new nuri.business.domain.schedule.ScheduleRepository$SearchRow(s.schdlSn, s.reptSchdlSn, s.schdlNm, s.schdlSeCd, "
            + "s.schdlBgngYmd, s.schdlEndYmd) FROM Schedule s WHERE " + CALENDAR_VISIBLE
            // 시작일이 없는 옛 일정은 캘린더에 놓이지 않는다.
            + "AND s.schdlBgngYmd IS NOT NULL AND LOWER(s.schdlNm) LIKE :pattern ESCAPE '!' "
            + "ORDER BY CASE WHEN COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= :today THEN 0 ELSE 1 END ASC, "
            + "CASE WHEN COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= :today THEN s.schdlBgngYmd ELSE '' END ASC, "
            + "s.schdlBgngYmd DESC, s.schdlSn ASC")
    List<SearchRow> searchCalendar(@Param("userId") String userId, @Param("deptId") String deptId,
                                   @Param("pattern") String pattern, @Param("today") String today, Limit limit);

    /** 같은 반복의 회차. 회차는 날짜 순으로 등록하므로 번호 순이 처음의 순서다. */
    List<Schedule> findByReptSchdlSnAndSchdlSnGreaterThanEqualOrderBySchdlSnAsc(Long reptSchdlSn, Long schdlSn);

    /** 함께 바꿀 회차를 번호 순으로 잠그며 읽는다. 같은 트랜잭션에서 먼저 읽어 둔 회차가 없어야 지금 값이 온다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    List<Schedule> findBySchdlSnInOrderBySchdlSnAsc(Collection<Long> schdlSns);

    /** 회차의 번호와 버전, 공유 범위. 잠그기 전에는 이것만 읽는다 — 엔티티로 읽으면 잠근 뒤에도 옛 값이 남는다. */
    record Occurrence(Long schdlSn, Integer version, Long reptSchdlSn, String schdlSeCd) {
        public static Occurrence of(Schedule schedule) {
            return new Occurrence(schedule.getSchdlSn(), schedule.getVersion(), schedule.getReptSchdlSn(), schedule.getSchdlSeCd());
        }
    }

    @Query("SELECT new nuri.business.domain.schedule.ScheduleRepository$Occurrence(s.schdlSn, s.version, s.reptSchdlSn, s.schdlSeCd) "
            + "FROM Schedule s WHERE s.schdlSn IN :schdlSns")
    List<Occurrence> findOccurrences(@Param("schdlSns") Collection<Long> schdlSns);

    /** 잠그기 전에 첨부 번호만 읽는다. */
    @Query("SELECT DISTINCT s.atchFileSn FROM Schedule s WHERE s.schdlSn IN :schdlSns AND s.atchFileSn IS NOT NULL")
    List<Long> findAttachmentsOf(@Param("schdlSns") Collection<Long> schdlSns);

    /** 미리 알림을 보낼 일정. 등록자는 감사 열의 로그인 ID 다. */
    record ReminderCandidate(Long schdlSn, LocalDateTime notiPrnmntDt, String frstRgtrId) {
    }

    @Query("SELECT new nuri.business.domain.schedule.ScheduleRepository$ReminderCandidate(s.schdlSn, s.notiPrnmntDt, s.frstRgtrId) "
            + "FROM Schedule s WHERE s.notiPrnmntDt <= :now AND s.schdlSn > :afterSn ORDER BY s.schdlSn ASC")
    List<ReminderCandidate> findReminderCandidates(@Param("now") LocalDateTime now, @Param("afterSn") Long afterSn,
                                                   Limit limit);

    boolean existsByNotiPrnmntDtLessThanEqual(LocalDateTime now);

    /**
     * 보낼 시각이 읽은 값 그대로일 때만 비운다. 0 이면 그 사이 다른 실행이 보냈거나 일정이 바뀐 것이라 보내지 않는다.
     * 버전과 수정일시는 올리지 않는다 — 열어 둔 수정 화면의 저장이 409 가 되지 않게 한다.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE Schedule s SET s.notiPrnmntDt = NULL WHERE s.schdlSn = :schdlSn AND s.notiPrnmntDt = :notiPrnmntDt")
    int clearReminder(@Param("schdlSn") Long schdlSn, @Param("notiPrnmntDt") LocalDateTime notiPrnmntDt);

    // [개인 축] 내가 담당자인 일정. 담당자는 반드시 맞아야 한다(비면 아무것도 돌려주지 않는다). 검색어(schdlNm 부분일치)는 비어 있으면 무시한다.
    @Query("SELECT s FROM Schedule s WHERE (:schdlSeCd IS NULL OR s.schdlSeCd = :schdlSeCd) AND " + PERSONAL_ORGANIZER + " AND s.schdlPicId = :userId "
            + "AND (:searchWrd IS NULL OR :searchWrd = '' OR LOWER(s.schdlNm) LIKE LOWER(CONCAT('%', :searchWrd, '%')) ESCAPE '!') "
            + DISPLAY_ORDER)
    Page<Schedule> searchSchedules(@Param("schdlSeCd") String schdlSeCd, @Param("userId") String userId,
                                   @Param("searchWrd") String searchWrd, Pageable pageable);

    // [부서 축] 같은 부서(schdlDeptId)의 일정을 함께 본다.
    //   종전에는 '부서 일정' 목록도 s.schdlPicId = 내 loginId 로 걸러 사실상 '내가 만든 일정'만 보였다.
    //   화면명(부서 일정 관리)·스키마(schdlSeCd '1'=부서, schdlDeptId)와 동작이 어긋나 있던 것을 바로잡는다.
    @Query("SELECT s FROM Schedule s " + DEPT_SCHEDULE_WHERE + DISPLAY_ORDER)
    Page<Schedule> searchDeptSchedules(@Param("schdlSeCd") String schdlSeCd, @Param("deptId") String deptId,
                                       @Param("searchWrd") String searchWrd, @Param("startDate") String startDate,
                                       @Param("endDate") String endDate, Pageable pageable);

    @Query("SELECT s FROM Schedule s " + DEPT_SCHEDULE_WHERE + DISPLAY_ORDER_DESC)
    Page<Schedule> searchDeptSchedulesLatestFirst(@Param("schdlSeCd") String schdlSeCd, @Param("deptId") String deptId,
                                                  @Param("searchWrd") String searchWrd, @Param("startDate") String startDate,
                                                  @Param("endDate") String endDate, Pageable pageable);

    // 기간 겹침(overlap) 조건: bgng <= 구간끝 AND end(NULL·기존 빈 문자열이면 bgng) >= 구간시작.
    // '시작 또는 종료가 구간 안'만 보던 기존 조건은 구간을 완전히 감싸는 장기 일정을 누락했다.
    // [범위] 캘린더는 '내 일정 + 우리 부서 일정 + 전사 일정 + 내가 참석자인 일정'을 함께 보여준다. 한 조건으로 거르므로 여러
    //   근거에 걸리는 일정도 한 번만 나온다. 담당자는 로그인 ID, 참석자는 esntlId 라 사용자 행으로 잇는다.
    @Query("SELECT s FROM Schedule s WHERE " + CALENDAR_VISIBLE
            + "AND s.schdlBgngYmd <= CONCAT(:yearMonth, '31') AND COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= CONCAT(:yearMonth, '01') "
            + DISPLAY_ORDER)
    List<Schedule> findMonthlySchedules(@Param("userId") String userId, @Param("deptId") String deptId,
                                        @Param("yearMonth") String yearMonth);

    // 기간 겹침 + 캘린더 공개 범위(내 일정 + 현재 소속 부서 공유 '1' + 전사 '3' + 내가 참석자, findMonthlySchedules 와 동일).
    // 단일 SQL 스냅샷에서 사용자 소속(u.ognzId)을 함께 읽고 Java 의 String.isBlank() 로 공백·미배정 폴백(:defaultDeptId)을 판정한다.
    @Query("SELECT s, u.ognzId, CASE WHEN EXISTS (SELECT 1 FROM ScheduleAttendee a WHERE a.id.schdlSn = s.schdlSn "
            + "AND a.id.userInsdIdntfr = u.esntlId) THEN TRUE ELSE FALSE END FROM Schedule s LEFT JOIN User u ON (:userId IS NOT NULL AND u.userId = :userId) "
            + "WHERE ("
            + "(:userId IS NOT NULL AND " + PERSONAL_ORGANIZER + " AND s.schdlPicId = :userId) "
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
            + "OR s.schdlSeCd = '3' "
            + "OR EXISTS (SELECT 1 FROM ScheduleAttendee a WHERE a.id.schdlSn = s.schdlSn AND a.id.userInsdIdntfr = u.esntlId)) "
            + "AND s.schdlBgngYmd <= :endDate AND COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= :startDate "
            + DISPLAY_ORDER)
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
                    if (!s.isOfficial() && normalizedUserId != null && normalizedUserId.equals(s.getSchdlPicId())) {
                        return true;
                    }
                    if ("3".equals(s.getSchdlSeCd()) || Boolean.TRUE.equals(row[2])) {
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

    @Query("SELECT s FROM Schedule s WHERE (:schdlSeCd IS NULL OR s.schdlSeCd = :schdlSeCd) AND " + PERSONAL_ORGANIZER + " AND s.schdlPicId = :ownerId AND s.schdlBgngYmd <= :endDate AND COALESCE(NULLIF(s.schdlEndYmd, ''), s.schdlBgngYmd) >= :startDate "
            + DISPLAY_ORDER)
    List<Schedule> findSchedulesByDateRange(@Param("schdlSeCd") String schdlSeCd, @Param("ownerId") String ownerId, @Param("startDate") String startDate, @Param("endDate") String endDate);
}
