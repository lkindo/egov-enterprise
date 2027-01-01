package nuri.api.schema;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.service.log.UserActivityLogAggregator;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Real HTTP binding, validation, service/JPA writes and PostgreSQL calendar queries; no repository mocks. */
@Tag("schema-validation")
@SpringBootTest
@AutoConfigureMockMvc
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
@DisplayName("일정 저장·월별 조회 PostgreSQL 왕복")
class ScheduleCalendarQueryIntegrationTest {
    private static final String DEFAULT_ORG = "ORGNZT_0000000000000";

    @Autowired private MockMvc mvc;
    @Autowired private ObjectMapper json;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ScheduleRepository schedules;
    @Autowired private UserActivityLogAggregator activityLogs;

    private String owner;
    private String colleague;
    private String outsider;
    private String unassigned;
    private String unassignedPeer;
    private String department;
    private String otherDepartment;

    @BeforeEach
    void seedOnlyOwnIdentitiesAndDepartments() {
        String prefix = "SC" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        owner = prefix + "A";
        colleague = prefix + "B";
        outsider = prefix + "C";
        unassigned = prefix + "U";
        unassignedPeer = prefix + "V";
        department = prefix + "D";
        otherDepartment = prefix + "E";
        for (String id : List.of(department, otherDepartment)) {
            jdbc.update("""
                    INSERT INTO tb_ognz_info (ognz_id,ognz_nm,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id)
                    VALUES (?,'Calendar fixture',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')
                    """, id);
        }
        seedUser(owner, department);
        seedUser(colleague, department);
        seedUser(outsider, otherDepartment);
        seedUser(unassigned, null);
        seedUser(unassignedPeer, null);
    }

