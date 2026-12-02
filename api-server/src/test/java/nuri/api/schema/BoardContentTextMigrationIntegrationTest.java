package nuri.api.schema;

import nuri.business.domain.board.Board;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.postgresql.util.PSQLException;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;

@Tag("schema-validation")
@DisplayName("V2_160 게시글 본문 text 확장")
class BoardContentTextMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {
    private static final MigrationVersion BEFORE = MigrationVersion.fromVersion("2.159");
    private static final MigrationVersion WIDEN = MigrationVersion.fromVersion("2.160");
    private static final String BOARD = "BBS_TEXT_WIDEN";
    private static final String CONTENT_HASH = "SELECT md5(string_agg(pst_sn || ':' || coalesce(pst_cn, '<NULL>'), '|' ORDER BY pst_sn)) FROM tb_bbs_item";

    @Test
    @DisplayName("표준 메타가 어긋나거나 표를 잠근 쓰기가 있으면 멈추고, 지나면 값·힙·검색 인덱스를 그대로 둔 채 text 가 된다")
    void widensContentWithoutRewritingAndRefusesDriftOrBlockedLocks() throws SQLException {
        AuthorizationCutoverTestSupport.migrate(flyway(BEFORE));
        String hash;
        long heap;
        long index;
        try (Connection c = openConnection(); Statement s = c.createStatement()) {
            s.executeUpdate("INSERT INTO tb_bbs_master (bbs_id, bbs_ttl, bbs_type_cd, bbs_atrb_cd, use_yn, file_atch_psblty_yn, atch_psblty_file_qty)"
                    + " VALUES ('" + BOARD + "', '본문 확장', 'BBST01', 'BBSA01', 'Y', 'N', 0)");
            s.executeUpdate("INSERT INTO tb_bbs_item (bbs_id, pst_ttl, pst_cn) VALUES ('" + BOARD + "', '경계', repeat('가', 4000))");
            s.executeUpdate("INSERT INTO tb_bbs_item (bbs_id, pst_ttl, pst_cn) VALUES ('" + BOARD + "', '빈 본문', NULL)");
            hash = text(s, CONTENT_HASH);
            heap = number(s, "SELECT pg_relation_filenode('tb_bbs_item')");
            index = number(s, "SELECT pg_relation_filenode('ix_tb_bbs_item_pst_cn_trgm')");
            // 메타 표준이 바뀌어 있으면 덮어쓰지 않고 멈추는지 본다.
            s.executeUpdate("INSERT INTO meta_standard_domains(domain_group, domain_name, data_type, data_length) "
                    + "VALUES ('내용', '내용T', 'VARCHAR', 4000)");
        }
        assertThatThrownBy(() -> flyway(WIDEN).migrate()).isInstanceOf(FlywayException.class)
                .hasMessageContaining("Standard domain conflict: 내용T");
        try (Connection c = openConnection(); Statement s = c.createStatement()) {
            assertThat(text(s, "SELECT data_type FROM information_schema.columns WHERE table_schema='public' "
                    + "AND table_name='tb_bbs_item' AND column_name='pst_cn'")).isEqualTo("character varying");
            assertThat(text(s, "SELECT domain_name FROM meta_standard_terms WHERE eng_abbr='PST_CN'")).isEqualTo("내용V4000");
            s.executeUpdate("DELETE FROM meta_standard_domains WHERE domain_name='내용T'");
        }

        try (Connection blocker = openConnection(); Statement s = blocker.createStatement()) {
            blocker.setAutoCommit(false);
            s.execute("LOCK TABLE tb_bbs_item IN ROW EXCLUSIVE MODE");
            Throwable failure = catchThrowable(() -> flyway(WIDEN).migrate());
            assertThat(failure).isInstanceOf(FlywayException.class);
            assertThat(lockFailureRoutine(failure)).as("NOWAIT 로 바로 실패한다 — lock_timeout 을 기다린 끝의 실패가 아니다")
                    .isNotEqualTo("ProcessInterrupts");
            blocker.rollback();
        }

        flyway(WIDEN).migrate();
        try (Connection c = openConnection(); Statement s = c.createStatement()) {
            assertThat(text(s, "SELECT data_type FROM information_schema.columns WHERE table_schema='public' "
                    + "AND table_name='tb_bbs_item' AND column_name='pst_cn'")).isEqualTo("text");
            assertThat(text(s, CONTENT_HASH)).as("기존 본문은 그대로다").isEqualTo(hash);
            assertThat(number(s, "SELECT pg_relation_filenode('tb_bbs_item')")).as("힙을 다시 쓰지 않는다").isEqualTo(heap);
            assertThat(number(s, "SELECT pg_relation_filenode('ix_tb_bbs_item_pst_cn_trgm')"))
                    .as("본문 검색 인덱스를 다시 만들지 않는다").isEqualTo(index);
            assertThat(text(s, "SELECT t.domain_name || ':' || upper(d.data_type) || ':' || d.data_length FROM meta_standard_terms t "
                    + "JOIN meta_standard_domains d ON d.domain_name = t.domain_name WHERE t.eng_abbr = 'PST_CN'"))
                    .isEqualTo("내용T:TEXT:0");
            assertThat(text(s, "SELECT domain_name FROM meta_standard_terms WHERE eng_abbr='PRVT_PST_CN'"))
                    .as("쓰는 컬럼이 없는 비공개게시물내용은 그대로다").isEqualTo("내용V4000");
            s.executeUpdate("UPDATE tb_bbs_item SET pst_cn = repeat('가', " + Board.PST_CN_MAX_LENGTH + ") "
                    + "WHERE bbs_id = '" + BOARD + "' AND pst_ttl = '경계'");
            assertThat(number(s, "SELECT char_length(pst_cn) FROM tb_bbs_item WHERE bbs_id = '" + BOARD + "' AND pst_ttl = '경계'"))
                    .as("앱 상한까지의 본문을 자르지 않고 저장한다").isEqualTo(Board.PST_CN_MAX_LENGTH);
            assertThat(number(s, "SELECT count(*) FROM tb_bbs_item WHERE pst_cn LIKE '%가가가%'"))
                    .as("본문 검색이 계속 돈다").isPositive();
        }
    }

    /**
     * 잠금 실패가 난 서버 함수. NOWAIT 실패와 lock_timeout 대기 끝의 실패는 SQLSTATE(55P03)가 같고 문구는 서버 언어를 따르므로,
     * 뒤의 것이 나는 자리(ProcessInterrupts)로 가른다.
     */
    private static String lockFailureRoutine(Throwable failure) {
        for (Throwable t = failure; t != null; t = t.getCause()) {
            if (t instanceof PSQLException psql && psql.getServerErrorMessage() != null) {
                assertThat(psql.getSQLState()).isEqualTo("55P03");
                return psql.getServerErrorMessage().getRoutine();
            }
        }
        throw new AssertionError("PostgreSQL 잠금 오류가 원인에 없습니다", failure);
    }

    private static long number(Statement s, String sql) throws SQLException {
        try (ResultSet rs = s.executeQuery(sql)) {
            assertThat(rs.next()).isTrue();
            return rs.getLong(1);
        }
    }

    private static String text(Statement s, String sql) throws SQLException {
        try (ResultSet rs = s.executeQuery(sql)) {
            assertThat(rs.next()).isTrue();
            return rs.getString(1);
        }
    }
}
