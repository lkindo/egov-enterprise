package nuri.api.schema;

import java.sql.SQLException;
import java.sql.Statement;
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

    private static final String GRANTS = "SELECT coalesce(string_agg(authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd, ','"
            + " ORDER BY authrt_cd, authrt_type_cd, authrt_grnt_cd), '') FROM tb_authrt_grnt_map";

    @Test
    @DisplayName("관리자가 바꿔 둔 그룹과 메뉴 배정을 지키며 새 권한과 메뉴를 이력과 함께 더한다")
    void addsGrantsAndMenusWithoutUndoingWhatTheAdministratorChanged() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.177")));
        String before;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd = 'ROLE_USER' AND authrt_type_cd = 'NAVIGATION'"
                    + " AND authrt_grnt_cd = '1000000'");
            statement.executeUpdate("INSERT INTO tb_authrt_info (authrt_cd, authrt_nm, crt_dt, mdfcn_dt)"
                    + " VALUES ('ROLE_V2178', '기관이 만든 그룹', now(), now())");
            statement.executeUpdate("INSERT INTO tb_authrt_grnt_map (authrt_cd, authrt_type_cd, authrt_grnt_cd, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)"
                    + " VALUES ('ROLE_V2178', 'NAVIGATION', '1000000', 'SYSTEM', now(), 'SYSTEM', now()),"
                    + " ('ROLE_V2178', 'OPERATION', 'SCHEDULE_READ', 'SYSTEM', now(), 'SYSTEM', now())");
            before = text(statement, GRANTS);
        }

        flyway(MigrationVersion.fromVersion("2.178")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(text(statement, GRANTS).split(",")).as("있던 배정은 하나도 사라지지 않는다").contains(before.split(","));
            assertThat(groupsHolding(statement, "OPERATION", "'RSVT_READ', 'RSVT_CREATE', 'RSVT_UPDATE'")).isEqualTo("ROLE_ADMIN:3,ROLE_SYSTEM:3,ROLE_USER:3");
            assertThat(groupsHolding(statement, "OPERATION", "'RSRC_READ', 'RSRC_CREATE', 'RSRC_UPDATE'")).isEqualTo("ROLE_ADMIN:3,ROLE_SYSTEM:3");
            assertThat(groupsHolding(statement, "OPERATION", "'RSVT_READ_ALL', 'RSVT_UPDATE_ALL'")).as("남의 예약을 보는 권한").isEmpty();
            assertThat(groupsHolding(statement, "NAVIGATION", menu("/reservations"))).as("나의 업무를 보는 그룹만")
                    .isEqualTo("ROLE_ADMIN:1,ROLE_V2178:1");
            assertThat(groupsHolding(statement, "NAVIGATION", menu("/admin/operation/resources"))).isEqualTo("ROLE_ADMIN:1");
            assertThat(text(statement, "SELECT count(*) FROM tb_authrt_chg_hstry WHERE dmnd_idntfr = 'migration:2.178' AND chg_type_cd = 'ADD'"))
                    .as("더한 배정마다 이력 한 행").isEqualTo("18");
            assertThat(text(statement, "SELECT string_agg(eng_abbr, ',' ORDER BY eng_abbr) FROM meta_standard_terms WHERE deprecated_yn = 'N'"
                    + " AND eng_abbr IN ('RSRC_SN', 'RSRC_SE_CD', 'RSRC_PSTN_NM', 'RSVT_SN', 'BKR_ID')"))
                    .isEqualTo("BKR_ID,RSRC_PSTN_NM,RSRC_SE_CD,RSRC_SN,RSVT_SN");
        }
    }

    @Test
    @DisplayName("제약이 어긋난 자원과 예약을 막고, 계정을 지우면 그 사람의 예약만 지워진다")
    void constraintsGuardResourcesAndReservations() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.178")));
        try (var connection = openConnection(); var statement = connection.createStatement()) {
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
            assertThat(text(statement, "SELECT string_agg(bkr_id, ',') FROM tb_rsvt_info")).isEqualTo("USRV2178B");
        }
    }

    private static String resource(String type, String name) {
        return "INSERT INTO tb_rsrc_info (rsrc_se_cd, rsrc_nm, crt_dt, mdfcn_dt) VALUES ('" + type + "', '" + name + "', now(), now())";
    }

    private static String reservation(String booker, String begin, String end) {
        return "INSERT INTO tb_rsvt_info (rsrc_sn, bkr_id, rsvt_nm, rsvt_bgng_dt, rsvt_end_dt, crt_dt, mdfcn_dt)"
                + " SELECT rsrc_sn, '" + booker + "', '회의', timestamp '2027-01-04 " + begin + "', timestamp '2027-01-04 " + end + "', now(), now()"
                + " FROM tb_rsrc_info WHERE rsrc_se_cd = 'ROOM'";
    }

    private static String menu(String route) {
        return "SELECT menu_sn::text FROM tb_menu_info WHERE modern_route = '" + route + "'";
    }

    private static String groupsHolding(Statement statement, String type, String codes) throws SQLException {
        return text(statement, "SELECT coalesce(string_agg(authrt_cd || ':' || held, ',' ORDER BY authrt_cd), '') FROM (SELECT authrt_cd, count(*) AS held"
                + " FROM tb_authrt_grnt_map WHERE authrt_type_cd = '" + type + "' AND authrt_grnt_cd IN (" + codes + ") GROUP BY authrt_cd) g");
    }

    private static void assertRejected(Statement statement, String sql, String constraint) {
        assertThatThrownBy(() -> statement.executeUpdate(sql)).isInstanceOf(SQLException.class).hasMessageContaining(constraint);
    }

    private static String text(Statement statement, String query) throws SQLException {
        try (var result = statement.executeQuery(query)) {
            assertThat(result.next()).as("질의가 행을 돌려주지 않았다: %s", query).isTrue();
            return result.getString(1);
        }
    }
}
