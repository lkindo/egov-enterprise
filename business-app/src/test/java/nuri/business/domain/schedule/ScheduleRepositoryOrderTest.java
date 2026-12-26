package nuri.business.domain.schedule;

import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import nuri.business.domain.config.JpaConfig;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.audit.LoginUserAuditorAware;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 달력 일정 조회의 표시 순서를 고정한다(2026-09-26 DIP C7).
 *
 * <p>월·기간 조회 쿼리에 ORDER BY 가 없어 같은 날 일정의 순서를 DB 가 정했다 — 화면을 열 때마다 순서가 바뀔 수
 * 있었다. 시작일 순, 같으면 등록 순으로 읽는다.
 */
@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("ScheduleRepository 표시 순서")
class ScheduleRepositoryOrderTest {

    @TestConfiguration
    static class TestConfig {
        @Bean
        public JPAQueryFactory jpaQueryFactory(EntityManager em) {
            return new JPAQueryFactory(em);
        }
    }

    @Autowired
    private ScheduleRepository scheduleRepository;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private EntityManager entityManager;

    private User saveUser(String esntlId, String userId, String deptId) {
        return userRepository.saveAndFlush(User.builder()
                .esntlId(esntlId)
                .userId(userId)
                .pswd("x")
                .userNm(userId)
                .ognzId(deptId)
                .build());
    }

    private Schedule save(String name, String beginYmd) {
        return scheduleRepository.save(Schedule.builder()
                .schdlNm(name)
                .schdlSeCd("2")
                .schdlBgngYmd(beginYmd)
                .schdlEndYmd(beginYmd)
                .schdlPicId("USER_A")
                .schdlDeptId("DEPT_A")
                .build());
    }

    @Test
    @DisplayName("월·기간 조회는 시작일 순, 같은 날은 등록 순으로 돌려준다")
    void monthlyAndRangeQueriesOrderByBeginDateThenRegistration() {
        saveUser("ESNTL_A", "USER_A", "DEPT_A");
        // 등록 순서를 표시 순서와 일부러 다르게 둔다: 늦은 날짜를 먼저 등록한다.
        save("셋째 — 10일", "20260910");
        save("첫째 — 5일 먼저 등록", "20260905");
        save("둘째 — 5일 나중 등록", "20260905");

        List<String> monthly = scheduleRepository.findMonthlySchedules("USER_A", "DEPT_A", "202609")
                .stream().map(Schedule::getSchdlNm).toList();
        List<String> range = scheduleRepository.findVisibleSchedulesByDateRange("USER_A", "ORGNZT_0000000000000", "20260901", "20260930")
                .stream().map(Schedule::getSchdlNm).toList();
        List<String> ownerRange = scheduleRepository.findSchedulesByDateRange(null, "USER_A", "20260901", "20260930")
                .stream().map(Schedule::getSchdlNm).toList();

        List<String> expected = List.of("첫째 — 5일 먼저 등록", "둘째 — 5일 나중 등록", "셋째 — 10일");
        assertThat(monthly).containsExactlyElementsOf(expected);
        assertThat(range).containsExactlyElementsOf(expected);
        assertThat(ownerRange).containsExactlyElementsOf(expected);
    }

