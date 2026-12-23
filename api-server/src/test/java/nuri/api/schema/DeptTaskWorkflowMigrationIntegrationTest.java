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
 * V2_175(부서 업무의 상태·마감일·댓글)를 업무가 이미 있는 실제 PostgreSQL 에 적용해 본다.
 *
 * <p>있던 업무가 할 일이 되고 완료로 추정되지 않는지, 열을 모르는 옛 서버의 입력이 그대로 들어가는지, 제약이 잘못된 값을 막는지,
 * 업무를 지우면 댓글이 함께 지워지고 쓴 사람은 먼저 비워야 지울 수 있는지 본다. 엔티티 대조는 이 동작들을 보지 않는다.</p>
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@DisplayName("V2_175 부서 업무의 상태·마감일·댓글")
class DeptTaskWorkflowMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final String TASK = "SELECT dept_task_stts_cd || '/' || coalesce(ddln_ymd, '-') || '/' || coalesce(cmptn_dt::text, '-')"
            + " || '/' || coalesce(noti_dt::text, '-') || '/' || version FROM tb_dept_task_info WHERE dept_task_nm = '%s'";

    @Test
    @DisplayName("있던 업무는 할 일이 되고, 제약이 어긋난 값을 막으며, 댓글은 업무와 함께 지워진다")
    void addsWorkflowColumnsToExistingTasksAndCommentsThatFollowTheTask() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.173")));
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn)"
                    + " VALUES ('USRV2175', 'v2175user', 'unusable', '업무 사용자', 'P', 'N')");
            insertAsOldServer(statement, "있던 업무");
        }

        flyway(MigrationVersion.fromVersion("2.175")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(text(statement, TASK.formatted("있던 업무"))).isEqualTo("TODO/-/-/-/0");
            insertAsOldServer(statement, "옛 서버 업무");
            assertThat(text(statement, TASK.formatted("옛 서버 업무"))).as("새 열을 모르는 서버의 입력").isEqualTo("TODO/-/-/-/0");

            assertRejected(statement, "dept_task_stts_cd = 'CLOSED'", "ck_tb_dept_task_info_stts_cd");
            assertRejected(statement, "ddln_ymd = '2026-1-1'", "ck_tb_dept_task_info_ddln_ymd");
            assertRejected(statement, "cmptn_dt = now()", "ck_tb_dept_task_info_cmptn_dt");
            assertThat(statement.executeUpdate("UPDATE tb_dept_task_info SET dept_task_stts_cd = 'DONE' WHERE dept_task_nm = '있던 업무'"))
                    .as("옮겨 온 완료 업무는 완료일시를 모를 수 있다").isOne();

            statement.executeUpdate("INSERT INTO tb_dept_task_cmnt (dept_task_sn, cmnt_cn, user_insd_idntfr, crt_dt, mdfcn_dt)"
                    + " SELECT dept_task_sn, '댓글', 'USRV2175', now(), now() FROM tb_dept_task_info WHERE dept_task_nm = '있던 업무'");
            assertThatThrownBy(() -> statement.executeUpdate("DELETE FROM tb_user_info WHERE esntl_id = 'USRV2175'"))
                    .as("쓴 사람을 비우지 않은 계정 삭제").isInstanceOf(SQLException.class)
                    .hasMessageContaining("fk_tb_dept_task_cmnt_tb_user_info");
            assertThatThrownBy(() -> statement.executeUpdate("INSERT INTO tb_dept_task_cmnt (dept_task_sn, cmnt_cn, crt_dt, mdfcn_dt)"
                    + " VALUES (-1, '없는 업무', now(), now())"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("fk_tb_dept_task_cmnt_tb_dept_task_info");
            statement.executeUpdate("DELETE FROM tb_dept_task_info WHERE dept_task_nm = '있던 업무'");
            assertThat(text(statement, "SELECT count(*) FROM tb_dept_task_cmnt")).isEqualTo("0");

            assertThat(text(statement, "SELECT string_agg(eng_abbr, ',' ORDER BY eng_abbr) FROM meta_standard_terms"
                    + " WHERE eng_abbr IN ('DEPT_TASK_STTS_CD', 'DEPT_TASK_CMNT_SN') AND deprecated_yn = 'N'"))
                    .isEqualTo("DEPT_TASK_CMNT_SN,DEPT_TASK_STTS_CD");
        }
    }

    private static void insertAsOldServer(Statement statement, String name) throws SQLException {
        statement.executeUpdate("INSERT INTO tb_dept_task_info (dept_task_nm, dept_task_cn, frst_rgtr_id, last_mdfr_id, crt_dt, mdfcn_dt)"
                + " VALUES ('" + name + "', '내용', 'v2175user', 'v2175user', now(), now())");
    }

    private static void assertRejected(Statement statement, String assignment, String constraint) {
        assertThatThrownBy(() -> statement.executeUpdate(
                "UPDATE tb_dept_task_info SET " + assignment + " WHERE dept_task_nm = '있던 업무'"))
                .isInstanceOf(SQLException.class).hasMessageContaining(constraint);
    }

    private static String text(Statement statement, String query) throws SQLException {
        try (ResultSet result = statement.executeQuery(query)) {
            assertThat(result.next()).as("질의가 행을 돌려주지 않았다: %s", query).isTrue();
            return result.getString(1);
        }
    }
}
