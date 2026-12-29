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
 * V2_191(회의록)을 관리자가 권한과 메뉴를 이미 바꿔 둔 실제 PostgreSQL 에 적용해 본다.
 *
 * <p>새 배정이 관리자가 정한 메뉴 표시를 되돌리지 않는지, 모든 회의록을 보는 권한이 아무에게도 가지 않는지, 더한 것마다 이력이 남는지, 제약이 상태와
 * 확정일시의 어긋난 짝을 막는지 본다.</p>
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@DisplayName("V2_191 회의록")
class MeetingMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    /** 두 시험이 한 DB 를 순서대로 쓰므로 하나로 잇는다 — 이관하기 전의 상태는 한 번밖에 만들 수 없다. */
    @Test
    @DisplayName("관리자가 바꿔 둔 그룹과 메뉴 배정을 그대로 둔 채 정한 것만 더하고, 제약이 어긋난 값을 막는다")
    void addsOnlyTheDecidedGrantsAndGuardsTheNewTables() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.190")));
        Set<String> before;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd = 'ROLE_USER' AND authrt_type_cd = 'NAVIGATION'"
                    + " AND authrt_grnt_cd = '1000000'");
            statement.executeUpdate("INSERT INTO tb_authrt_info (authrt_cd, authrt_nm, crt_dt, mdfcn_dt) VALUES ('ROLE_V2191', '기관이 만든 그룹', now(), now())");
            statement.executeUpdate("INSERT INTO tb_authrt_grnt_map (authrt_cd, authrt_type_cd, authrt_grnt_cd, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)"
                    + " VALUES ('ROLE_V2191', 'NAVIGATION', '1000000', 'SYSTEM', now(), 'SYSTEM', now())");
            before = grants(statement);
        }

        flyway(MigrationVersion.fromVersion("2.191")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            String menu = column(statement, "SELECT menu_sn::text FROM tb_menu_info WHERE modern_route = '/meetings'").getFirst();
            Set<String> added = new TreeSet<>();
            for (String group : List.of("ROLE_ADMIN", "ROLE_SYSTEM", "ROLE_USER")) {
                for (String action : List.of("READ", "CREATE", "UPDATE", "DELETE")) {
                    added.add(group + ":OPERATION:MTG_" + action);
                }
            }
            added.addAll(List.of("ROLE_ADMIN:NAVIGATION:" + menu, "ROLE_V2191:NAVIGATION:" + menu));
            Set<String> expected = new TreeSet<>(before);
            expected.addAll(added);

            assertThat(grants(statement)).as("관리자가 지운 배정은 되살아나지 않고, 모든 회의록을 보는 권한은 아무에게도 가지 않는다").isEqualTo(expected);
            assertThat(column(statement, "SELECT authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd FROM tb_authrt_chg_hstry"
                    + " WHERE dmnd_idntfr = 'migration:2.191' AND chg_type_cd = 'ADD'")).as("더한 배정마다 이력 한 행").containsExactlyInAnyOrderElementsOf(added);

            for (String seed : List.of("/db/migration/R__seed_framework.sql", "/db/migration/R__zz_seed_base_admin.sql")) {
                statement.execute(resourceText(seed));
            }
            assertThat(grants(statement)).as("반복 시드를 다시 돌려도 관리자가 정한 배정이 바뀌지 않는다").isEqualTo(expected);

            assertConstraints(statement);
        }
    }

    private static void assertConstraints(Statement statement) throws SQLException {
        statement.executeUpdate("INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn) VALUES ('USRV2191A', 'v2191a', 'unusable', '작성자', 'P', 'N')");
        statement.executeUpdate(meeting("'주간'", "'1100'", "'DRAFT'", "0", "NULL"));
        assertRejected(statement, meeting("' '", "'1100'", "'DRAFT'", "0", "NULL"), "ck_tb_mtg_info_mtg_nm");
        assertRejected(statement, meeting("'주간'", "'1000'", "'DRAFT'", "0", "NULL"), "ck_tb_mtg_info_mtg_end_hm");
        assertRejected(statement, meeting("'주간'", "'1100'", "'OPEN'", "0", "NULL"), "ck_tb_mtg_info_mtg_stts_cd");
        assertRejected(statement, meeting("'주간'", "'1100'", "'CFMTN'", "1", "NULL"), "ck_tb_mtg_info_cfmtn_dt");
        assertRejected(statement, meeting("'주간'", "'1100'", "'CFMTN'", "0", "now()"), "ck_tb_mtg_info_cfmtn_dt");
        assertRejected(statement, meeting("'주간'", "'1100'", "'DRAFT'", "1", "now()"), "ck_tb_mtg_info_cfmtn_dt");
        assertThat(statement.executeUpdate(meeting("'다시 연 회의'", "'1100'", "'DRAFT'", "2", "NULL"))).isOne();

        statement.executeUpdate("INSERT INTO tb_mtg_atd (mtg_sn, user_insd_idntfr, crt_dt, mdfcn_dt) SELECT mtg_sn, 'USRV2191A', now(), now() FROM tb_mtg_info");
        assertRejected(statement, "INSERT INTO tb_mtg_agnd (mtg_sn, sort_seq, agnd_nm, crt_dt, mdfcn_dt) SELECT mtg_sn, 1, ' ', now(), now() FROM tb_mtg_info", "ck_tb_mtg_agnd_agnd_nm");
        assertRejected(statement, "INSERT INTO tb_mtg_todo (mtg_sn, sort_seq, todo_nm, crt_dt, mdfcn_dt) SELECT mtg_sn, 1, ' ', now(), now() FROM tb_mtg_info", "ck_tb_mtg_todo_todo_nm");
        assertRejected(statement, change("'REOPEN'", "NULL"), "ck_tb_mtg_chg_hstry_chg_rsn");
        assertRejected(statement, change("'EDIT'", "'x'"), "ck_tb_mtg_chg_hstry_chg_type_cd");
        assertThat(statement.executeUpdate(change("'CFMTN'", "NULL"))).isPositive();
        assertRejected(statement, "DELETE FROM tb_mtg_info", "fk_tb_mtg_");
        assertRejected(statement, "DELETE FROM tb_user_info WHERE esntl_id = 'USRV2191A'", "fk_tb_mtg_");
    }

    private static String meeting(String name, String end, String status, String round, String confirmed) {
        return "INSERT INTO tb_mtg_info (user_insd_idntfr, mtg_nm, mtg_ymd, mtg_bgng_hm, mtg_end_hm, mtg_stts_cd, cfmtn_cycl, cfmtn_dt, crt_dt, mdfcn_dt)"
                + " VALUES ('USRV2191A', " + name + ", '20270105', '1000', " + end + ", " + status + ", " + round + ", " + confirmed + ", now(), now())";
    }

    private static String change(String type, String reason) {
        return "INSERT INTO tb_mtg_chg_hstry (mtg_sn, chg_type_cd, cfmtn_cycl, chg_rsn, crt_dt, mdfcn_dt) SELECT mtg_sn, " + type + ", 1, " + reason + ", now(), now() FROM tb_mtg_info";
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
        try (var stream = Objects.requireNonNull(MeetingMigrationIntegrationTest.class.getResourceAsStream(path), path)) {
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
