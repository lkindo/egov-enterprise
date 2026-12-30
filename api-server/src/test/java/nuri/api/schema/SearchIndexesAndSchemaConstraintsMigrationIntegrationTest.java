package nuri.api.schema;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * V2_193(검색·조회 인덱스), V2_194(문서함 부분 고유 인덱스·NOT VALID CHECK 스테이징), V2_195(NOT NULL 승격·임시 CHECK 정리)를
 * 공용 PostgreSQL 17 격리 DB 에서 실제 V2 체인 순서대로 검증한다.
 *
 * <p>V2 체인의 이력 검증이라 생성기가 {@code *MigrationIntegrationTest} 를 투영본에서 제거한다.</p>
 */
@Tag("schema-validation")
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
@DisplayName("V2_193~V2_195 검색 인덱스·부분 고유 인덱스·NOT NULL 승격")
class SearchIndexesAndSchemaConstraintsMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final List<String> BTREE_INDEXES = List.of(
            "ix_tb_dept_task_info_frst_rgtr_id",
            "ix_tb_ifml_atrz_info_aplcnt_id",
            "ix_tb_memo_rpt_info_rptr_crt_dt",
            "ix_tb_memo_rpt_info_user_crt_dt",
            "ix_tb_rpt_info_rgtr_crt_dt",
            "ix_tb_kpng_doc_ver_kpng_doc_sn_sz");

    private static final List<String> TRGM_INDEXES = List.of(
            "ix_tb_kpng_doc_info_doc_ttl_trgm",
            "ix_tb_mtg_info_mtg_nm_trgm",
            "ix_tb_schdl_info_schdl_nm_trgm",
            "ix_tb_ifml_atrz_info_doc_ttl_trgm",
            "ix_tb_ifml_atrz_hstry_doc_ttl_trgm",
            "ix_tb_dept_task_info_dept_task_nm_trgm",
            "ix_tb_dept_task_info_dept_task_cn_trgm",
            "ix_tb_admdst_cd_admdst_zone_nm_trgm",
            "ix_tb_admdst_cd_admdst_cd_trgm",
            "ix_tb_inst_cd_all_inst_nm_trgm",
            "ix_tb_inst_cd_inst_cd_trgm",
            "ix_tb_memo_rpt_info_rpt_ttl_trgm",
            "ix_tb_rpt_info_rpt_ttl_trgm");

    private static final List<Map.Entry<String, String>> TIGHTENED_NOT_NULL = List.of(
            Map.entry("tb_schdl_info", "schdl_nm"),
            Map.entry("tb_bbs_master", "ans_yn"),
            Map.entry("tb_bbs_master", "stsfdg_yn"),
            Map.entry("tb_bbs_master_optn", "ans_yn"),
            Map.entry("tb_bbs_master_optn", "stsfdg_yn"),
            Map.entry("tb_onln_mnl_info", "onln_mnl_nm"),
            Map.entry("tb_onln_mnl_info", "onln_mnl_se_cd"),
            Map.entry("tb_bbs_item", "version"));

    private static final List<String> TEMP_CHECKS = List.of(
            "ck_tb_schdl_info_schdl_nm_nn",
            "ck_tb_bbs_master_ans_yn_nn",
            "ck_tb_bbs_master_stsfdg_yn_nn",
            "ck_tb_bbs_master_optn_ans_yn_nn",
            "ck_tb_bbs_master_optn_stsfdg_yn_nn",
            "ck_tb_onln_mnl_info_nm_nn",
            "ck_tb_onln_mnl_info_se_cd_nn",
            "ck_tb_bbs_item_version_nn");

    @Test
    @Order(1)
    @DisplayName("V2_195 누락 CHECK 가드가 동작하고 최종 인덱스·부분 고유 인덱스·8개 NOT NULL 열이 유효하다")
    void migrateThroughV2195VerifiesA2GuardAndFinalSchema() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.192")));
        flyway(MigrationVersion.fromVersion("2.194")).migrate();

        // A2: 스테이징 CHECK 가 빠지면 V2_195 가 SET NOT NULL 전체 스캔 대신 즉시 멈춘다.
        String v195 = resource("/db/migration/V2_195__validate_and_set_not_null_entity_columns.sql");
        try (Connection conn = openConnection(); Statement st = conn.createStatement()) {
            conn.setAutoCommit(false);
            try {
                st.execute("ALTER TABLE tb_bbs_item DROP CONSTRAINT ck_tb_bbs_item_version_nn");
                assertThatThrownBy(() -> st.execute(v195))
                        .hasMessageContaining("스테이징 CHECK 제약")
                        .hasMessageContaining("ck_tb_bbs_item_version_nn");
            } finally {
                conn.rollback();
                conn.setAutoCommit(true);
            }
        }

        flyway(MigrationVersion.fromVersion("2.195")).migrate();

        try (Connection conn = openConnection(); Statement st = conn.createStatement()) {
            for (String indexName : BTREE_INDEXES) {
                assertValidIndex(st, indexName, false);
            }
            boolean hasTrgm;
            try (ResultSet rs = st.executeQuery("SELECT count(*) FROM pg_extension WHERE extname = 'pg_trgm'")) {
                rs.next();
                hasTrgm = rs.getInt(1) == 1;
            }
            if (hasTrgm) {
                for (String indexName : TRGM_INDEXES) {
                    assertValidIndex(st, indexName, true);
                }
            }
            assertPartialUnique(st, "tb_doc_fldr", "uk_tb_doc_fldr_root_box", "(doc_box_sn)", "(up_doc_fldr_sn IS NULL)");
            assertPartialUnique(st, "tb_doc_box_trgt", "uk_tb_doc_box_trgt_all_box", "(doc_box_sn)", "((trgt_se_cd)::text = 'ALL'::text)");

            for (var col : TIGHTENED_NOT_NULL) {
                try (ResultSet rs = st.executeQuery(
                        "SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='"
                                + col.getKey() + "' AND column_name='" + col.getValue() + "'")) {
                    assertThat(rs.next()).as(col.getKey() + "." + col.getValue()).isTrue();
                    assertThat(rs.getString(1)).as(col.getKey() + "." + col.getValue() + " must be NOT NULL").isEqualTo("NO");
                }
            }
            for (String checkName : TEMP_CHECKS) {
                try (ResultSet rs = st.executeQuery(
                        "SELECT count(*) FROM pg_constraint WHERE conname = '" + checkName + "'")) {
                    rs.next();
                    assertThat(rs.getInt(1)).as("임시 CHECK " + checkName + " 는 V2_195 에서 삭제돼야 한다").isZero();
                }
            }
            try (ResultSet rs = st.executeQuery(
                    "SELECT column_name, column_default FROM information_schema.columns "
                            + "WHERE table_schema='public' AND table_name='tb_bbs_master_optn' AND column_name IN ('ans_yn','stsfdg_yn') ORDER BY column_name")) {
                while (rs.next()) {
                    assertThat(rs.getString(2)).as(rs.getString(1)).contains("'N'");
                }
            }
        }
    }

    @Test
    @Order(2)
    @DisplayName("V2_193·V2_194 가드는 유효한 인덱스는 건너뛰고 INVALID·정의 불일치·대용량 표에서는 멈춘다")
    void migrationIndexGuardsRejectInvalidMismatchedAndLargeTables() throws Exception {
        String v193 = resource("/db/migration/V2_193__add_search_and_lookup_indexes.sql");
        String v194 = resource("/db/migration/V2_194__add_docbox_partial_uniques_and_stage_not_null_checks.sql");
        try (Connection conn = openConnection(); Statement st = conn.createStatement()) {
            conn.setAutoCommit(false);
            try {
                // V2_193 멱등 재실행
                st.execute(v193);
                conn.rollback();

                // V2_193 B-tree INVALID 감지
                st.execute("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'ix_tb_dept_task_info_frst_rgtr_id'::regclass");
                assertThatThrownBy(() -> st.execute(v193)).hasMessageContaining("INVALID");
                conn.rollback();

                // V2_193 B-tree 정의 불일치 감지
                st.execute("DROP INDEX ix_tb_dept_task_info_frst_rgtr_id");
                st.execute("CREATE INDEX ix_tb_dept_task_info_frst_rgtr_id ON tb_dept_task_info (dept_task_nm)");
                assertThatThrownBy(() -> st.execute(v193)).hasMessageContaining("정의가 다릅니다");
                conn.rollback();

                // V2_193 대용량 표(>50,000행) CONCURRENTLY 가드
                st.execute("DROP INDEX ix_tb_dept_task_info_frst_rgtr_id");
                st.execute("UPDATE pg_class SET reltuples = 60000 WHERE oid = 'tb_dept_task_info'::regclass");
                assertThatThrownBy(() -> st.execute(v193)).hasMessageContaining("행이 많아");
                conn.rollback();

                // V2_194 부분 고유 인덱스 가드(INVALID, 정의 불일치, 멱등 DO 블록)
                String v194IndexBlock = v194.substring(0, v194.indexOf("ALTER TABLE tb_bbs_master_optn"));
                st.execute(v194IndexBlock);
                conn.rollback();

                st.execute("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'uk_tb_doc_fldr_root_box'::regclass");
                assertThatThrownBy(() -> st.execute(v194IndexBlock)).hasMessageContaining("INVALID");
                conn.rollback();

                st.execute("DROP INDEX uk_tb_doc_box_trgt_all_box");
                st.execute("CREATE UNIQUE INDEX uk_tb_doc_box_trgt_all_box ON tb_doc_box_trgt (doc_box_sn) WHERE trgt_se_cd = 'DEPT'");
                assertThatThrownBy(() -> st.execute(v194IndexBlock)).hasMessageContaining("정의가 다릅니다");
                conn.rollback();
            } finally {
                conn.rollback();
                conn.setAutoCommit(true);
            }
        }
    }

    @Test
    @Order(3)
    @DisplayName("부분 고유 인덱스가 중복 루트 폴더·중복 ALL 대상을 거부하고 8개 NOT NULL 열이 NULL INSERT 를 거부한다")
    void partialUniquesAndNotNullColumnsRejectViolationsAndPlannerUsesNewIndexes() throws Exception {
        try (Connection conn = openConnection(); Statement st = conn.createStatement()) {
            conn.setAutoCommit(false);
            try {
                // 두 문서함 생성
                st.executeUpdate("INSERT INTO tb_doc_box_info (doc_box_nm, lim_sz, use_yn, crt_dt, mdfcn_dt) VALUES ('PG17_BOX_A', 1048576, 'Y', now(), now()), ('PG17_BOX_B', 1048576, 'Y', now(), now())");
                // 루트 폴더: 박스당 1행 허용, 같은 박스 2번째 거부, 다른 박스 허용
                st.executeUpdate("INSERT INTO tb_doc_fldr (doc_box_sn, up_doc_fldr_sn, fldr_nm, fldr_dpth, crt_dt, mdfcn_dt) SELECT doc_box_sn, NULL, 'ROOT_A', 0, now(), now() FROM tb_doc_box_info WHERE doc_box_nm = 'PG17_BOX_A'");
                st.executeUpdate("INSERT INTO tb_doc_fldr (doc_box_sn, up_doc_fldr_sn, fldr_nm, fldr_dpth, crt_dt, mdfcn_dt) SELECT doc_box_sn, NULL, 'ROOT_B', 0, now(), now() FROM tb_doc_box_info WHERE doc_box_nm = 'PG17_BOX_B'");
                st.execute("SAVEPOINT sp_root");
                assertThatThrownBy(() -> st.executeUpdate("INSERT INTO tb_doc_fldr (doc_box_sn, up_doc_fldr_sn, fldr_nm, fldr_dpth, crt_dt, mdfcn_dt) SELECT doc_box_sn, NULL, 'ROOT_A2', 0, now(), now() FROM tb_doc_box_info WHERE doc_box_nm = 'PG17_BOX_A'"))
                        .hasMessageContaining("uk_tb_doc_fldr_root_box");
                st.execute("ROLLBACK TO SAVEPOINT sp_root");

                // ALL 대상: 박스당 1행 허용, 같은 박스 2번째 거부, 다른 박스 허용
                st.executeUpdate("INSERT INTO tb_doc_box_trgt (doc_box_sn, trgt_se_cd, authrt_se_cd, ognz_id, user_insd_idntfr, crt_dt, mdfcn_dt) SELECT doc_box_sn, 'ALL', 'READ', NULL, NULL, now(), now() FROM tb_doc_box_info WHERE doc_box_nm = 'PG17_BOX_A'");
                st.executeUpdate("INSERT INTO tb_doc_box_trgt (doc_box_sn, trgt_se_cd, authrt_se_cd, ognz_id, user_insd_idntfr, crt_dt, mdfcn_dt) SELECT doc_box_sn, 'ALL', 'READ', NULL, NULL, now(), now() FROM tb_doc_box_info WHERE doc_box_nm = 'PG17_BOX_B'");
                st.execute("SAVEPOINT sp_all");
                assertThatThrownBy(() -> st.executeUpdate("INSERT INTO tb_doc_box_trgt (doc_box_sn, trgt_se_cd, authrt_se_cd, ognz_id, user_insd_idntfr, crt_dt, mdfcn_dt) SELECT doc_box_sn, 'ALL', 'READ', NULL, NULL, now(), now() FROM tb_doc_box_info WHERE doc_box_nm = 'PG17_BOX_A'"))
                        .hasMessageContaining("uk_tb_doc_box_trgt_all_box");
                st.execute("ROLLBACK TO SAVEPOINT sp_all");

                // 8개 NOT NULL 열 NULL INSERT 거부 확인
                assertNullRejected(st, "INSERT INTO tb_schdl_info (schdl_nm, crt_dt, mdfcn_dt) VALUES (NULL, now(), now())", "schdl_nm");
                assertNullRejected(st, "INSERT INTO tb_bbs_master (bbs_id, bbs_ttl, bbs_type_cd, bbs_atrb_cd, atch_psblty_file_qty, file_atch_psblty_yn, use_yn, ans_yn, crt_dt, mdfcn_dt) VALUES ('PG17_BBS1', 't', 'BBST01', 'BBSA01', 0, 'N', 'Y', NULL, now(), now())", "ans_yn");
                assertNullRejected(st, "INSERT INTO tb_bbs_master (bbs_id, bbs_ttl, bbs_type_cd, bbs_atrb_cd, atch_psblty_file_qty, file_atch_psblty_yn, use_yn, stsfdg_yn, crt_dt, mdfcn_dt) VALUES ('PG17_BBS2', 't', 'BBST01', 'BBSA01', 0, 'N', 'Y', NULL, now(), now())", "stsfdg_yn");
                st.executeUpdate("INSERT INTO tb_bbs_master (bbs_id, bbs_ttl, bbs_type_cd, bbs_atrb_cd, atch_psblty_file_qty, file_atch_psblty_yn, use_yn, crt_dt, mdfcn_dt) VALUES ('PG17_BBS_OK', 't', 'BBST01', 'BBSA01', 0, 'N', 'Y', now(), now())");
                assertNullRejected(st, "INSERT INTO tb_bbs_master_optn (bbs_id, ans_yn, crt_dt, mdfcn_dt) VALUES ('PG17_BBS_OK', NULL, now(), now())", "ans_yn");
                assertNullRejected(st, "INSERT INTO tb_bbs_master_optn (bbs_id, stsfdg_yn, crt_dt, mdfcn_dt) VALUES ('PG17_BBS_OK', NULL, now(), now())", "stsfdg_yn");
                assertNullRejected(st, "INSERT INTO tb_onln_mnl_info (onln_mnl_nm, onln_mnl_se_cd, crt_dt, mdfcn_dt) VALUES (NULL, 'MNL01', now(), now())", "onln_mnl_nm");
                assertNullRejected(st, "INSERT INTO tb_onln_mnl_info (onln_mnl_nm, onln_mnl_se_cd, crt_dt, mdfcn_dt) VALUES ('매뉴얼', NULL, now(), now())", "onln_mnl_se_cd");
                assertNullRejected(st, "INSERT INTO tb_bbs_item (bbs_id, version, crt_dt, mdfcn_dt) VALUES ('PG17_BBS_OK', NULL, now(), now())", "version");

                // enable_seqscan = off 로 새 B-tree 및 pg_trgm GIN 인덱스 사용 확인
                st.execute("SET LOCAL enable_seqscan = off");
                assertPlanContains(st, "EXPLAIN SELECT dept_task_sn FROM tb_dept_task_info WHERE frst_rgtr_id = 'alice'", "ix_tb_dept_task_info_frst_rgtr_id");
                assertPlanContains(st, "EXPLAIN SELECT doc_ttl FROM tb_kpng_doc_info WHERE doc_ttl ILIKE '%보고서%'", "ix_tb_kpng_doc_info_doc_ttl_trgm");
                assertPlanContains(st, "EXPLAIN SELECT mtg_nm FROM tb_mtg_info WHERE mtg_nm ILIKE '%주간회의%'", "ix_tb_mtg_info_mtg_nm_trgm");
                assertPlanContains(st, "EXPLAIN SELECT dept_task_nm FROM tb_dept_task_info WHERE dept_task_nm ILIKE '%검토요청%'", "ix_tb_dept_task_info_dept_task_nm_trgm");
            } finally {
                conn.rollback();
                conn.setAutoCommit(true);
            }
        }
    }

    private static void assertValidIndex(Statement st, String indexName, boolean expectGin) throws SQLException {
        try (ResultSet rs = st.executeQuery(
                "SELECT i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) "
                        + "FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = '" + indexName + "'")) {
            assertThat(rs.next()).as("인덱스 " + indexName + " 가 존재해야 한다").isTrue();
            assertThat(rs.getBoolean(1) && rs.getBoolean(2)).as(indexName + " 은 유효해야 한다").isTrue();
            if (expectGin) {
                assertThat(rs.getString(3)).as(indexName).contains("USING gin (").contains("gin_trgm_ops)");
            }
        }
    }

    private static void assertPartialUnique(Statement st, String tableName, String indexName,
                                            String expectedKeyFragment, String expectedPredicate) throws SQLException {
        try (ResultSet rs = st.executeQuery(
                "SELECT i.indisvalid, i.indisready, i.indisunique, pg_get_indexdef(i.indexrelid), pg_get_expr(i.indpred, i.indrelid) "
                        + "FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid "
                        + "WHERE c.relname = '" + indexName + "' AND i.indrelid = '" + tableName + "'::regclass")) {
            assertThat(rs.next()).as("부분 고유 인덱스 " + indexName + " 가 존재해야 한다").isTrue();
            assertThat(rs.getBoolean(1) && rs.getBoolean(2)).as(indexName + " 은 유효해야 한다").isTrue();
            assertThat(rs.getBoolean(3)).as(indexName + " 은 UNIQUE 여야 한다").isTrue();
            assertThat(rs.getString(4)).as(indexName + " 정의").contains(expectedKeyFragment);
            assertThat(rs.getString(5)).as(indexName + " WHERE 조건").isEqualTo(expectedPredicate);
        }
    }

    private static void assertNullRejected(Statement st, String sql, String column) throws SQLException {
        st.execute("SAVEPOINT sp_nn");
        assertThatThrownBy(() -> st.executeUpdate(sql)).as(sql).isInstanceOf(SQLException.class)
                .hasMessageContaining("not-null").hasMessageContaining(column);
        st.execute("ROLLBACK TO SAVEPOINT sp_nn");
    }

    private static void assertPlanContains(Statement st, String explainSql, String expectedIndex) throws SQLException {
        StringBuilder plan = new StringBuilder();
        try (ResultSet rs = st.executeQuery(explainSql)) {
            while (rs.next()) {
                plan.append(rs.getString(1)).append('\n');
            }
        }
        assertThat(plan.toString()).as(explainSql).contains(expectedIndex);
    }

    private static String resource(String path) throws IOException {
        try (var stream = Objects.requireNonNull(
                SearchIndexesAndSchemaConstraintsMigrationIntegrationTest.class.getResourceAsStream(path), path)) {
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
