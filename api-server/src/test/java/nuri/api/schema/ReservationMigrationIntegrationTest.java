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
 * V2_178(회의실·차량 예약)을 관리자가 권한과 메뉴를 이미 바꿔 둔 실제 PostgreSQL 에 적용해 본다.
 *
 * <p>새 배정이 관리자가 정한 메뉴 표시를 되돌리지 않는지, 남의 예약을 보는 권한이 아무에게도 가지 않는지, 더한 것마다 이력이
 * 남는지, 제약이 잘못된 값을 막는지 본다. 바꾸지 않은 DB 의 결과는 {@link MenuInformationArchitectureMigrationIntegrationTest} 가 본다.</p>
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@DisplayName("V2_178 회의실·차량 예약")
class ReservationMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final List<String> OPERATIONS = List.of(
            "ROLE_ADMIN:RSVT_READ", "ROLE_ADMIN:RSVT_CREATE", "ROLE_ADMIN:RSVT_UPDATE", "ROLE_ADMIN:RSRC_READ", "ROLE_ADMIN:RSRC_CREATE", "ROLE_ADMIN:RSRC_UPDATE",
            "ROLE_SYSTEM:RSVT_READ", "ROLE_SYSTEM:RSVT_CREATE", "ROLE_SYSTEM:RSVT_UPDATE", "ROLE_SYSTEM:RSRC_READ", "ROLE_SYSTEM:RSRC_CREATE", "ROLE_SYSTEM:RSRC_UPDATE",
            "ROLE_USER:RSVT_READ", "ROLE_USER:RSVT_CREATE", "ROLE_USER:RSVT_UPDATE");

    /** 두 시험이 한 DB 를 순서대로 쓰므로 하나로 잇는다 — 이관하기 전의 상태는 한 번밖에 만들 수 없다. */
    @Test
    @DisplayName("관리자가 바꿔 둔 그룹과 메뉴 배정을 그대로 둔 채 정한 것만 더하고, 제약이 어긋난 값을 막는다")
    void addsOnlyTheDecidedGrantsAndGuardsTheNewTables() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.177")));
        Set<String> before;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd = 'ROLE_USER' AND authrt_type_cd = 'NAVIGATION'"
                    + " AND authrt_grnt_cd = '1000000'");
            statement.executeUpdate("INSERT INTO tb_authrt_info (authrt_cd, authrt_nm, crt_dt, mdfcn_dt)"
                    + " VALUES ('ROLE_V2178', '기관이 만든 그룹', now(), now())");
            statement.executeUpdate("INSERT INTO tb_authrt_grnt_map (authrt_cd, authrt_type_cd, authrt_grnt_cd, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)"
                    + " VALUES ('ROLE_V2178', 'NAVIGATION', '1000000', 'SYSTEM', now(), 'SYSTEM', now()),"
                    + " ('ROLE_V2178', 'OPERATION', 'SCHEDULE_READ', 'SYSTEM', now(), 'SYSTEM', now())");
            before = grants(statement);
        }

        flyway(MigrationVersion.fromVersion("2.178")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            String booking = menu(statement, "/reservations");
            String resources = menu(statement, "/admin/operation/resources");
            Set<String> added = new TreeSet<>();
            OPERATIONS.forEach(grant -> added.add(grant.replace(":", ":OPERATION:")));
            added.addAll(List.of("ROLE_ADMIN:NAVIGATION:" + booking, "ROLE_V2178:NAVIGATION:" + booking, "ROLE_ADMIN:NAVIGATION:" + resources));
            Set<String> expected = new TreeSet<>(before);
            expected.addAll(added);

            assertThat(grants(statement)).as("관리자가 지운 배정은 되살아나지 않고, 남의 예약을 보는 권한은 아무에게도 가지 않는다").isEqualTo(expected);
            assertThat(column(statement, "SELECT authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd FROM tb_authrt_chg_hstry"
                    + " WHERE dmnd_idntfr = 'migration:2.178' AND chg_type_cd = 'ADD'")).as("더한 배정마다 이력 한 행").containsExactlyInAnyOrderElementsOf(added);
            assertThat(column(statement, "SELECT eng_abbr FROM meta_standard_terms WHERE deprecated_yn = 'N'"
                    + " AND eng_abbr IN ('RSRC_SN', 'RSRC_SE_CD', 'RSRC_PSTN_NM', 'RSVT_SN', 'BKR_ID')")).hasSize(5);

            for (String seed : List.of("/db/migration/R__seed_framework.sql", "/db/migration/R__zz_seed_base_admin.sql")) {
                statement.execute(resourceText(seed));
            }
            assertThat(grants(statement)).as("반복 시드를 다시 돌려도 관리자가 정한 배정이 바뀌지 않는다").isEqualTo(expected);

            assertConstraints(statement);
        }
    }

    private static void assertConstraints(Statement statement) throws SQLException {
        statement.executeUpdate("INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn)"
                + " VALUES ('USRV2178A', 'v2178a', 'unusable', '예약자', 'P', 'N'), ('USRV2178B', 'v2178b', 'unusable', '다른 사람', 'P', 'N')");
        statement.executeUpdate(resource("ROOM", "대회의실"));
        assertRejected(statement, resource("ROOM", "대회의실"), "uk_tb_rsrc_info_rsrc_se_cd_rsrc_nm");
        assertRejected(statement, resource("DESK", "책상"), "ck_tb_rsrc_info_rsrc_se_cd");
        assertThat(statement.executeUpdate(resource("VHCL", "대회의실"))).as("구분이 다르면 같은 이름을 쓸 수 있다").isOne();

        statement.executeUpdate(reservation("USRV2178A", "10:00", "11:00"));
        statement.executeUpdate(reservation("USRV2178B", "13:00", "14:00"));
        assertRejected(statement, reservation("USRV2178A", "12:00", "12:00"), "ck_tb_rsvt_info_rsvt_dt_order");
        assertRejected(statement, "UPDATE tb_rsvt_info SET rtrcn_rsn = '사유만'", "ck_tb_rsvt_info_rtrcn_rsn");
        assertRejected(statement, "DELETE FROM tb_rsrc_info WHERE rsrc_se_cd = 'ROOM'", "fk_tb_rsvt_info_tb_rsrc_info");

        statement.executeUpdate("DELETE FROM tb_user_info WHERE esntl_id = 'USRV2178A'");
        assertThat(column(statement, "SELECT bkr_id FROM tb_rsvt_info")).as("계정을 지우면 그 사람의 예약만 지워진다").containsExactly("USRV2178B");
    }

    private static String resource(String type, String name) {
        return "INSERT INTO tb_rsrc_info (rsrc_se_cd, rsrc_nm, crt_dt, mdfcn_dt) VALUES ('" + type + "', '" + name + "', now(), now())";
    }

    private static String reservation(String booker, String begin, String end) {
        return "INSERT INTO tb_rsvt_info (rsrc_sn, bkr_id, rsvt_nm, rsvt_bgng_dt, rsvt_end_dt, crt_dt, mdfcn_dt)"
                + " SELECT rsrc_sn, '" + booker + "', '회의', timestamp '2027-01-04 " + begin + "', timestamp '2027-01-04 " + end + "', now(), now()"
                + " FROM tb_rsrc_info WHERE rsrc_se_cd = 'ROOM'";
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
        try (var stream = Objects.requireNonNull(ReservationMigrationIntegrationTest.class.getResourceAsStream(path), path)) {
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