    @Test
    @DisplayName("🔐 이름 검색은 월별 캘린더와 같은 범위만 찾고, 끝나지 않은 일정이 가까운 날부터 먼저다")
    void calendarSearchUsesTheMonthlyScopeAndPutsUpcomingFirst() {
        saveUser("ESNTL_A", "USER_A", "DEPT_A");
        saveUser("ESNTL_B", "USER_B", "DEPT_B");
        save("회의 — 지난 지 오래", "20260905");
        save("회의 — 얼마 전", "20260910");
        save("회의 — 다음 달", "20261015");
        save("회의 — 이번 주", "20260922");
        save("다른 일정", "20260923");
        for (String scope : List.of("1", "2", "3")) {
            scheduleRepository.save(Schedule.builder().schdlNm("회의 — 남의 " + scope).schdlSeCd(scope)
                    .schdlBgngYmd("20260930").schdlEndYmd("").schdlPicId("USER_B").schdlDeptId("DEPT_B").build());
        }
        scheduleRepository.save(Schedule.builder().schdlNm("회의 — 시작일이 없는 옛 전사 일정").schdlSeCd("3").schdlPicId("USER_A").build());
        Schedule invited = scheduleRepository.saveAndFlush(Schedule.builder().schdlNm("회의 — 초대받은 개인 일정").schdlSeCd("2")
                .schdlBgngYmd("20260925").schdlEndYmd("20260925").schdlPicId("USER_B").schdlDeptId("DEPT_B").build());
        entityManager.persist(ScheduleAttendee.invite(invited.getSchdlSn(), "ESNTL_A"));
        entityManager.flush();

        List<String> found = search("USER_A", "DEPT_A", "%회의%");

        assertThat(found).containsExactly("회의 — 이번 주", "회의 — 초대받은 개인 일정", "회의 — 남의 3", "회의 — 다음 달",
                "회의 — 얼마 전", "회의 — 지난 지 오래");
        assertThat(found).as("월별 캘린더가 보여 주는 것과 같다").containsExactlyInAnyOrderElementsOf(
                java.util.stream.Stream.of("202609", "202610")
                        .flatMap(month -> scheduleRepository.findMonthlySchedules("USER_A", "DEPT_A", month).stream())
                        .map(Schedule::getSchdlNm).filter(name -> name.startsWith("회의")).toList());
        assertThat(search("USER_A", "DEPT_A", "%회의!%%")).as("검색어의 % 는 글자 그대로 찾는다").isEmpty();
    }

