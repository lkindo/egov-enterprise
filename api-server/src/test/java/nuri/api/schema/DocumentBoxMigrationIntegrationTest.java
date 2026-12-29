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
 * V2_192(문서함)를 관리자가 권한과 메뉴를 이미 바꿔 둔 실제 PostgreSQL 에 적용해 본다.
 *
 * <p>새 배정이 관리자가 정한 메뉴 표시를 되돌리지 않는지, 문서함을 관리하는 권한이 일반 사용자에게 가지 않는지, 더한 것마다 이력이 남는지, 제약이 대상과
 * 폴더와 버전의 어긋난 값을 막는지 본다.</p>
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@DisplayName("V2_192 문서함")
class DocumentBoxMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    /** 두 시험이 한 DB 를 순서대로 쓰므로 하나로 잇는다 — 이관하기 전의 상태는 한 번밖에 만들 수 없다. */
    @Test
    @DisplayName("관리자가 바꿔 둔 그룹과 메뉴 배정을 그대로 둔 채 정한 것만 더하고, 제약이 어긋난 값을 막는다")
    void addsOnlyTheDecidedGrantsAndGuardsTheNewTables() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.191")));
        Set<String> before;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd = 'ROLE_USER' AND authrt_type_cd = 'NAVIGATION'"
                    + " AND authrt_grnt_cd = '1000000'");
            statement.executeUpdate("INSERT INTO tb_authrt_info (authrt_cd, authrt_nm, crt_dt, mdfcn_dt) VALUES ('ROLE_V2192', '기관이 만든 그룹', now(), now())");
            statement.executeUpdate("INSERT INTO tb_authrt_grnt_map (authrt_cd, authrt_type_cd, authrt_grnt_cd, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)"
                    + " VALUES ('ROLE_V2192', 'NAVIGATION', '2030000', 'SYSTEM', now(), 'SYSTEM', now())");
            before = grants(statement);
        }

        flyway(MigrationVersion.fromVersion("2.192")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            String documents = menu(statement, "/documents");
            String administration = menu(statement, "/admin/operation/document-boxes");
            Set<String> added = new TreeSet<>();
            for (String action : List.of("READ", "CREATE", "UPDATE", "DELETE")) {
                List.of("ROLE_ADMIN", "ROLE_SYSTEM", "ROLE_USER").forEach(group -> added.add(group + ":OPERATION:DOC_" + action));
                List.of("ROLE_ADMIN", "ROLE_SYSTEM").forEach(group -> added.add(group + ":OPERATION:DOC_BOX_" + action));
            }
            added.addAll(List.of("ROLE_ADMIN:NAVIGATION:" + documents, "ROLE_ADMIN:NAVIGATION:" + administration, "ROLE_V2192:NAVIGATION:" + administration));
            Set<String> expected = new TreeSet<>(before);
            expected.addAll(added);

            assertThat(grants(statement)).as("관리자가 지운 배정은 되살아나지 않는다").isEqualTo(expected);
            assertThat(column(statement, "SELECT authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd FROM tb_authrt_chg_hstry"
                    + " WHERE dmnd_idntfr = 'migration:2.192' AND chg_type_cd = 'ADD'")).as("더한 배정마다 이력 한 행").containsExactlyInAnyOrderElementsOf(added);

            for (String seed : List.of("/db/migration/R__seed_framework.sql", "/db/migration/R__zz_seed_base_admin.sql")) {
                statement.execute(resourceText(seed));
            }
            assertThat(grants(statement)).as("반복 시드를 다시 돌려도 관리자가 정한 배정이 바뀌지 않는다").isEqualTo(expected);

            assertConstraints(statement);
        }
    }

    private static void assertConstraints(Statement statement) throws SQLException {
        statement.executeUpdate("INSERT INTO tb_ognz_info (ognz_id, ognz_nm) VALUES ('D2192', '부서')");
        statement.executeUpdate("INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn) VALUES ('USRV2192A', 'v2192a', 'unusable', '올린 사람', 'P', 'N')");
        assertThat(statement.executeUpdate(box("'영업'", "1048576"))).isOne();
        assertRejected(statement, box("'영업'", "1048576"), "uk_tb_doc_box_info_doc_box_nm");
        assertRejected(statement, box("' '", "1048576"), "ck_tb_doc_box_info_doc_box_nm");
        assertRejected(statement, box("'작은 한도'", "1048575"), "ck_tb_doc_box_info_lim_sz");
        assertRejected(statement, box("'큰 한도'", "107374182401"), "ck_tb_doc_box_info_lim_sz");

        assertThat(statement.executeUpdate(target("'ALL'", "'READ'", "NULL", "NULL"))).isOne();
        assertThat(statement.executeUpdate(target("'DEPT'", "'WRITE'", "'D2192'", "NULL"))).isOne();
        assertThat(statement.executeUpdate(target("'USER'", "'WRITE'", "NULL", "'USRV2192A'"))).isOne();
        assertRejected(statement, target("'ALL'", "'WRITE'", "NULL", "NULL"), "ck_tb_doc_box_trgt_");
        assertRejected(statement, target("'DEPT'", "'READ'", "NULL", "NULL"), "ck_tb_doc_box_trgt_");
        assertRejected(statement, target("'USER'", "'READ'", "'D2192'", "'USRV2192A'"), "ck_tb_doc_box_trgt_");
        assertRejected(statement, target("'GROUP'", "'READ'", "NULL", "NULL"), "ck_tb_doc_box_trgt_");
        assertRejected(statement, target("'DEPT'", "'READ'", "'D2192'", "NULL"), "uk_tb_doc_box_trgt_ognz_id");
        assertRejected(statement, target("'USER'", "'READ'", "NULL", "'USRV2192A'"), "uk_tb_doc_box_trgt_user_insd_idntfr");

        assertThat(statement.executeUpdate(folder("NULL", "'맨 위'", "0"))).isOne();
        assertRejected(statement, folder("(SELECT min(doc_fldr_sn) FROM tb_doc_fldr)", "'0단계'", "0"), "ck_tb_doc_fldr_");
        assertRejected(statement, folder("(SELECT min(doc_fldr_sn) FROM tb_doc_fldr)", "'4단계'", "4"), "ck_tb_doc_fldr_");
        assertThat(statement.executeUpdate(folder("(SELECT min(doc_fldr_sn) FROM tb_doc_fldr)", "'계약'", "1"))).isOne();
        assertRejected(statement, folder("(SELECT min(doc_fldr_sn) FROM tb_doc_fldr)", "'계약'", "1"), "uk_tb_doc_fldr_fldr_nm");

        statement.executeUpdate("INSERT INTO tb_kpng_doc_info (doc_box_sn, doc_fldr_sn, doc_ttl, ver_seq, crt_dt, mdfcn_dt)"
                + " SELECT doc_box_sn, doc_fldr_sn, '계약서', 1, now(), now() FROM tb_doc_fldr WHERE fldr_dpth = 0");
        statement.executeUpdate("INSERT INTO tb_file_master (use_yn) VALUES ('Y'), ('Y')");
        assertThat(statement.executeUpdate(version("1", "min"))).isOne();
        assertRejected(statement, version("2", "min"), "uk_tb_kpng_doc_ver_atch_file_sn");
        assertRejected(statement, version("51", "max"), "ck_tb_kpng_doc_ver_ver_seq");
        assertRejected(statement, version("1", "max"), "pk_tb_kpng_doc_ver");
        assertRejected(statement, "DELETE FROM tb_ognz_info WHERE ognz_id = 'D2192'", "fk_tb_doc_box_trgt_");
        assertRejected(statement, "DELETE FROM tb_user_info WHERE esntl_id = 'USRV2192A'", "fk_tb_");
        assertRejected(statement, "DELETE FROM tb_kpng_doc_info", "fk_tb_kpng_doc_ver_");
    }

    private static String box(String name, String limit) {
        return "INSERT INTO tb_doc_box_info (doc_box_nm, lim_sz, use_yn, crt_dt, mdfcn_dt) VALUES (" + name + ", " + limit + ", 'Y', now(), now())";
    }

    private static String target(String kind, String access, String department, String person) {
        return "INSERT INTO tb_doc_box_trgt (doc_box_sn, trgt_se_cd, authrt_se_cd, ognz_id, user_insd_idntfr, crt_dt, mdfcn_dt)"
                + " SELECT doc_box_sn, " + kind + ", " + access + ", " + department + ", " + person + ", now(), now() FROM tb_doc_box_info";
    }

    private static String folder(String parent, String name, String depth) {
        return "INSERT INTO tb_doc_fldr (doc_box_sn, up_doc_fldr_sn, fldr_nm, fldr_dpth, crt_dt, mdfcn_dt)"
                + " SELECT doc_box_sn, " + parent + ", " + name + ", " + depth + ", now(), now() FROM tb_doc_box_info";
    }

    private static String version(String seq, String file) {
        return "INSERT INTO tb_kpng_doc_ver (kpng_doc_sn, ver_seq, atch_file_sn, orgnl_file_nm, file_sz, user_insd_idntfr, crt_dt, mdfcn_dt)"
                + " SELECT kpng_doc_sn, " + seq + ", (SELECT " + file + "(atch_file_sn) FROM tb_file_master), '계약서.pdf', 10, 'USRV2192A', now(), now() FROM tb_kpng_doc_info";
    }

    private static String menu(Statement statement, String route) throws SQLException {
        return column(statement, "SELECT menu_sn::text FROM tb_menu_info WHERE modern_route = '" + route + "'").getFirst();
    }

    private static Set<String> grants(Statement statement) throws SQLException {
        return new TreeSet<>(column(statement, "SELECT authrt_cd || ':' || authrt_type_cd || ':' || authrt_grnt_cd FROM tb_authrt_grnt_map"));
    }

    private static void assertRejected(Statement statement, String sql, String constraint) {
        assertThatThrownBy(() -> statement.executeUpdate(sql)).as(sql).isInstanceOf(SQLException.class).hasMessageContaining(constraint);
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
        try (var stream = Objects.requireNonNull(DocumentBoxMigrationIntegrationTest.class.getResourceAsStream(path), path)) {
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
