package nuri.api.schema;

import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * V2_188·V2_189(정기 점검)를 개인정보 조회 기록이 이미 쌓인 실제 PostgreSQL 에 적용해 본다.
 *
 * <p>새 권한이 아무에게도 가지 않는지, 지난 기록이 구분 전으로 남는지, 제약이 상태와 완료·취소의 어긋난 짝과 다른 종류의 판정을 막는지 본다.</p>
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@DisplayName("V2_188 정기 점검")
class AccessReviewMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    /** 두 시험이 한 DB 를 순서대로 쓰므로 하나로 잇는다 — 이관하기 전의 상태는 한 번밖에 만들 수 없다. */
    @Test
    @DisplayName("메뉴 표시만 더하고 새 권한은 배정하지 않으며, 지난 조회 기록은 구분 전으로 두고, 제약이 어긋난 값을 막는다")
    void addsTheMenuWithoutGrantingAnyoneAndGuardsTheNewTables() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.187")));
        Set<String> before;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("INSERT INTO tb_authrt_info (authrt_cd, authrt_nm, crt_dt, mdfcn_dt)"
                    + " VALUES ('ROLE_V2188', '기관이 만든 그룹', now(), now())");
            statement.executeUpdate("INSERT INTO tb_authrt_grnt_map (authrt_cd, authrt_type_cd, authrt_grnt_cd, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)"
                    + " VALUES ('ROLE_V2188', 'NAVIGATION', '9020100', 'SYSTEM', now(), 'SYSTEM', now())");
            statement.executeUpdate("INSERT INTO tb_privacy_log (dmnd_id, inq_dt, dmnd_user_id, crt_dt, mdfcn_dt) VALUES ('V2188', now(), 'v2188', now(), now())");
            before = grants(statement);
        }

        flyway(MigrationVersion.fromVersion("2.189")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            String menu = column(statement, "SELECT menu_sn::text FROM tb_menu_info WHERE modern_route = '/admin/security/reviews' AND up_menu_sn = 9020100").getFirst();
            Set<String> added = new TreeSet<>(grants(statement));
            added.removeAll(before);
            assertThat(grants(statement)).as("있던 배정은 그대로다").containsAll(before);
            assertThat(added).as("권한·보안을 보는 그룹에 메뉴 표시만 더한다").contains("ROLE_V2188:NAVIGATION:" + menu).allMatch(grant -> grant.endsWith(":NAVIGATION:" + menu));
            assertThat(column(statement, "SELECT authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd FROM tb_authrt_chg_hstry"
                    + " WHERE dmnd_idntfr = 'migration:2.188' AND chg_type_cd = 'ADD'")).as("더한 배정마다 이력 한 행").containsExactlyInAnyOrderElementsOf(added);
            assertThat(column(statement, "SELECT coalesce(dwnld_yn, '구분 전') FROM tb_privacy_log WHERE dmnd_id = 'V2188'")).containsExactly("구분 전");
            assertThat(column(statement, "SELECT convalidated::text FROM pg_constraint WHERE conname = 'ck_tb_privacy_log_dwnld_yn'")).containsExactly("true");
            assertRejected(statement, "INSERT INTO tb_privacy_log (dmnd_id, inq_dt, dwnld_yn, crt_dt, mdfcn_dt) VALUES ('V2188X', now(), 'X', now(), now())", "ck_tb_privacy_log_dwnld_yn");
            assertConstraints(statement);
        }
    }

    private static void assertConstraints(Statement statement) throws SQLException {
        statement.executeUpdate(review("'AUTHRT'", "NULL", "NULL", "'DOING'", "NULL", "NULL", "NULL"));
        statement.executeUpdate(review("'PRIVACY'", "'20261101'", "'20261130'", "'DOING'", "NULL", "NULL", "NULL"));
        assertRejected(statement, review("'LOGIN'", "NULL", "NULL", "'DOING'", "NULL", "NULL", "NULL"), "ck_tb_acs_chck_info_");
        assertRejected(statement, review("'PRIVACY'", "NULL", "NULL", "'DOING'", "NULL", "NULL", "NULL"), "ck_tb_acs_chck_info_inq_ymd");
        assertRejected(statement, review("'PRIVACY'", "'20261201'", "'20261130'", "'DOING'", "NULL", "NULL", "NULL"), "ck_tb_acs_chck_info_inq_ymd");
        assertRejected(statement, review("'AUTHRT'", "'20261101'", "'20261130'", "'DOING'", "NULL", "NULL", "NULL"), "ck_tb_acs_chck_info_inq_ymd");
        assertRejected(statement, review("'AUTHRT'", "NULL", "NULL", "'DONE'", "now()", "NULL", "NULL"), "ck_tb_acs_chck_info_chck_cmptn_dt");
        assertRejected(statement, review("'AUTHRT'", "NULL", "NULL", "'DOING'", "NULL", "'hash'", "NULL"), "ck_tb_acs_chck_info_chck_cmptn_dt");
        assertRejected(statement, review("'AUTHRT'", "NULL", "NULL", "'RTRCN'", "NULL", "NULL", "NULL"), "ck_tb_acs_chck_info_rtrcn_dt");
        assertThat(statement.executeUpdate(review("'AUTHRT'", "NULL", "NULL", "'DONE'", "now()", "'hash'", "NULL"))).isOne();
        assertThat(statement.executeUpdate(review("'AUTHRT'", "NULL", "NULL", "'RTRCN'", "NULL", "NULL", "now()"))).isOne();

        statement.executeUpdate(target("AUTHRT", "'ROLE_USER', 0, NULL, NULL, NULL, NULL", "NULL", "NULL"));
        statement.executeUpdate(target("PRIVACY", "NULL, NULL, 1, 0, 0, 0", "NULL", "NULL"));
        assertRejected(statement, target("AUTHRT", "'ROLE_USER', 0, 1, 0, 0, 0", "NULL", "NULL"), "ck_tb_acs_chck_trgt_authrt_cd");
        assertRejected(statement, target("PRIVACY", "NULL, NULL, 1, NULL, 0, 0", "NULL", "NULL"), "ck_tb_acs_chck_trgt_authrt_cd");
        assertRejected(statement, target("AUTHRT", "'ROLE_USER', 0, NULL, NULL, NULL, NULL", "'CLEAR'", "'admin'"), "ck_tb_acs_chck_trgt_jgmt_cd");
        assertRejected(statement, target("PRIVACY", "NULL, NULL, 1, 0, 0, 0", "'REVOKE'", "'admin'"), "ck_tb_acs_chck_trgt_jgmt_cd");
        assertRejected(statement, target("AUTHRT", "'ROLE_USER', 0, NULL, NULL, NULL, NULL", "'KEEP'", "NULL"), "ck_tb_acs_chck_trgt_jgmt_dt");
        assertRejected(statement, "DELETE FROM tb_acs_chck_info", "fk_tb_acs_chck_trgt_tb_acs_chck_info");
    }

    private static String review(String type, String from, String to, String status, String completed, String hash, String cancelled) {
        return "INSERT INTO tb_acs_chck_info (chck_nm, chck_se_cd, inq_bgng_ymd, inq_end_ymd, chck_stts_cd, chck_crtr_cn, chck_pic_nm, chck_bgng_dt,"
                + " chck_cmptn_dt, snths_jgmt_cn, hash_vl, rtrcn_dt, rtrcn_rsn, crt_dt, mdfcn_dt) VALUES ('점검', " + type + ", " + from + ", " + to + ", "
                + status + ", '범위', '담당', now(), " + completed + ", '의견', " + hash + ", " + cancelled + ", '사유', now(), now())";
    }

    private static String target(String type, String values, String decision, String decider) {
        return "INSERT INTO tb_acs_chck_trgt (acs_chck_sn, user_id, authrt_cd, authrt_chg_hstry_sn, inq_nocs, dwnld_cnt, ovtm_inq_nocs, etc_nocs,"
                + " jgmt_cd, jgmt_dt, jgmt_user_id, crt_dt, mdfcn_dt) SELECT min(acs_chck_sn), 'v2188', " + values + ", " + decision + ", "
                + ("NULL".equals(decision) ? "NULL" : "now()") + ", " + decider + ", now(), now() FROM tb_acs_chck_info WHERE chck_se_cd = '" + type + "'";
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
}
