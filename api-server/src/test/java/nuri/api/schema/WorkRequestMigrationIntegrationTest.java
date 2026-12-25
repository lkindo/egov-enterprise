package nuri.api.schema;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * V2_184(업무 요청 창구)를 관리자가 권한과 메뉴를 이미 바꿔 둔 실제 PostgreSQL 에 적용해 본다.
 *
 * <p>새 배정이 관리자가 정한 메뉴 표시를 되돌리지 않는지, 모든 요청을 보는 권한이 아무에게도 가지 않는지, 더한 것마다 이력이 남는지,
 * 제약이 상태와 담당자·완료일시의 어긋난 짝을 막는지 본다.</p>
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@DisplayName("V2_184 업무 요청 창구")
class WorkRequestMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final List<String> OPERATIONS = List.of(
            "ROLE_ADMIN:TASK_DMND_READ", "ROLE_ADMIN:TASK_DMND_CREATE", "ROLE_ADMIN:TASK_DMND_UPDATE",
            "ROLE_ADMIN:DMND_CNTER_READ", "ROLE_ADMIN:DMND_CNTER_CREATE", "ROLE_ADMIN:DMND_CNTER_UPDATE",
            "ROLE_SYSTEM:TASK_DMND_READ", "ROLE_SYSTEM:TASK_DMND_CREATE", "ROLE_SYSTEM:TASK_DMND_UPDATE",
            "ROLE_SYSTEM:DMND_CNTER_READ", "ROLE_SYSTEM:DMND_CNTER_CREATE", "ROLE_SYSTEM:DMND_CNTER_UPDATE",
            "ROLE_USER:TASK_DMND_READ", "ROLE_USER:TASK_DMND_CREATE", "ROLE_USER:TASK_DMND_UPDATE");

    /** 두 시험이 한 DB 를 순서대로 쓰므로 하나로 잇는다 — 이관하기 전의 상태는 한 번밖에 만들 수 없다. */
    @Test
    @DisplayName("관리자가 바꿔 둔 그룹과 메뉴 배정을 그대로 둔 채 정한 것만 더하고, 제약이 어긋난 값을 막는다")
    void addsOnlyTheDecidedGrantsAndGuardsTheNewTables() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.183")));
        Set<String> before;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd = 'ROLE_USER' AND authrt_type_cd = 'NAVIGATION'"
                    + " AND authrt_grnt_cd = '1000000'");
            statement.executeUpdate("INSERT INTO tb_authrt_info (authrt_cd, authrt_nm, crt_dt, mdfcn_dt)"
                    + " VALUES ('ROLE_V2184', '기관이 만든 그룹', now(), now())");
            statement.executeUpdate("INSERT INTO tb_authrt_grnt_map (authrt_cd, authrt_type_cd, authrt_grnt_cd, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)"
                    + " VALUES ('ROLE_V2184', 'NAVIGATION', '1000000', 'SYSTEM', now(), 'SYSTEM', now()),"
                    + " ('ROLE_V2184', 'OPERATION', 'SCHEDULE_READ', 'SYSTEM', now(), 'SYSTEM', now())");
            before = grants(statement);
        }

        flyway(MigrationVersion.fromVersion("2.184")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            String asking = menu(statement, "/requests");
            String managing = menu(statement, "/admin/operation/request-desks");
            Set<String> added = new TreeSet<>();
            OPERATIONS.forEach(grant -> added.add(grant.replace(":", ":OPERATION:")));
            added.addAll(List.of("ROLE_ADMIN:NAVIGATION:" + asking, "ROLE_V2184:NAVIGATION:" + asking, "ROLE_ADMIN:NAVIGATION:" + managing));
            Set<String> expected = new TreeSet<>(before);
            expected.addAll(added);

            assertThat(grants(statement)).as("관리자가 지운 배정은 되살아나지 않고, 모든 요청을 보는 권한은 아무에게도 가지 않는다").isEqualTo(expected);
            assertThat(column(statement, "SELECT authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd FROM tb_authrt_chg_hstry"
                    + " WHERE dmnd_idntfr = 'migration:2.184' AND chg_type_cd = 'ADD'")).as("더한 배정마다 이력 한 행").containsExactlyInAnyOrderElementsOf(added);
            assertThat(column(statement, "SELECT eng_abbr FROM meta_standard_terms WHERE deprecated_yn = 'N' AND eng_abbr IN ('DMND_CNTER_SN',"
                    + " 'DMND_CNTER_NM', 'DMND_CNTER_EXPLN', 'DMND_CNTER_CHG_HSTRY_SN', 'TASK_DMND_SN', 'DMND_STTS_CD', 'TASK_DMND_PRCS_HSTRY_SN')")).hasSize(7);

            for (String seed : List.of("/db/migration/R__seed_framework.sql", "/db/migration/R__zz_seed_base_admin.sql")) {
                statement.execute(resourceText(seed));
            }
            assertThat(grants(statement)).as("반복 시드를 다시 돌려도 관리자가 정한 배정이 바뀌지 않는다").isEqualTo(expected);

            assertConstraints(statement);
        }
    }

    private static void assertConstraints(Statement statement) throws SQLException {
        statement.executeUpdate("INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn)"
                + " VALUES ('USRV2184A', 'v2184a', 'unusable', '요청자', 'P', 'N'), ('USRV2184B', 'v2184b', 'unusable', '담당자', 'P', 'N')");
        statement.executeUpdate("INSERT INTO tb_dmnd_cnter_info (dmnd_cnter_nm, crt_dt, mdfcn_dt) VALUES ('전산 지원', now(), now())");
        assertRejected(statement, "INSERT INTO tb_dmnd_cnter_info (dmnd_cnter_nm, use_yn, crt_dt, mdfcn_dt) VALUES ('전산 지원', 'N', now(), now())",
                "uk_tb_dmnd_cnter_info_dmnd_cnter_nm");
        assertRejected(statement, "INSERT INTO tb_dmnd_cnter_info (dmnd_cnter_nm, crt_dt, mdfcn_dt) VALUES ('  ', now(), now())", "ck_tb_dmnd_cnter_info_dmnd_cnter_nm");
        statement.executeUpdate("INSERT INTO tb_dmnd_cnter_pic (dmnd_cnter_sn, pic_id, crt_dt, mdfcn_dt) SELECT dmnd_cnter_sn, 'USRV2184B', now(), now() FROM tb_dmnd_cnter_info");

        statement.executeUpdate(request("'WAIT'", "NULL", "NULL", "NULL"));
        assertRejected(statement, request("'HOLD'", "NULL", "NULL", "NULL"), "ck_tb_task_dmnd_info_dmnd_stts_cd");
        assertRejected(statement, request("'WAIT'", "'USRV2184B'", "NULL", "NULL"), "ck_tb_task_dmnd_info_pic_id");
        assertRejected(statement, request("'DOING'", "NULL", "now()", "NULL"), "ck_tb_task_dmnd_info_pic_id");
        assertRejected(statement, request("'DOING'", "'USRV2184B'", "NULL", "NULL"), "ck_tb_task_dmnd_info_rcpt_dt");
        assertRejected(statement, request("'DONE'", "'USRV2184B'", "now()", "NULL"), "ck_tb_task_dmnd_info_cmptn_dt");
        assertRejected(statement, request("'DOING'", "'USRV2184B'", "now()", "now()"), "ck_tb_task_dmnd_info_cmptn_dt");
        assertThat(statement.executeUpdate(request("'WAIT'", "NULL", "now()", "NULL"))).as("맡았다가 돌아온 요청").isOne();
        assertThat(statement.executeUpdate(request("'DONE'", "NULL", "now()", "now()"))).as("담당자의 계정이 지워진 요청").isOne();

        statement.executeUpdate(record("'TALK'", "'말'", "NULL"));
        assertRejected(statement, record("'TALK'", "NULL", "NULL"), "ck_tb_task_dmnd_prcs_hstry_prcs_cn");
        assertRejected(statement, record("'TALK'", "'남은 말'", "now()"), "ck_tb_task_dmnd_prcs_hstry_del_dt");
        assertRejected(statement, record("'RJCT'", "NULL", "now()"), "ck_tb_task_dmnd_prcs_hstry_del_dt");
        assertRejected(statement, record("'NOTE'", "'x'", "NULL"), "ck_tb_task_dmnd_prcs_hstry_prcs_se_cd");
        assertThat(statement.executeUpdate(record("'TALK'", "NULL", "now()"))).as("지운 말").isPositive();
        assertThat(statement.executeUpdate(record("'RQST'", "NULL", "NULL"))).as("내용이 없는 처리 기록").isPositive();

        assertRejected(statement, "DELETE FROM tb_dmnd_cnter_info", "fk_tb_");
        assertRejected(statement, "DELETE FROM tb_user_info WHERE esntl_id = 'USRV2184B'", "fk_tb_dmnd_cnter_pic_tb_user_info");
        assertRejected(statement, "DELETE FROM tb_user_info WHERE esntl_id = 'USRV2184A'", "fk_tb_task_dmnd_info_dmnd_user_id");
    }

    private static String request(String status, String handler, String received, String completed) {
        return "INSERT INTO tb_task_dmnd_info (dmnd_cnter_sn, dmnd_user_id, dmnd_ttl, dmnd_cn, dmnd_stts_cd, pic_id, rcpt_dt, cmptn_dt, crt_dt, mdfcn_dt)"
                + " SELECT dmnd_cnter_sn, 'USRV2184A', '노트북', '내용', " + status + ", " + handler + ", " + received + ", " + completed + ", now(), now()"
                + " FROM tb_dmnd_cnter_info";
    }

    private static String record(String type, String content, String deleted) {
        return "INSERT INTO tb_task_dmnd_prcs_hstry (task_dmnd_sn, dmnd_cnter_sn, prcs_se_cd, prcs_cn, del_dt, crt_dt, mdfcn_dt)"
                + " SELECT task_dmnd_sn, dmnd_cnter_sn, " + type + ", " + content + ", " + deleted + ", now(), now() FROM tb_task_dmnd_info";
    }

    private static String menu(Statement statement, String route) throws SQLException {
        return column(statement, "SELECT menu_sn::text FROM tb_menu_info WHERE modern_route = '" + route + "'").getFirst();
    }

    private static Set<String> grants(Statement statement) throws SQLException {
        return new TreeSet<>(column(statement, "SELECT authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd FROM tb_authrt_grnt_map"));
    }

    private static void assertRejected(Statement statement, String sql, String constraint) {
        assertThatThrownBy(() -> statement.executeUpdate(sql)).isInstanceOf(SQLException.class).hasMessageContaining(constraint);
    }

    private static List<String> column(Statement statement, String query) throws SQLException {
        List<String> values = new ArrayList<>();
        try (var result = statement.executeQuery(query)) {
            while (result.next()) {
                values.add(result.getString(1));
            }
        }
        return values;
    }

    private static String resourceText(String path) throws IOException {
        try (var stream = Objects.requireNonNull(WorkRequestMigrationIntegrationTest.class.getResourceAsStream(path), path)) {
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
