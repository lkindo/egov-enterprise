package nuri.api.schema;

import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * V2_176(일정의 시각·미리 알림·참석자)을 일정이 이미 있는 실제 PostgreSQL 에 적용해 본다.
 *
 * <p>있던 일정이 종일로 남는지, 열을 모르는 옛 서버의 입력이 그대로 들어가는지, 제약이 어긋난 시각·미리 알림·응답을 막는지, 일정을
 * 지우면 참석자가 함께 지워지고 계정은 참석자 행을 먼저 지워야 지울 수 있는지 본다. 엔티티 대조는 이 동작들을 보지 않는다.</p>
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@DisplayName("V2_176 일정의 시각·미리 알림·참석자")
class ScheduleTimeAndAttendeesMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final String TIMES = "SELECT coalesce(schdl_bgng_hm, '-') || '/' || coalesce(schdl_end_hm, '-') || '/'"
            + " || coalesce(bfhd_noti_se_cd, '-') || '/' || coalesce(noti_prnmnt_dt::text, '-') || '/' || version"
            + " FROM tb_schdl_info WHERE schdl_nm = '%s'";

    @Test
    @DisplayName("있던 일정은 종일로 남고, 제약이 어긋난 값을 막으며, 참석자는 일정과 함께 지워진다")
    void addsTimesToExistingSchedulesAndAttendeesThatFollowTheSchedule() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.174")));
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn)"
                    + " VALUES ('USRV2176', 'v2176user', 'unusable', '일정 사용자', 'P', 'N')");
            insertAsOldServer(statement, "있던 일정", "NULL");
        }

        flyway(MigrationVersion.fromVersion("2.176")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(text(statement, TIMES.formatted("있던 일정"))).isEqualTo("-/-/-/-/0");
            insertAsOldServer(statement, "옛 서버 일정", "''");
            assertThat(text(statement, TIMES.formatted("옛 서버 일정"))).as("새 열을 모르는 서버의 입력").isEqualTo("-/-/-/-/0");

            assertRejected(statement, "schdl_bgng_hm = '1400'", "ck_tb_schdl_info_hm_pair");
            assertRejected(statement, "schdl_bgng_hm = '2400', schdl_end_hm = '2500'", "ck_tb_schdl_info_hm_fmt");
            assertRejected(statement, "schdl_bgng_hm = '1400', schdl_end_hm = '1400'", "ck_tb_schdl_info_hm_order");
            assertRejected(statement, "schdl_bgng_hm = '1400', schdl_end_hm = '1300', schdl_end_ymd = ''", "ck_tb_schdl_info_hm_order");
            assertRejected(statement, "schdl_bgng_hm = '1400', schdl_end_hm = '1300', schdl_end_ymd = '20261224'",
                    "ck_tb_schdl_info_hm_order");
            assertRejected(statement, "bfhd_noti_se_cd = 'MIN10'", "ck_tb_schdl_info_bfhd_noti");
            assertRejected(statement, "schdl_bgng_hm = '1400', schdl_end_hm = '1500', bfhd_noti_se_cd = 'DAY0'",
                    "ck_tb_schdl_info_bfhd_noti");
            assertRejected(statement, "noti_prnmnt_dt = now()", "ck_tb_schdl_info_noti_prnmnt");
            assertAccepted(statement, "bfhd_noti_se_cd = 'DAY0', noti_prnmnt_dt = now()");
            assertAccepted(statement, "bfhd_noti_se_cd = 'MIN30', schdl_bgng_hm = '2300', schdl_end_hm = '0100', schdl_end_ymd = '20261225'");
            assertAccepted(statement, "schdl_bgng_hm = '1400', schdl_end_hm = '1500', schdl_end_ymd = NULL");

            invite(statement, "'WAIT', NULL");
            assertThatThrownBy(() -> invite(statement, "'WAIT', NULL")).as("같은 사람을 두 번")
                    .isInstanceOf(SQLException.class).hasMessageContaining("pk_tb_schdl_atd");
            for (String response : new String[] {"atnd_rspns_cd = 'MAYBE'", "atnd_rspns_cd = 'ACCEPT'", "rspns_dt = now()"}) {
                assertThatThrownBy(() -> statement.executeUpdate("UPDATE tb_schdl_atd SET " + response))
                        .as(response).isInstanceOf(SQLException.class).hasMessageContaining("ck_tb_schdl_atd_rspns");
            }
            assertThat(statement.executeUpdate("UPDATE tb_schdl_atd SET atnd_rspns_cd = 'DECLINE', rspns_dt = now()")).isOne();
            assertThatThrownBy(() -> statement.executeUpdate("DELETE FROM tb_user_info WHERE esntl_id = 'USRV2176'"))
                    .as("참석자 행을 지우지 않은 계정 삭제").isInstanceOf(SQLException.class)
                    .hasMessageContaining("fk_tb_schdl_atd_tb_user_info");
            statement.executeUpdate("DELETE FROM tb_schdl_info WHERE schdl_nm = '있던 일정'");
            assertThat(text(statement, "SELECT count(*) FROM tb_schdl_atd")).isEqualTo("0");

            assertThat(text(statement, "SELECT string_agg(eng_abbr, ',' ORDER BY eng_abbr) FROM meta_standard_terms"
                    + " WHERE eng_abbr IN ('BFHD_NOTI_SE_CD', 'NOTI_PRNMNT_DT', 'ATND_RSPNS_CD') AND deprecated_yn = 'N'"))
                    .isEqualTo("ATND_RSPNS_CD,BFHD_NOTI_SE_CD,NOTI_PRNMNT_DT");
        }
    }

    private static void insertAsOldServer(Statement statement, String name, String endYmd) throws SQLException {
        statement.executeUpdate("INSERT INTO tb_schdl_info (schdl_nm, schdl_se_cd, schdl_bgng_ymd, schdl_end_ymd, schdl_pic_id,"
                + " frst_rgtr_id, last_mdfr_id, crt_dt, mdfcn_dt) VALUES ('" + name + "', '2', '20261224', " + endYmd
                + ", 'v2176user', 'v2176user', 'v2176user', now(), now())");
    }

    private static void invite(Statement statement, String response) throws SQLException {
        statement.executeUpdate("INSERT INTO tb_schdl_atd (schdl_sn, user_insd_idntfr, atnd_rspns_cd, rspns_dt, crt_dt, mdfcn_dt)"
                + " SELECT schdl_sn, 'USRV2176', " + response + ", now(), now() FROM tb_schdl_info WHERE schdl_nm = '있던 일정'");
    }

    private static void assertAccepted(Statement statement, String assignment) throws SQLException {
        assertThat(statement.executeUpdate("UPDATE tb_schdl_info SET " + assignment + " WHERE schdl_nm = '있던 일정'")).isOne();
    }

    private static void assertRejected(Statement statement, String assignment, String constraint) {
        assertThatThrownBy(() -> assertAccepted(statement, assignment))
                .as(assignment).isInstanceOf(SQLException.class).hasMessageContaining(constraint);
    }

    private static String text(Statement statement, String query) throws SQLException {
        try (ResultSet result = statement.executeQuery(query)) {
            assertThat(result.next()).as("질의가 행을 돌려주지 않았다: %s", query).isTrue();
            return result.getString(1);
        }
    }
}