    private List<String> search(String userId, String deptId, String pattern) {
        return scheduleRepository.searchCalendar(userId, deptId, pattern, "20260920", org.springframework.data.domain.Limit.of(50))
                .stream().map(ScheduleRepository.SearchRow::schdlNm).toList();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @DisplayName("NULL·빈 종료일은 월·두 기간 조회에서 시작일 하루로 판정한다")
    void absentEndDatesRemainVisibleOnlyOnTheirStartDay(String endDate) {
        saveUser("ESNTL_A", "USER_A", "DEPT_A");
        Schedule day = scheduleRepository.saveAndFlush(Schedule.builder().schdlNm("하루 일정")
                .schdlSeCd("2").schdlBgngYmd("20261015").schdlEndYmd(endDate)
                .schdlPicId("USER_A").schdlDeptId("DEPT_A").build());

        assertThat(scheduleRepository.findMonthlySchedules("USER_A", "DEPT_A", "202610"))
                .extracting(Schedule::getSchdlSn).containsExactly(day.getSchdlSn());
        assertThat(scheduleRepository.findVisibleSchedulesByDateRange("USER_A", "ORGNZT_0000000000000", "20261015", "20261015"))
                .extracting(Schedule::getSchdlSn).containsExactly(day.getSchdlSn());
        assertThat(scheduleRepository.findSchedulesByDateRange("2", "USER_A", "20261015", "20261015"))
                .extracting(Schedule::getSchdlSn).containsExactly(day.getSchdlSn());
        assertThat(scheduleRepository.findVisibleSchedulesByDateRange("USER_A", "ORGNZT_0000000000000", "20261014", "20261014")).isEmpty();
        assertThat(scheduleRepository.findSchedulesByDateRange(null, "USER_A", "20261016", "20261016")).isEmpty();
        assertThat(scheduleRepository.findMonthlySchedules("USER_A", "DEPT_A", "202609")).isEmpty();
        assertThat(scheduleRepository.findMonthlySchedules("USER_A", "DEPT_A", "202611")).isEmpty();
        assertThat(day.getSchdlEndYmd()).as("read compatibility must not rewrite an existing value")
                .isEqualTo(endDate);
    }

    @Test
    @DisplayName("빈 종료일 읽기 호환도 본인·부서 공유·전사 범위를 유지하고 타인 개인·타 부서 공유를 노출하지 않는다")
    void emptyEndDateQueriesPreserveOwnerAndDepartmentScope() {
        User userA = saveUser("ESNTL_A", "USER_A", "DEPT_A");
        saveUser("ESNTL_NULL", "USER_NULL", null);
        saveUser("ESNTL_EMPTY", "USER_EMPTY", "");
        saveUser("ESNTL_BLANK", "USER_BLANK", "   ");
        saveUser("ESNTL_TAB", "USER_TAB", "\t");
        saveUser("ESNTL_VTAB", "USER_VTAB", "\u000B");
        saveUser("ESNTL_FF", "USER_FF", "\u000C");
        saveUser("ESNTL_EMSPACE", "USER_EMSPACE", "\u2003");
        saveUser("ESNTL_IDEO", "USER_IDEO", "\u3000");
        saveUser("ESNTL_PADDED", "USER_PADDED", " DEPT_A ");
        saveUser("ESNTL_NUM", "USER_NUM", "123");

        Schedule own = saveScopeFixture("내 개인 일정", "USER_A", "DEPT_A", "2");
        Schedule shared = saveScopeFixture("같은 부서 공유", "USER_B", "DEPT_A", "1");
        Schedule paddedShared = saveScopeFixture("여백 부서 공유", "USER_B", " DEPT_A ", "1");
        saveScopeFixture("전각공백 부서 공유", "USER_B", "\u3000", "1");
        Schedule defaultShared = saveScopeFixture("기본조직 공유", "USER_C", "ORGNZT_0000000000000", "1");
        Schedule numShared = saveScopeFixture("숫자조직 공유", "USER_C", "123", "1");
        Schedule deptBShared = saveScopeFixture("B부서 공유", "USER_C", "DEPT_B", "1");
        Schedule companyWide = saveScopeFixture("전사 일정", "USER_C", "DEPT_B", "3");
        saveScopeFixture("같은 부서 타인 개인", "USER_B", "DEPT_A", "2");
        scheduleRepository.flush();
        entityManager.clear();

        assertThat(scheduleRepository.findMonthlySchedules("USER_A", "DEPT_A", "202610"))
                .extracting(Schedule::getSchdlSn).containsExactly(own.getSchdlSn(), shared.getSchdlSn(), companyWide.getSchdlSn());
        assertThat(scheduleRepository.findVisibleScheduleSnapshotsByDateRange("USER_A", "ORGNZT_0000000000000", "20261001", "20261031"))
                .extracting(row -> ((Schedule) row[0]).getSchdlSn())
                .doesNotContain(defaultShared.getSchdlSn());
        assertThat(scheduleRepository.findVisibleSchedulesByDateRange("USER_A", "ORGNZT_0000000000000", "20261001", "20261031"))
                .extracting(Schedule::getSchdlSn).containsExactly(own.getSchdlSn(), shared.getSchdlSn(), companyWide.getSchdlSn());
        assertThat(scheduleRepository.findVisibleSchedulesByDateRange("USER_PADDED", "ORGNZT_0000000000000", "20261001", "20261031"))
                .extracting(Schedule::getSchdlSn).containsExactly(paddedShared.getSchdlSn(), companyWide.getSchdlSn());
        assertThat(scheduleRepository.findMonthlySchedules("USER_NUM", "123", "202610"))
                .extracting(Schedule::getSchdlSn).containsExactly(numShared.getSchdlSn(), companyWide.getSchdlSn());
        assertThat(scheduleRepository.findVisibleScheduleSnapshotsByDateRange("USER_NUM", "ORGNZT_0000000000000", "20261001", "20261031"))
                .extracting(row -> ((Schedule) row[0]).getSchdlSn())
                .doesNotContain(defaultShared.getSchdlSn());
        assertThat(scheduleRepository.findVisibleSchedulesByDateRange("USER_NUM", "ORGNZT_0000000000000", "20261001", "20261031"))
                .extracting(Schedule::getSchdlSn).containsExactly(numShared.getSchdlSn(), companyWide.getSchdlSn());

        for (String unassignedId : List.of(
                "USER_NULL", "USER_EMPTY", "USER_BLANK", "USER_TAB",
                "USER_VTAB", "USER_FF", "USER_EMSPACE", "USER_IDEO", "USER_MISSING")) {
            assertThat(scheduleRepository.findVisibleSchedulesByDateRange(unassignedId, "ORGNZT_0000000000000", "20261001", "20261031"))
                    .extracting(Schedule::getSchdlSn).containsExactly(defaultShared.getSchdlSn(), companyWide.getSchdlSn());
        }
        assertThat(scheduleRepository.findVisibleSchedulesByDateRange(null, "ORGNZT_0000000000000", "20261001", "20261031"))
                .extracting(Schedule::getSchdlSn).containsExactly(defaultShared.getSchdlSn(), companyWide.getSchdlSn());

        userRepository.saveAndFlush(User.builder()
                .esntlId(userA.getEsntlId()).userId("USER_A").pswd("x").userNm("USER_A").ognzId("DEPT_B").build());
        entityManager.clear();
        assertThat(scheduleRepository.findVisibleSchedulesByDateRange("USER_A", "ORGNZT_0000000000000", "20261001", "20261031"))
                .extracting(Schedule::getSchdlSn).containsExactly(own.getSchdlSn(), deptBShared.getSchdlSn(), companyWide.getSchdlSn());

        assertThat(scheduleRepository.findSchedulesByDateRange("2", "USER_A", "20261001", "20261031"))
                .extracting(Schedule::getSchdlSn).containsExactly(own.getSchdlSn());
        assertThat(scheduleRepository.findSchedulesByDateRange("1", "USER_A", "20261001", "20261031"))
                .isEmpty();
    }

    private Schedule saveScopeFixture(String name, String owner, String department, String scope) {
        return scheduleRepository.save(Schedule.builder().schdlNm(name).schdlSeCd(scope)
                .schdlBgngYmd("20261015").schdlEndYmd("").schdlPicId(owner).schdlDeptId(department).build());
    }

    @Test
    @DisplayName("부서 일정 페이지는 날짜·일련번호 순이며 부서·구분·검색 범위를 유지한다")
    void departmentPagesHaveStableOrderAndPreserveScope() {
        scheduleRepository.save(Schedule.builder().schdlNm("회의 - 다른 부서")
                .schdlSeCd("1").schdlDeptId("DEPT_B").schdlBgngYmd("20260801").build());
        save("회의 - 개인 일정", "20260801");
        scheduleRepository.save(Schedule.builder().schdlNm("검색 범위 밖")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260801").build());
        Schedule later = scheduleRepository.save(Schedule.builder().schdlNm("회의 - 늦은 날짜")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260910").build());
        Schedule first = scheduleRepository.save(Schedule.builder().schdlNm("회의 - 같은 날 먼저")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260905").build());
        Schedule second = scheduleRepository.save(Schedule.builder().schdlNm("회의 - 같은 날 나중")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260905").build());
        scheduleRepository.flush();

        var page1 = scheduleRepository.searchDeptSchedules("1", "DEPT_A", "회의", null, null, PageRequest.of(0, 2));
        var page2 = scheduleRepository.searchDeptSchedules("1", "DEPT_A", "회의", null, null, PageRequest.of(1, 2));

        assertThat(page1.getTotalElements()).isEqualTo(3);
        assertThat(page1.getContent()).extracting(Schedule::getSchdlSn)
                .containsExactly(first.getSchdlSn(), second.getSchdlSn());
        assertThat(page2.getContent()).extracting(Schedule::getSchdlSn).containsExactly(later.getSchdlSn());
    }

    @Test
    @DisplayName("부서 일정 최신순 정렬(종일 우선)과 기간 겹침 필터(빈 종료일·장기 일정 포함)가 정확히 동작한다")
    void departmentLatestFirstAndDateRangeOverlap() {
        Schedule allDayEarly = scheduleRepository.save(Schedule.builder().schdlNm("이른 종일")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260901").schdlEndYmd("").build());
        Schedule longSpan = scheduleRepository.save(Schedule.builder().schdlNm("장기 회의")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260825").schdlEndYmd("20260920").build());
        Schedule sameDayTimedEntity = Schedule.builder().schdlNm("늦은 날 오전")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260910").schdlEndYmd("20260910").build();
        sameDayTimedEntity.changeTimes("0900", "1000");
        Schedule sameDayTimed = scheduleRepository.save(sameDayTimedEntity);
        Schedule sameDayAllDay = scheduleRepository.save(Schedule.builder().schdlNm("늦은 날 종일")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20260910").schdlEndYmd(null).build());
        scheduleRepository.save(Schedule.builder().schdlNm("범위 밖 일정")
                .schdlSeCd("1").schdlDeptId("DEPT_A").schdlBgngYmd("20261001").schdlEndYmd("20261005").build());
        scheduleRepository.flush();

        var latest = scheduleRepository.searchDeptSchedulesLatestFirst(
                "1", "DEPT_A", null, "20260901", "20260930", PageRequest.of(0, 10));

        assertThat(latest.getContent()).extracting(Schedule::getSchdlSn)
                .containsExactly(sameDayAllDay.getSchdlSn(), sameDayTimed.getSchdlSn(), allDayEarly.getSchdlSn(), longSpan.getSchdlSn());

        var narrowed = scheduleRepository.searchDeptSchedules(
                "1", "DEPT_A", null, "20260905", "20260909", PageRequest.of(0, 10));
        assertThat(narrowed.getContent()).extracting(Schedule::getSchdlSn).containsExactly(longSpan.getSchdlSn());

        Schedule undated = scheduleRepository.save(Schedule.builder().schdlNm("시작일 없는 옛 일정")
                .schdlSeCd("1").schdlDeptId("DEPT_A").build());
        scheduleRepository.flush();
        var latestAll = scheduleRepository.searchDeptSchedulesLatestFirst(
                "1", "DEPT_A", null, null, null, PageRequest.of(0, 10));
        assertThat(latestAll.getContent()).extracting(Schedule::getSchdlSn)
                .endsWith(undated.getSchdlSn());
    }

    @Test
    @DisplayName("일반 일정 검색(searchSchedules)도 시작일 오름차순·일련번호 오름차순으로 안정 정렬한다")
    void searchSchedules_ordersByBeginDateThenSerialNumber() {
        Schedule tenth = save("검색대상 - 10일", "20261110");
        Schedule fifthFirst = save("검색대상 - 5일 먼저", "20261105");
        Schedule fifthSecond = save("검색대상 - 5일 나중", "20261105");
        scheduleRepository.flush();

        var result = scheduleRepository.searchSchedules(null, "USER_A", "검색대상", PageRequest.of(0, 10));

        assertThat(result.getContent()).extracting(Schedule::getSchdlSn)
                .containsExactly(fifthFirst.getSchdlSn(), fifthSecond.getSchdlSn(), tenth.getSchdlSn());
    }

    @Test
    @DisplayName("ESCAPE '!' 로 %, _, ! 와일드카드를 리터럴로만 검색한다")
    void searchEscapesLikeWildcardsLiterally() {
        Schedule percent = save("달성률 100% 점검", "20261201");
        Schedule underscore = save("A_B 회의", "20261202");
        Schedule bang = save("긴급! 알림", "20261203");
        save("달성률 1000 점검", "20261204");
        save("AXB 회의", "20261205");
        scheduleRepository.flush();

        assertThat(scheduleRepository.searchSchedules(null, "USER_A", "100!%", PageRequest.of(0, 10)).getContent())
                .extracting(Schedule::getSchdlSn).containsExactly(percent.getSchdlSn());
        assertThat(scheduleRepository.searchSchedules(null, "USER_A", "A!_B", PageRequest.of(0, 10)).getContent())
                .extracting(Schedule::getSchdlSn).containsExactly(underscore.getSchdlSn());
        assertThat(scheduleRepository.searchSchedules(null, "USER_A", "긴급!!", PageRequest.of(0, 10)).getContent())
                .extracting(Schedule::getSchdlSn).containsExactly(bang.getSchdlSn());
    }
}