    @AfterEach
    void cleanOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        if (owner == null) return;
        // HTTP 감사 이벤트의 동기 버퍼를 사용자 FK가 살아 있을 때 실제로 commit한다.
        long failuresBeforeFlush = activityLogs.getPersistFailureCount();
        activityLogs.flush();
        jdbc.update("DELETE FROM tb_schdl_info WHERE schdl_pic_id IN (?,?,?,?,?)",
                login(owner), login(colleague), login(outsider), login(unassigned), login(unassignedPeer));
        jdbc.update("DELETE FROM tb_user_log WHERE dmnd_user_id IN (?,?,?,?,?)",
                owner, colleague, outsider, unassigned, unassignedPeer);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?,?,?,?,?)",
                owner, colleague, outsider, unassigned, unassignedPeer);
        jdbc.update("DELETE FROM tb_ognz_info WHERE ognz_id IN (?,?)", department, otherDepartment);
        assertThat(activityLogs.getPersistFailureCount()).as("fixture 감사 로그 flush 실패 없음")
                .isEqualTo(failuresBeforeFlush);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"20261015"})
    @DisplayName("API 등록은 빈 종료일을 NULL로 저장하고 그날의 월·기간 조회에 나타난다")
    void apiCreatePersistsOptionalEndAndReturnsTheSingleDay(String endDate) throws Exception {
        long id = createThroughApi(owner, "하루 일정", "20261015", endDate);

        Map<String, Object> row = stored(id);
        assertThat(row.get("schdl_end_ymd")).isEqualTo(endDate == null || endDate.isEmpty() ? null : endDate);
        assertThat(row.get("schdl_bgng_ymd")).isEqualTo("20261015");
        assertThat(row.get("schdl_pic_id")).isEqualTo(login(owner));
        assertThat(row.get("schdl_dept_id")).isEqualTo(department);
        assertThat(row.get("frst_rgtr_id")).isEqualTo(login(owner));
        assertThat(monthly(owner, "202610")).containsExactly(id);
        assertThat(range(owner, "20261015", "20261015")).containsExactly(id);
        assertThat(range(owner, "20261016", "20261016")).isEmpty();
        assertThat(monthly(owner, "202611")).isEmpty();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @DisplayName("API 수정으로 종료일을 비워도 실제 저장은 NULL이고 그날 달력에서 사라지지 않는다")
    void apiUpdateClearsTheEndWithoutLosingTheCalendarEntry(String endDate) throws Exception {
        long id = createThroughApi(owner, "기간 일정", "20261015", "20261020");
        mvc.perform(put("/api/v1/schedules/{id}", id).with(user(principal(owner))).with(csrf())
                        .contentType("application/json")
                        .content(body("하루로 변경", "20261015", endDate, 0)))
                .andExpect(status().isOk());

        Map<String, Object> row = stored(id);
        assertThat(row.get("schdl_end_ymd")).isNull();
        assertThat(((Number) row.get("version")).intValue()).isEqualTo(1);
        assertThat(row.get("schdl_pic_id")).isEqualTo(login(owner));
        assertThat(row.get("schdl_dept_id")).isEqualTo(department);
        assertThat(monthly(owner, "202610")).containsExactly(id);
        assertThat(range(owner, "20261020", "20261020")).isEmpty();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @DisplayName("기존 NULL·빈 종료일을 고치지 않고 월·기간 조회 및 본인·부서·전사 범위를 보존한다")
    void legacyOptionalEndsAreReadWithoutRewritingOrWideningScope(String legacyEnd) throws Exception {
        long ownDay = legacySchedule(owner, department, "2", "20261015", legacyEnd);
        long sharedDay = legacySchedule(colleague, department, "1", "20261015", legacyEnd);
        long colleaguesPrivate = legacySchedule(colleague, department, "2", "20261015", legacyEnd);
        long outsidersShared = legacySchedule(outsider, otherDepartment, "1", "20261015", legacyEnd);
        long companyWide = legacySchedule(outsider, otherDepartment, "3", "20261015", legacyEnd);
        long spanning = legacySchedule(owner, department, "2", "20260920", "20261105");
        long outsideMonth = legacySchedule(owner, department, "2", "20260915", legacyEnd);

        assertThat(monthly(owner, "202610")).containsExactly(spanning, ownDay, sharedDay, companyWide)
                .doesNotContain(colleaguesPrivate, outsidersShared, outsideMonth);
        assertThat(range(owner, "20261015", "20261015")).containsExactly(spanning, ownDay, sharedDay, companyWide)
                .doesNotContain(colleaguesPrivate, outsidersShared, outsideMonth);
        assertThat(range(owner, "20261014", "20261014")).containsExactly(spanning);
        assertThat(schedules.findSchedulesByDateRange("2", login(owner), "20261015", "20261015"))
                .extracting(Schedule::getSchdlSn).containsExactly(spanning, ownDay);
        assertThat(schedules.findSchedulesByDateRange("1", login(owner), "20261015", "20261015")).isEmpty();

        mvc.perform(get("/api/v1/schedules/{id}", sharedDay).with(user(principal(owner))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.editable").value(false))
                .andExpect(jsonPath("$.data.deletable").value(false));
        Map<String, Object> before = stored(sharedDay);
        mvc.perform(put("/api/v1/schedules/{id}", sharedDay).with(user(principal(owner))).with(csrf())
                        .contentType("application/json")
                        .content(body("타인 일정 변경 시도", "20261015", null, 0)))
                .andExpect(status().isForbidden());
        assertThat(stored(sharedDay)).isEqualTo(before);
        assertThat(stored(ownDay).get("schdl_end_ymd")).isEqualTo(VendorTestSql.stored(jdbc, legacyEnd));
        assertThat(stored(sharedDay).get("schdl_end_ymd")).isEqualTo(VendorTestSql.stored(jdbc, legacyEnd));
    }

    @ParameterizedTest
    @CsvSource({
            "20260230,20260301", "20261015,20260230", "20261015,20261014",
            "2026-10-15,20261016", "00001015,20261016", "20261015,' '"
    })
    @DisplayName("잘못된 날짜·역전된 기간은 API 등록과 수정에서 400이고 저장 상태를 바꾸지 않는다")
    void invalidDatesDoNotCreateOrModifyRows(String startDate, String endDate) throws Exception {
        long id = createThroughApi(owner, "보존할 일정", "20261015", "20261016");
        Map<String, Object> before = stored(id);
        String invalidBody = body("거절할 일정", startDate, endDate, 0);

        mvc.perform(post("/api/v1/schedules").with(user(principal(owner))).with(csrf())
                        .contentType("application/json").content(invalidBody))
                .andExpect(status().isBadRequest());
        mvc.perform(put("/api/v1/schedules/{id}", id).with(user(principal(owner))).with(csrf())
                        .contentType("application/json").content(invalidBody))
                .andExpect(status().isBadRequest());

        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_schdl_info WHERE schdl_pic_id=?",
                Integer.class, login(owner))).isEqualTo(1);
        assertThat(stored(id)).isEqualTo(before);
    }

    @Test
    @DisplayName("미배정 사용자의 부서 공유는 기본조직에서 계속 보이고 타인의 개인 일정은 보이지 않는다")
    void unassignedDepartmentFallbackRetainsItsApprovedSharingBoundary() throws Exception {
        long shared = legacySchedule(unassignedPeer, DEFAULT_ORG, "1", "20261015", "");
        long personal = legacySchedule(unassignedPeer, DEFAULT_ORG, "2", "20261015", "");

        assertThat(monthly(unassigned, "202610")).contains(shared).doesNotContain(personal);
        assertThat(range(unassigned, "20261015", "20261015")).contains(shared).doesNotContain(personal);
        assertThat(schedules.findVisibleScheduleSnapshotsByDateRange(login(owner), DEFAULT_ORG, "20261015", "20261015"))
                .extracting(row -> ((Schedule) row[0]).getSchdlSn())
                .doesNotContain(shared);
        assertThat(stored(shared).get("schdl_end_ymd")).isEqualTo(VendorTestSql.storedEmptyText(jdbc));
    }

    @Test
    @DisplayName("기간 조회는 같은 SQL 스냅샷에서 사용자 현재 부서 변경을 즉시 반영한다")
    void rangeQueryReflectsDepartmentTransferInSingleSnapshot() throws Exception {
        long own = legacySchedule(owner, department, "2", "20261015", "");
        long deptAShared = legacySchedule(colleague, department, "1", "20261015", "");
        long deptBShared = legacySchedule(outsider, otherDepartment, "1", "20261015", "");
        long companyWide = legacySchedule(outsider, otherDepartment, "3", "20261015", "");

        assertThat(range(owner, "20261015", "20261015"))
                .containsExactly(own, deptAShared, companyWide)
                .doesNotContain(deptBShared);

        jdbc.update("UPDATE tb_user_info SET ognz_id=? WHERE esntl_id=?", otherDepartment, owner);

        assertThat(range(owner, "20261015", "20261015"))
                .containsExactly(own, deptBShared, companyWide)
                .doesNotContain(deptAShared);
    }

    @Test
    @DisplayName("개인·부서 일정 검색(MF-061): %, _, ! 문자는 와일드카드가 아닌 리터럴로 찾는다")
    void searchEscapesSqlLikeWildcards() throws Exception {
        long literal = createSharedSchedule(owner, "100% 달성_검토!안", "20261015");
        long decoy = createSharedSchedule(owner, "100X 달성Y검토Z안", "20261015");

        String personalJson = mvc.perform(get("/api/v1/schedules").param("schdlNm", "100%")
                        .with(user(principal(owner))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        List<Long> personalIds = json.readTree(personalJson).path("data").path("list")
                .findValues("schdlSn").stream().map(JsonNode::asLong).toList();
        assertThat(personalIds).containsExactly(literal).doesNotContain(decoy);

        String deptJson = mvc.perform(get("/api/v1/schedules/dept").param("schdlNm", "달성_검토!")
                        .with(user(principal(owner))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        List<Long> deptIds = json.readTree(deptJson).path("data").path("list")
                .findValues("schdlSn").stream().map(JsonNode::asLong).toList();
        assertThat(deptIds).containsExactly(literal).doesNotContain(decoy);
    }

    @Test
    @DisplayName("일정 삭제(MF-062): version 누락 시 무권한자는 403, 소유자는 구버전 409·누락 400·일치 200")
    void deleteEnforcesVersionAfterAuthorization() throws Exception {
        long id = createSharedSchedule(owner, "버전 확인 일정", "20261015");
        mvc.perform(put("/api/v1/schedules/{id}", id).with(user(principal(owner))).with(csrf())
                        .contentType("application/json")
                        .content(body("버전 확인 일정 v1", "20261015", null, 0)))
                .andExpect(status().isOk());

        // 무권한자는 version 누락 상태에서도 400 이 아닌 403 으로 거부되어야 한다(H3).
        for (String unauthorized : List.of(colleague, outsider)) {
            mvc.perform(delete("/api/v1/schedules/{id}", id).with(user(principal(unauthorized))).with(csrf()))
                    .andExpect(status().isForbidden());
        }
        assertThat(countSchedule(id)).isEqualTo(1);

        // 소유자는 구버전 409(C013), 누락 400 으로 거부된다.
        mvc.perform(delete("/api/v1/schedules/{id}", id).param("version", "0")
                        .with(user(principal(owner))).with(csrf()))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("C013"));
        mvc.perform(delete("/api/v1/schedules/{id}", id).with(user(principal(owner))).with(csrf()))
                .andExpect(status().isBadRequest());
        assertThat(countSchedule(id)).isEqualTo(1);

        mvc.perform(delete("/api/v1/schedules/{id}", id).param("version", "1")
                        .with(user(principal(owner))).with(csrf()))
                .andExpect(status().isOk());
        assertThat(countSchedule(id)).isZero();
    }

    @Test
    @DisplayName("🔐 통합 검색은 월별 캘린더에 보이는 일정만 이름으로 찾고, 부서가 없는 사람끼리의 공유 범위도 캘린더와 같다")
    void searchFindsExactlyWhatTheCalendarShows() throws Exception {
        String word = "검색" + owner;
        long mine = createThroughApi(owner, word + " 내 일정", "20310105", "");
        long shared = createSharedSchedule(colleague, word + " 우리 부서", "20310104");
        createThroughApi(colleague, word + " 동료 개인", "20310104", "");
        createSharedSchedule(outsider, word + " 다른 부서", "20310104");
        long loose = createSharedSchedule(unassigned, word + " 부서 없음", "20310104");

        assertThat(searched(owner, word)).containsExactly(shared, mine)
                .containsExactlyInAnyOrderElementsOf(monthly(owner, "203101"));
        assertThat(searched(unassignedPeer, word)).containsExactly(loose)
                .containsExactlyInAnyOrderElementsOf(monthly(unassignedPeer, "203101"));
        assertThat(searched(owner, word.toLowerCase())).as("대소문자를 가리지 않는다").containsExactly(shared, mine);
        assertThat(searched(owner, word + "%")).isEmpty();
    }

    @Test
    @DisplayName("6주 달력은 월 조회와 같은 공개 범위와 순서를 지키고 앞뒤 달의 공유 일정도 보여 준다")
    void sixWeekCalendarIncludesAdjacentSharesWithoutWideningVisibility() throws Exception {
        long first = createSharedSchedule(colleague, "첫 칸", "20260830");
        long spanning = createThroughApi(owner, "월 경계", "20260831", "20260902");
        long shared = createSharedSchedule(colleague, "우리 부서", "20260910");
        long last = createSharedSchedule(colleague, "마지막 칸", "20261010");
        createThroughApi(colleague, "동료 개인", "20260830", "");
        createSharedSchedule(outsider, "타 부서", "20261010");
        createSharedSchedule(colleague, "범위 밖", "20261011");

        assertThat(monthly(owner, "202609")).containsExactly(spanning, shared);
        assertThat(range(owner, "20260901", "20260930")).containsExactly(spanning, shared);
        assertThat(range(owner, "20260830", "20261010")).containsExactly(first, spanning, shared, last);
    }

    @Test
    void officialScheduleStaysWithTheDepartmentWhileAPersonalShareStaysOnTheOwnersCalendar() throws Exception {
        var manager = CustomUserDetails.builder().esntlId(owner).userId(login(owner)).enabled(true).lockAt("N")
                .permissions(List.of("SCHEDULE_READ", "SCHEDULE_CREATE", "SCHEDULE_UPDATE_ALL")).build();
        String response = mvc.perform(post("/api/v1/schedules").with(user(manager)).with(csrf())
                        .contentType("application/json").content("""
                                {"schdlNm":"인계 교육","schdlSeCd":"1","psnSeCd":"2","schdlBgngYmd":"20261015"}
                                """))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        long official = json.readTree(response).path("data").asLong();
        long personal = createSharedSchedule(owner, "인계 회의", "20261015");
        String personalPage = mvc.perform(get("/api/v1/schedules").param("schdlNm", "인계").with(user(principal(owner))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        assertThat(json.readTree(personalPage).path("data").path("list").findValues("schdlSn"))
                .extracting(JsonNode::asLong).containsExactly(personal);
        assertThat(monthly(owner, "202610")).contains(official, personal);
        jdbc.update("UPDATE tb_user_info SET ognz_id=? WHERE esntl_id=?", otherDepartment, owner);
        assertThat(monthly(owner, "202610")).contains(personal).doesNotContain(official);
        assertThat(range(owner, "20261015", "20261015")).contains(personal).doesNotContain(official);
        assertThat(searched(owner, "인계")).contains(personal).doesNotContain(official);
        assertThat(monthly(colleague, "202610")).contains(official, personal);
        assertThat(stored(official)).containsEntry("schdl_dept_id", department);
        mvc.perform(get("/api/v1/schedules/{id}", official).with(user(principal(owner)))).andExpect(status().isForbidden());
    }

    private List<Long> searched(String actor, String keyword) throws Exception {
        return ids(get("/api/v1/schedules/search").param("keyword", keyword), actor);
    }

    private long createSharedSchedule(String actor, String name, String start) throws Exception {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schdlNm", name);
        payload.put("schdlSeCd", "1");
        payload.put("schdlBgngYmd", start);
        String response = mvc.perform(post("/api/v1/schedules").with(user(principal(actor))).with(csrf())
                        .contentType("application/json").content(json.writeValueAsString(payload)))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return json.readTree(response).path("data").asLong();
    }

    private int countSchedule(long id) {
        return jdbc.queryForObject("SELECT count(*) FROM tb_schdl_info WHERE schdl_sn=?", Integer.class, id);
    }

    private void seedUser(String id, String departmentId) {
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info
                    (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn,tmpr_pswd_yn,ognz_id,sbscrb_ymd)
                VALUES (?,?,'{disabled}calendar-fixture','Calendar fixture','P','N','N',?,
                        to_char(CURRENT_DATE,'YYYYMMDD'))
                """), id, login(id), departmentId);
    }

    private long createThroughApi(String actor, String name, String start, String end) throws Exception {
        String response = mvc.perform(post("/api/v1/schedules").with(user(principal(actor))).with(csrf())
                        .contentType("application/json").content(body(name, start, end, null)))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return json.readTree(response).path("data").asLong();
    }

    private String body(String name, String start, String end, Integer version) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("schdlNm", name);
        body.put("schdlSeCd", "2");
        body.put("schdlBgngYmd", start);
        body.put("schdlEndYmd", end);
        if (version != null) body.put("version", version);
        return json.writeValueAsString(body);
    }

    private List<Long> monthly(String actor, String month) throws Exception {
        return ids(get("/api/v1/schedules/monthly").param("yearMonth", month), actor);
    }

    private List<Long> range(String actor, String start, String end) throws Exception {
        return ids(get("/api/v1/schedules/range").param("startDate", start).param("endDate", end), actor);
    }

    private List<Long> ids(MockHttpServletRequestBuilder request, String actor) throws Exception {
        String response = mvc.perform(request.with(user(principal(actor))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return json.readTree(response).path("data").findValues("schdlSn").stream().map(JsonNode::asLong).toList();
    }

    private long legacySchedule(String actor, String dept, String scope, String start, String end) {
        return VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_schdl_info
                    (schdl_nm,schdl_se_cd,schdl_bgng_ymd,schdl_end_ymd,schdl_pic_id,schdl_dept_id,
                     frst_rgtr_id,last_mdfr_id,crt_dt,mdfcn_dt)
                VALUES ('Legacy calendar fixture',?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
                """, "schdl_sn", scope, start, end, login(actor), dept, login(actor), login(actor));
    }

    private Map<String, Object> stored(long id) {
        return jdbc.queryForMap("""
                SELECT schdl_nm,schdl_bgng_ymd,schdl_end_ymd,schdl_pic_id,schdl_dept_id,
                       frst_rgtr_id,last_mdfr_id,version
                FROM tb_schdl_info WHERE schdl_sn=?
                """, id);
    }

    private static CustomUserDetails principal(String id) {
        return CustomUserDetails.builder().esntlId(id).userId(login(id)).enabled(true).lockAt("N")
                .permissions(List.of("SCHEDULE_READ", "SCHEDULE_CREATE", "SCHEDULE_UPDATE", "SCHEDULE_DELETE"))
                .build();
    }

    private static String login(String id) {
        return id + "L";
    }
}
