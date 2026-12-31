package nuri.api.schema;

import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;

/**
 * V2_133 이 동시 수정이 덮이던 10개 표에 낙관적 잠금 버전 컬럼을 더하는지 본다.
 *
 * <p>[왜 필요한가] 엔티티의 {@code @Version} 은 물리 컬럼이 {@code integer NOT NULL} 이어야 하고, 이미 있는 행은 0 으로
 * 시작해야 한다(NULL 이면 Hibernate 가 그 행을 저장하지 못한다). 컬럼을 모르는 이전 앱의 INSERT 도 기본값으로 채워져야
 * Expand 로서 안전하다. 음수 버전은 CHECK 로 막는다(V2_122 와 같다).
 *
 * <p>[왜 별도 클래스인가] V2 체인의 이력 검증이다. 투영본은 V2 체인을 V1 번들로 바꾸므로 생성기가
 * {@code *MigrationIntegrationTest} 를 제거한다.
 */
@Tag("schema-validation")
// 한 클래스가 격리 DB 하나를 쓰므로 마이그레이션 버전 순서대로 돈다(뒤 시험이 스키마를 앞으로 보낸다).
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
@DisplayName("낙관적 잠금 버전 컬럼의 추가와 기존 제약 보강")
class OptimisticVersionColumnsMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final List<String> VERSIONED_TABLES = List.of(
            "tb_rpt_info", "tb_schdl_info", "tb_dept_task_info", "tb_rward_manage", "tb_bnr_info", "tb_popup_info",
            "tb_srvy_info", "tb_com_clsf_cd", "tb_com_cd", "tb_com_dtl_cd");

    private static final List<String> V2_149_VERSIONED_TABLES = List.of(
            "tb_hlp_info", "tb_onln_mnl_info", "tb_event_info", "tb_extrl_hr_info", "tb_memo_rpt_info",
            "tb_cmnty_info", "tb_onln_poll_manage", "tb_srvy_tmplt", "tb_tmplt_info");

    /** V2_155(2026-11-25): 관리자가 편집하는 마스터 표 — 정책·메뉴·부서·행정코드·그룹·로그인 정책. */
    private static final List<String> V2_155_VERSIONED_TABLES = List.of(
            "tb_plcy_manage", "tb_menu_info", "tb_ognz_info", "tb_admdst_cd", "tb_authrt_group_info", "tb_login_policy");

    private static final String AUTH_HISTORY_TARGET_INDEX = "ix_tb_authrt_chg_hstry_scrty_dcsn_trgt_id";

    @Test
    @Order(1)
    @DisplayName("10개 표에 version integer NOT NULL DEFAULT 0 이 생기고, 있던 행은 0, 생략 INSERT 도 0, 음수는 거부한다")
    void addsNonNegativeVersionStartingAtZero() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.130")));

        long reportSn;
        try (var c = openConnection(); var s = c.createStatement()) {
            for (String table : VERSIONED_TABLES) {
                assertThat(count(s, "SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()"
                        + " AND table_name = '" + table + "' AND column_name = 'version'"))
                        .as("%s 에는 아직 버전 컬럼이 없다", table).isZero();
            }
            reportSn = Long.parseLong(text(s, "INSERT INTO tb_rpt_info (rpt_ttl, user_id, frst_rgtr_id) "
                    + "VALUES ('이전 보고', 'legacy01', 'legacy01') RETURNING rptp_sn"));
            s.executeUpdate("INSERT INTO tb_com_clsf_cd (clsf_cd, clsf_cd_nm, use_yn) VALUES ('V133OLD', '이전 분류', 'Y')");
        }

        flyway(MigrationVersion.fromVersion("2.133")).migrate();

        try (var c = openConnection(); var s = c.createStatement()) {
            for (String table : VERSIONED_TABLES) {
                try (ResultSet column = s.executeQuery("SELECT data_type, is_nullable, column_default FROM information_schema.columns"
                        + " WHERE table_schema = current_schema() AND table_name = '" + table + "' AND column_name = 'version'")) {
                    assertThat(column.next()).as("%s.version 이 생겼다", table).isTrue();
                    assertThat(column.getString(1)).as("%s.version 타입", table).isEqualTo("integer");
                    assertThat(column.getString(2)).as("%s.version 은 NOT NULL", table).isEqualTo("NO");
                    assertThat(column.getString(3)).as("%s.version 기본값", table).isEqualTo("0");
                }
                assertThat(count(s, "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_" + table + "_version'"))
                        .as("%s 의 음수 버전 CHECK", table).isOne();
            }
            assertThat(text(s, "SELECT version FROM tb_rpt_info WHERE rptp_sn = " + reportSn))
                    .as("이미 있던 행은 0 으로 시작한다").isEqualTo("0");
            assertThat(text(s, "SELECT version FROM tb_com_clsf_cd WHERE clsf_cd = 'V133OLD'")).isEqualTo("0");

            // 이 컬럼을 모르는 이전 앱의 INSERT 도 기본값으로 채워진다(Expand 안전).
            long laterSn = Long.parseLong(text(s, "INSERT INTO tb_rpt_info (rpt_ttl, user_id) VALUES ('이후 보고', 'legacy02')"
                    + " RETURNING rptp_sn"));
            assertThat(text(s, "SELECT version FROM tb_rpt_info WHERE rptp_sn = " + laterSn)).isEqualTo("0");

            assertThatThrownBy(() -> s.executeUpdate("UPDATE tb_com_clsf_cd SET version = -1 WHERE clsf_cd = 'V133OLD'"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("ck_tb_com_clsf_cd_version");
        }
    }

    @Test
    @Order(2)
    @DisplayName("V2_149: 나머지 9개 쓰기 표에 version 이 생기고 권한 변경 이력 대상 사용자 인덱스가 실행 계획에 쓰인다")
    void v2_149AddsRemainingOptimisticVersionsAndAuthorizationHistoryIndex() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.148")));

        long memoSn;
        try (var c = openConnection(); var s = c.createStatement()) {
            for (String table : V2_149_VERSIONED_TABLES) {
                assertThat(count(s, "SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()"
                        + " AND table_name = '" + table + "' AND column_name = 'version'"))
                        .as("%s 에는 V2_149 이전까지 버전 컬럼이 없다", table).isZero();
            }
            assertThat(count(s, "SELECT count(*) FROM pg_indexes WHERE schemaname = current_schema()"
                    + " AND indexname = '" + AUTH_HISTORY_TARGET_INDEX + "'")).isZero();

            memoSn = Long.parseLong(text(s, "INSERT INTO tb_memo_rpt_info (rpt_ttl, user_id, rptr_id, frst_rgtr_id) "
                    + "VALUES ('이전 메모보고', 'legacy01', 'legacy02', 'legacy01') RETURNING memo_rpt_sn"));
            s.executeUpdate("INSERT INTO tb_tmplt_info (tmplt_id, tmplt_nm, tmplt_se_cd, tmplt_path, use_yn) "
                    + "VALUES ('V149OLD', '이전 템플릿', 'TMPT01', '/src/templates/legacy', 'Y')");
            s.executeUpdate("INSERT INTO tb_authrt_chg_hstry "
                    + "(dmnd_idntfr, plcy_ver_no, chg_trgt_type_cd, chg_type_cd, authrt_cd, scrty_dcsn_trgt_id, chg_artcl_nm, chg_aftr_cn, frst_rgtr_id, crt_dt) "
                    + "SELECT 'REQ-' || n, 'v1', 'USER_GROUP', 'ADD', 'ROLE_USER', 'U' || lpad((n % 500)::text, 10, '0'), "
                    + "'user_group_assignment', 'ROLE_USER', 'SYSTEM', CURRENT_TIMESTAMP FROM generate_series(1, 5000) n");
        }

        flyway(MigrationVersion.fromVersion("2.149")).migrate();

        try (var c = openConnection(); var s = c.createStatement()) {
            for (String table : V2_149_VERSIONED_TABLES) {
                try (ResultSet column = s.executeQuery("SELECT data_type, is_nullable, column_default FROM information_schema.columns"
                        + " WHERE table_schema = current_schema() AND table_name = '" + table + "' AND column_name = 'version'")) {
                    assertThat(column.next()).as("%s.version 이 생겼다", table).isTrue();
                    assertThat(column.getString(1)).as("%s.version 타입", table).isEqualTo("integer");
                    assertThat(column.getString(2)).as("%s.version 은 NOT NULL", table).isEqualTo("NO");
                    assertThat(column.getString(3)).as("%s.version 기본값", table).isEqualTo("0");
                }
                assertThat(count(s, "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_" + table + "_version'"))
                        .as("%s 의 음수 버전 CHECK", table).isOne();
            }
            assertThat(text(s, "SELECT version FROM tb_memo_rpt_info WHERE memo_rpt_sn = " + memoSn)).isEqualTo("0");
            assertThat(text(s, "SELECT version FROM tb_tmplt_info WHERE tmplt_id = 'V149OLD'")).isEqualTo("0");

            long laterMemoSn = Long.parseLong(text(s, "INSERT INTO tb_memo_rpt_info (rpt_ttl, user_id, rptr_id) "
                    + "VALUES ('이후 메모보고', 'legacy03', 'legacy04') RETURNING memo_rpt_sn"));
            assertThat(text(s, "SELECT version FROM tb_memo_rpt_info WHERE memo_rpt_sn = " + laterMemoSn)).isEqualTo("0");

            assertThatThrownBy(() -> s.executeUpdate("UPDATE tb_tmplt_info SET version = -1 WHERE tmplt_id = 'V149OLD'"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("ck_tb_tmplt_info_version");

            s.execute("ANALYZE tb_authrt_chg_hstry");
            String plan = text(s, "EXPLAIN (FORMAT JSON) SELECT coalesce(max(authrt_chg_hstry_sn), 0)"
                    + " FROM tb_authrt_chg_hstry WHERE scrty_dcsn_trgt_id = 'U0000000042'");
            assertThat(plan).contains(AUTH_HISTORY_TARGET_INDEX);
        }
    }

    @Test
    @Order(3)
    @DisplayName("V2_155: 관리자가 편집하는 6개 마스터 표에 version 이 생기고, 있던 행은 0, 생략 INSERT 도 0, 음수는 거부한다")
    void v2_155AddsAdministrativeEditVersions() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.154")));

        try (var c = openConnection(); var s = c.createStatement()) {
            for (String table : V2_155_VERSIONED_TABLES) {
                assertThat(count(s, "SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()"
                        + " AND table_name = '" + table + "' AND column_name = 'version'"))
                        .as("%s 에는 V2_155 이전까지 버전 컬럼이 없다", table).isZero();
            }
            s.executeUpdate("INSERT INTO tb_plcy_manage (plcy_type_cd, plcy_ttl, plcy_cn) VALUES ('V155OLD', '이전 정책', '이전 본문')");
            s.executeUpdate("INSERT INTO tb_authrt_group_info (group_id, group_nm) VALUES ('V155OLD', '이전 그룹')");
        }

        flyway(MigrationVersion.fromVersion("2.155")).migrate();

        try (var c = openConnection(); var s = c.createStatement()) {
            for (String table : V2_155_VERSIONED_TABLES) {
                try (ResultSet column = s.executeQuery("SELECT data_type, is_nullable, column_default FROM information_schema.columns"
                        + " WHERE table_schema = current_schema() AND table_name = '" + table + "' AND column_name = 'version'")) {
                    assertThat(column.next()).as("%s.version 이 생겼다", table).isTrue();
                    assertThat(column.getString(1)).as("%s.version 타입", table).isEqualTo("integer");
                    assertThat(column.getString(2)).as("%s.version 은 NOT NULL", table).isEqualTo("NO");
                    assertThat(column.getString(3)).as("%s.version 기본값", table).isEqualTo("0");
                }
                assertThat(count(s, "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_" + table + "_version'"))
                        .as("%s 의 음수 버전 CHECK", table).isOne();
            }
            assertThat(text(s, "SELECT version FROM tb_plcy_manage WHERE plcy_type_cd = 'V155OLD'")).isEqualTo("0");
            assertThat(text(s, "SELECT version FROM tb_authrt_group_info WHERE group_id = 'V155OLD'")).isEqualTo("0");

            // 컬럼을 모르는 이전 앱의 INSERT 도 기본값으로 채워진다(Expand).
            s.executeUpdate("INSERT INTO tb_plcy_manage (plcy_type_cd, plcy_ttl, plcy_cn) VALUES ('V155NEW', '이후 정책', '이후 본문')");
            assertThat(text(s, "SELECT version FROM tb_plcy_manage WHERE plcy_type_cd = 'V155NEW'")).isEqualTo("0");

            assertThatThrownBy(() -> s.executeUpdate("UPDATE tb_authrt_group_info SET version = -1 WHERE group_id = 'V155OLD'"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("ck_tb_authrt_group_info_version");
        }
    }

    @Test
    @Order(4)
    @DisplayName("V2_168: 부서업무함에 version 이 생기고, 있던 행은 0, 생략 INSERT 도 0, 음수는 거부한다")
    void v2_168AddsDeptJobBoxVersion() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.167")));

        try (var c = openConnection(); var s = c.createStatement()) {
            assertThat(count(s, "SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()"
                    + " AND table_name = 'tb_dept_job_bx' AND column_name = 'version'"))
                    .as("tb_dept_job_bx 에는 V2_168 이전까지 버전 컬럼이 없다").isZero();
            s.executeUpdate("INSERT INTO tb_dept_job_bx (dept_task_box_nm) VALUES ('V168OLD')");
        }

        flyway(MigrationVersion.fromVersion("2.168")).migrate();

        try (var c = openConnection(); var s = c.createStatement()) {
            try (ResultSet column = s.executeQuery("SELECT data_type, is_nullable, column_default FROM information_schema.columns"
                    + " WHERE table_schema = current_schema() AND table_name = 'tb_dept_job_bx' AND column_name = 'version'")) {
                assertThat(column.next()).as("tb_dept_job_bx.version 이 생겼다").isTrue();
                assertThat(column.getString(1)).isEqualTo("integer");
                assertThat(column.getString(2)).isEqualTo("NO");
                assertThat(column.getString(3)).isEqualTo("0");
            }
            assertThat(count(s, "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_tb_dept_job_bx_version'")).isOne();
            assertThat(text(s, "SELECT version FROM tb_dept_job_bx WHERE dept_task_box_nm = 'V168OLD'")).isEqualTo("0");

            // 컬럼을 모르는 이전 앱의 INSERT 도 기본값으로 채워진다(Expand).
            s.executeUpdate("INSERT INTO tb_dept_job_bx (dept_task_box_nm) VALUES ('V168NEW')");
            assertThat(text(s, "SELECT version FROM tb_dept_job_bx WHERE dept_task_box_nm = 'V168NEW'")).isEqualTo("0");

            assertThatThrownBy(() -> s.executeUpdate("UPDATE tb_dept_job_bx SET version = -1 WHERE dept_task_box_nm = 'V168OLD'"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("ck_tb_dept_job_bx_version");
        }
    }

    @Test
    @Order(5)
    @DisplayName("게시글·약식결재의 잘못된 버전을 새로 쓰지 못하고, 기존 위반은 자동 보정 없이 검증을 멈춘다")
    void validatesLegacyVersionsBeforeEnforcingNotNull() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.199")));
        String post = "INSERT INTO tb_bbs_item (bbs_id, pst_ttl) VALUES ('VER_TEST', '버전 검사')";
        String approval = "INSERT INTO tb_ifml_atrz_info (task_se_cd, aplcnt_id, aprvr_id) VALUES ('VER_TEST', 'applicant', 'approver')";
        String updatePost = "UPDATE tb_bbs_item SET version = %s WHERE bbs_id = 'VER_TEST'";
        String updateApproval = "UPDATE tb_ifml_atrz_info SET version = %s WHERE task_se_cd = 'VER_TEST'";
        try (var c = openConnection(); var s = c.createStatement()) {
            s.executeUpdate("INSERT INTO tb_bbs_master (bbs_id, bbs_ttl, bbs_type_cd, bbs_atrb_cd, use_yn, file_atch_psblty_yn, atch_psblty_file_qty)"
                    + " VALUES ('VER_TEST', '버전 검사', 'BBST01', 'BBSA01', 'Y', 'N', 0)");
            s.executeUpdate(post);
            s.executeUpdate(approval);
            s.executeUpdate(updatePost.formatted("NULL"));
            s.executeUpdate(updateApproval.formatted("-1"));

            var stage = flyway(MigrationVersion.fromVersion("2.200"));
            assertThatThrownBy(stage::migrate).rootCause().hasMessageContaining("tb_bbs_item.version");
            s.executeUpdate(updatePost.formatted("-1"));
            assertThatThrownBy(stage::migrate).rootCause().hasMessageContaining("tb_bbs_item.version");
            s.executeUpdate(updatePost.formatted("0"));
            assertThatThrownBy(stage::migrate).rootCause().hasMessageContaining("tb_ifml_atrz_info.version");
            s.executeUpdate(updateApproval.formatted("0"));
            assertThat(count(s, "SELECT count(*) FROM pg_constraint WHERE conname IN"
                    + " ('ck_tb_bbs_item_version_nn', 'ck_tb_bbs_item_version', 'ck_tb_ifml_atrz_info_version')")).isZero();

            // 사전 조회 때는 보이지 않던 쓰기가 ALTER 잠금 직전에 커밋되는 경우를 재현한다.
            try (var executor = Executors.newSingleThreadExecutor()) {
                c.setAutoCommit(false);
                s.executeUpdate(updatePost.formatted("NULL"));
                s.executeUpdate(updateApproval.formatted("-1"));
                var migration = executor.submit(stage::migrate);
                await().pollInSameThread().atMost(15, TimeUnit.SECONDS).until(() ->
                        count(s, "SELECT count(*) FROM pg_locks WHERE relation = 'tb_bbs_item'::regclass"
                                + " AND mode = 'AccessExclusiveLock' AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))") > 0);
                c.commit();
                c.setAutoCommit(true);
                migration.get(15, TimeUnit.SECONDS);
            }
            assertRejected(s, updatePost.formatted("NULL"), "23514");
            assertRejected(s, updatePost.formatted("-1"), "23514");
            assertRejected(s, updateApproval.formatted("-1"), "23514");
            assertRejected(s, "UPDATE tb_bbs_item SET pst_ttl = '변경' WHERE bbs_id = 'VER_TEST'", "23514");
            assertRejected(s, "UPDATE tb_ifml_atrz_info SET doc_ttl = '변경' WHERE task_se_cd = 'VER_TEST'", "23514");

            var validate = flyway(MigrationVersion.fromVersion("2.201"));
            assertThatThrownBy(validate::migrate).rootCause().hasMessageContaining("ck_tb_bbs_item_version_nn");
            assertThat(count(s, "SELECT count(*) FROM tb_bbs_item WHERE bbs_id = 'VER_TEST' AND version IS NULL")).isOne();
            s.executeUpdate(updatePost.formatted("7"));
            assertThatThrownBy(validate::migrate).rootCause().hasMessageContaining("ck_tb_ifml_atrz_info_version");
            assertThat(text(s, "SELECT version FROM tb_ifml_atrz_info WHERE task_se_cd = 'VER_TEST'")).isEqualTo("-1");
            s.executeUpdate(updateApproval.formatted("9"));
            validate.migrate();

            for (String table : List.of("tb_bbs_item", "tb_ifml_atrz_info")) {
                assertThat(count(s, "SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()"
                        + " AND table_name = '" + table + "' AND column_name = 'version' AND data_type = 'integer'"
                        + " AND is_nullable = 'NO' AND column_default = '0'")).as(table).isOne();
                assertThat(count(s, "SELECT count(*) FROM pg_constraint WHERE conrelid = '" + table + "'::regclass"
                        + " AND conname = 'ck_" + table + "_version' AND contype = 'c' AND convalidated")).as(table).isOne();
            }
            assertThat(count(s, "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_tb_bbs_item_version_nn'")).isZero();
            assertThat(text(s, "SELECT version FROM tb_bbs_item WHERE bbs_id = 'VER_TEST'")).isEqualTo("7");
            assertThat(text(s, "SELECT version FROM tb_ifml_atrz_info WHERE task_se_cd = 'VER_TEST'")).isEqualTo("9");
            assertRejected(s, updatePost.formatted("NULL"), "23502");
            assertRejected(s, updatePost.formatted("-1"), "23514");
            assertRejected(s, updateApproval.formatted("-1"), "23514");
            assertThat(text(s, post + " RETURNING version")).isEqualTo("0");
            assertThat(text(s, approval + " RETURNING version")).isEqualTo("0");
        }
    }

    private static void assertRejected(Statement statement, String sql, String state) {
        assertThatThrownBy(() -> statement.executeUpdate(sql))
                .isInstanceOfSatisfying(SQLException.class, error -> assertThat(error.getSQLState()).isEqualTo(state));
    }

    private static long count(Statement statement, String query) throws SQLException {
        return Long.parseLong(text(statement, query));
    }

    private static String text(Statement statement, String query) throws SQLException {
        try (ResultSet result = statement.executeQuery(query)) {
            assertThat(result.next()).as("질의가 행을 돌려주지 않았다: %s", query).isTrue();
            return result.getString(1);
        }
    }
}
