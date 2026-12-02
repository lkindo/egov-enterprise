package nuri.api.schema;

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
        Throwable conflict = catchThrowable(() -> flyway(WIDEN).migrate());
        assertThat(conflict).isInstanceOf(FlywayException.class);
        PSQLException raised = serverError(conflict);
        assertThat(raised.getSQLState()).isEqualTo("P0001");
        assertThat(raised.getServerErrorMessage().getMessage()).isEqualTo("Standard domain conflict: 내용T");
        try (Connection c = openConnection(); Statement s = c.createStatement()) {
            assertThat(text(s, "SELECT data_type FROM information_schema.columns WHERE table_schema='public' "
                    + "AND table_name='tb_bbs_item' AND column_name='pst_cn'")).isEqualTo("character varying");
            assertThat(text(s, "SELECT domain_name FROM meta_standard_terms WHERE eng_abbr='PST_CN'")).isEqualTo("내용V4000");
            s.executeUpdate("DELETE FROM meta_standard_domains WHERE domain_name='내용T'");
        }

        try (Connection blocker = openConnection(); Statement s = blocker.createStatement()) {
            blocker.setAutoCommit(false);
            s.execute("LOCK TABLE tb_bbs_item IN ROW EXCLUSIVE MODE");
            String nowaitRoutine = directNowaitFailureRoutine();
            Throwable failure = catchThrowable(() -> flyway(WIDEN).migrate());
            assertThat(failure).isInstanceOf(FlywayException.class);
            PSQLException lockFailure = serverError(failure);
            assertThat(lockFailure.getSQLState()).isEqualTo("55P03");
            assertThat(lockFailure.getServerErrorMessage().getRoutine())
                    .as("NOWAIT 로 바로 실패한다 — lock_timeout 을 기다린 끝의 실패가 아니다").isEqualTo(nowaitRoutine);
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
            // 앱 저장 상한(20,000자)보다 길게 쓴다 — 상한은 앱이 지키고 물리 컬럼은 길이를 막지 않는다. 게시판 도메인 클래스를
            //   import 하지 않는다: 게시판을 빼는 생성 투영에서 이 시험이 연쇄로 지워지지 않게 다른 마이그레이션 시험처럼 SQL 만 쓴다.
            int longBody = 50_000;
            s.executeUpdate("UPDATE tb_bbs_item SET pst_cn = repeat('가', " + longBody + ") "
                    + "WHERE bbs_id = '" + BOARD + "' AND pst_ttl = '경계'");
            assertThat(number(s, "SELECT char_length(pst_cn) FROM tb_bbs_item WHERE bbs_id = '" + BOARD + "' AND pst_ttl = '경계'"))
                    .as("앱 상한보다 긴 본문도 자르지 않고 저장한다").isEqualTo(longBody);
            assertThat(number(s, "SELECT count(*) FROM tb_bbs_item WHERE pst_cn LIKE '%가가가%'"))
                    .as("본문 검색이 계속 돈다").isPositive();
        }
    }

    /**
     * 같은 서버에서 직접 NOWAIT 로 잠금을 시도해 실패한 서버 함수를 얻는다. NOWAIT 실패와 lock_timeout 대기 끝의 실패는 SQLSTATE(55P03)가
     * 같고 문구는 서버 언어를 따르므로, 실패가 난 자리로 가른다 — 판이 바뀌어도 기준값을 이 서버에서 다시 잰다.
     */
    private String directNowaitFailureRoutine() throws SQLException {
        try (Connection probe = openConnection(); Statement s = probe.createStatement()) {
            probe.setAutoCommit(false);
            PSQLException failure = serverError(catchThrowable(
                    () -> s.execute("LOCK TABLE public.tb_bbs_item IN ACCESS EXCLUSIVE MODE NOWAIT")));
            probe.rollback();
            assertThat(failure.getSQLState()).isEqualTo("55P03");
            String routine = failure.getServerErrorMessage().getRoutine();
            assertThat(routine).isNotBlank().isNotEqualTo("ProcessInterrupts");
            return routine;
        }
    }

    /** 원인 사슬의 PostgreSQL 서버 오류 — 문구 비교는 Flyway 가 덧붙인 SQL 원문이 아니라 서버의 주 메시지로 한다. */
    private static PSQLException serverError(Throwable failure) {
        for (Throwable t = failure; t != null; t = t.getCause()) {
            if (t instanceof PSQLException psql && psql.getServerErrorMessage() != null) {
                return psql;
            }
        }
        throw new AssertionError("PostgreSQL 서버 오류가 원인에 없습니다", failure);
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
