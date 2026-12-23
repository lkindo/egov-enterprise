package nuri.api.schema;

import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.springframework.core.io.ClassPathResource;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * V2_164(조회 인덱스)·V2_165(정책 개정 이력)·V2_166(비밀번호 변경 이력)을 실제 PostgreSQL 에서 적용해 본다.
 *
 * <p>[왜 필요한가] V2_164 는 이미 있는 같은 이름의 인덱스를 카탈로그로 판정한다 — 정의가 다르거나 쓸 수 없는 인덱스를 성공으로 건너뛰면
 * 조회가 인덱스 없이 돈다. V2_165 는 이미 있는 정책을 첫 판으로 옮기고, 판은 고치거나 선언 없이 지울 수 없어야 한다. V2_166 의 이력은
 * 사용자를 지우면 함께 지워져야 남길 이유 없는 해시가 남지 않는다. 스키마 검증(엔티티 대조)은 이 동작들을 보지 않는다.
 *
 * <p>[왜 별도 클래스인가] V2 체인의 이력 검증이다. 투영본은 V2 체인을 V1 번들로 바꾸므로 생성기가
 * {@code *MigrationIntegrationTest} 를 제거한다.
 */
@Tag("schema-validation")
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
@DisplayName("V2_164~V2_166·V2_173·V2_174 조회 인덱스·정책 개정 이력·비밀번호 변경 이력")
class LookupIndexAndRevisionHistoryMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final String INDEX_RESOURCE = "db/migration/V2_164__add_owner_lookup_indexes.sql";
    private static final String V2173_INDEX_RESOURCE = "db/migration/V2_173__add_sms_mail_notification_lookup_indexes.sql";
    private static final String V2174_INDEX_RESOURCE = "db/migration/V2_174__add_web_log_and_domain_lookup_indexes.sql";
    private static final String INDEXES = "SELECT indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = current_schema()"
            + " AND indexname IN ('ix_tb_schdl_info_schdl_pic_id', 'ix_tb_schdl_info_schdl_dept_id', 'ix_tb_schdl_info_schdl_se_cd',"
            + " 'ix_tb_rpt_info_user_id', 'ix_tb_note_rcptn_rcvr_id') ORDER BY indexname";
    private static final String V2173_INDEXES = "SELECT indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = current_schema()"
            + " AND indexname IN ('ix_tb_sms_rcptn_pending_reconcile', 'ix_tb_email_dsptch_manage_frst_rgtr_id',"
            + " 'ix_tb_user_noti_rcvr_unread', 'ix_tb_user_noti_rcvr_crt_dt') ORDER BY indexname";
    private static final String V2174_INDEXES = "SELECT indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = current_schema()"
            + " AND indexname IN ('ix_tb_web_log_dmnd_user_ip_addr_trgm', 'ix_tb_note_sndng_sndr_id',"
            + " 'ix_tb_memo_rpt_info_user_id', 'ix_tb_memo_rpt_info_rptr_id',"
            + " 'ix_tb_sys_adt_log_job_nm', 'ix_tb_sys_adt_log_frst_rgtr_id',"
            + " 'ix_tb_sms_info_frst_rgtr_id', 'ix_tb_sms_info_crt_dt',"
            + " 'ix_tb_sys_job_succeeded_cmptn_dt') ORDER BY indexname";
    private static final String REVISIONS = "SELECT plcy_type_cd || '/' || plcy_nm || '/' || plcy_cn || '/' || coalesce(rvsn_dt::text, '-') || '/'"
            + " || coalesce(frst_rgtr_id, '-') FROM tb_plcy_rvsn ORDER BY plcy_rvsn_sn";

    @Test
    @Order(2)
    @DisplayName("V2_173 SMS·메일·알림 조회 인덱스는 다른 정의면 멈추고 유효한 동일 인덱스는 건너뛴다")
    void appliesV2173SmsMailNotificationLookupIndexes() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.172")));
        String indexSql = new ClassPathResource(V2173_INDEX_RESOURCE).getContentAsString(StandardCharsets.UTF_8);

        long preparedIndexOid;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(texts(statement, V2173_INDEXES)).as("V2_173 전에는 네 인덱스가 없다").isEmpty();

            // 부분 조건이 빠진 같은 이름 인덱스는 성공으로 건너뛰지 않고 멈춘다.
            statement.execute("CREATE INDEX ix_tb_sms_rcptn_pending_reconcile ON tb_sms_rcptn (mdfcn_dt, sms_trsm_sn, rcptn_telno)");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_sms_rcptn_pending_reconcile")
                    .hasMessageContaining("정의가 다릅니다");
            statement.execute("DROP INDEX ix_tb_sms_rcptn_pending_reconcile");

            // 정렬 방향이 다른 같은 이름 인덱스도 거부한다.
            statement.execute("CREATE INDEX ix_tb_email_dsptch_manage_frst_rgtr_id ON tb_email_dsptch_manage (frst_rgtr_id, eml_dsptch_sn)");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_email_dsptch_manage_frst_rgtr_id")
                    .hasMessageContaining("정의가 다릅니다");
            statement.execute("DROP INDEX ix_tb_email_dsptch_manage_frst_rgtr_id");

            // INVALID 상태의 같은 이름 인덱스는 성공으로 건너뛰지 않고 멈춘다.
            statement.execute("CREATE INDEX ix_tb_user_noti_rcvr_unread ON tb_user_noti (rcvr_id) WHERE read_yn = 'N'");
            statement.execute("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'ix_tb_user_noti_rcvr_unread'::regclass");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_user_noti_rcvr_unread")
                    .hasMessageContaining("INVALID");
            statement.execute("DROP INDEX ix_tb_user_noti_rcvr_unread");

            // DBA 가 미리 만든 유효한 동일 인덱스는 재생성하지 않고 보존한다.
            statement.execute("CREATE INDEX ix_tb_user_noti_rcvr_unread ON tb_user_noti (rcvr_id) WHERE read_yn = 'N'");
            preparedIndexOid = Long.parseLong(text(statement, "SELECT 'ix_tb_user_noti_rcvr_unread'::regclass::oid::text"));
        }

        flyway(MigrationVersion.fromVersion("2.173")).migrate();
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(texts(statement, V2173_INDEXES)).containsExactly(
                    "ix_tb_email_dsptch_manage_frst_rgtr_id CREATE INDEX ix_tb_email_dsptch_manage_frst_rgtr_id ON public.tb_email_dsptch_manage USING btree (frst_rgtr_id, eml_dsptch_sn DESC)",
                    "ix_tb_sms_rcptn_pending_reconcile CREATE INDEX ix_tb_sms_rcptn_pending_reconcile ON public.tb_sms_rcptn USING btree (mdfcn_dt, sms_trsm_sn, rcptn_telno) WHERE ((rslt_cd)::text = 'P'::text)",
                    "ix_tb_user_noti_rcvr_crt_dt CREATE INDEX ix_tb_user_noti_rcvr_crt_dt ON public.tb_user_noti USING btree (rcvr_id, crt_dt DESC, noti_sn DESC)",
                    "ix_tb_user_noti_rcvr_unread CREATE INDEX ix_tb_user_noti_rcvr_unread ON public.tb_user_noti USING btree (rcvr_id) WHERE ((read_yn)::text = 'N'::text)");
            assertThat(Long.parseLong(text(statement, "SELECT 'ix_tb_user_noti_rcvr_unread'::regclass::oid::text")))
                    .as("미리 만든 같은 인덱스는 다시 만들지 않는다").isEqualTo(preparedIndexOid);
            runRolledBack(connection, indexSql);
            statement.execute("SET quote_all_identifiers = on");
            runRolledBack(connection, indexSql);
            statement.execute("RESET quote_all_identifiers");
        }
    }

    @Test
    @Order(3)
    @DisplayName("V2_174 웹 로그 GIN·도메인 조회·보존 인덱스는 다른 정의나 INVALID 면 멈추고 유효한 동일 인덱스는 건너뛴다")
    void appliesV2174WebLogAndDomainLookupIndexes() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.173")));
        String indexSql = new ClassPathResource(V2174_INDEX_RESOURCE).getContentAsString(StandardCharsets.UTF_8);

        long preparedIndexOid;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(texts(statement, V2174_INDEXES)).as("V2_174 전에는 아홉 인덱스가 없다").isEmpty();

            // 부분 조건이 빠진 같은 이름 인덱스는 거부한다.
            statement.execute("CREATE INDEX ix_tb_sys_job_succeeded_cmptn_dt ON tb_sys_job (job_cmptn_dt, job_sn)");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_sys_job_succeeded_cmptn_dt")
                    .hasMessageContaining("정의가 다릅니다");
            statement.execute("DROP INDEX ix_tb_sys_job_succeeded_cmptn_dt");

            // 정렬 방향이 다른 같은 이름 인덱스도 거부한다.
            statement.execute("CREATE INDEX ix_tb_note_sndng_sndr_id ON tb_note_sndng (sndr_id, del_yn, note_sndng_sn)");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_note_sndng_sndr_id")
                    .hasMessageContaining("정의가 다릅니다");
            statement.execute("DROP INDEX ix_tb_note_sndng_sndr_id");

            // GIN 대신 B-tree 로 만든 같은 이름 웹 로그 인덱스도 거부한다.
            statement.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm");
            statement.execute("CREATE INDEX ix_tb_web_log_dmnd_user_ip_addr_trgm ON tb_web_log (dmnd_user_ip_addr)");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_web_log_dmnd_user_ip_addr_trgm")
                    .hasMessageContaining("정의가 다릅니다");
            statement.execute("DROP INDEX ix_tb_web_log_dmnd_user_ip_addr_trgm");

            // INVALID 상태의 같은 이름 인덱스는 거부한다.
            statement.execute("CREATE INDEX ix_tb_memo_rpt_info_user_id ON tb_memo_rpt_info (user_id, memo_rpt_sn DESC)");
            statement.execute("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'ix_tb_memo_rpt_info_user_id'::regclass");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_memo_rpt_info_user_id")
                    .hasMessageContaining("INVALID");
            statement.execute("DROP INDEX ix_tb_memo_rpt_info_user_id");

            // DBA 가 미리 만든 유효한 동일 인덱스는 재생성하지 않고 보존한다.
            statement.execute("CREATE INDEX ix_tb_sms_info_crt_dt ON tb_sms_info (crt_dt, sms_trsm_sn)");
            preparedIndexOid = Long.parseLong(text(statement, "SELECT 'ix_tb_sms_info_crt_dt'::regclass::oid::text"));

            // pg_trgm 이 search_path 밖 스키마(extensions)에 있어도 생성과 사전 생성 보존이 통과한다.
            statement.execute("CREATE SCHEMA extensions");
            statement.execute("ALTER EXTENSION pg_trgm SET SCHEMA extensions");
            try {
                connection.setAutoCommit(false);
                try (var tx = connection.createStatement()) {
                    tx.execute(indexSql);
                    assertThat(text(tx, "SELECT pg_get_indexdef('ix_tb_web_log_dmnd_user_ip_addr_trgm'::regclass)"))
                            .endsWith("USING gin (dmnd_user_ip_addr extensions.gin_trgm_ops)");
                } finally {
                    connection.rollback();
                    connection.setAutoCommit(true);
                }
                statement.execute("CREATE INDEX ix_tb_web_log_dmnd_user_ip_addr_trgm ON tb_web_log USING gin (dmnd_user_ip_addr extensions.gin_trgm_ops)");
                try {
                    runRolledBack(connection, indexSql);
                } finally {
                    statement.execute("DROP INDEX ix_tb_web_log_dmnd_user_ip_addr_trgm");
                }
            } finally {
                statement.execute("ALTER EXTENSION pg_trgm SET SCHEMA public");
                statement.execute("DROP SCHEMA extensions");
            }
        }

        flyway(MigrationVersion.fromVersion("2.174")).migrate();
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(texts(statement, V2174_INDEXES)).containsExactly(
                    "ix_tb_memo_rpt_info_rptr_id CREATE INDEX ix_tb_memo_rpt_info_rptr_id ON public.tb_memo_rpt_info USING btree (rptr_id, memo_rpt_sn DESC)",
                    "ix_tb_memo_rpt_info_user_id CREATE INDEX ix_tb_memo_rpt_info_user_id ON public.tb_memo_rpt_info USING btree (user_id, memo_rpt_sn DESC)",
                    "ix_tb_note_sndng_sndr_id CREATE INDEX ix_tb_note_sndng_sndr_id ON public.tb_note_sndng USING btree (sndr_id, del_yn, note_sndng_sn DESC)",
                    "ix_tb_sms_info_crt_dt CREATE INDEX ix_tb_sms_info_crt_dt ON public.tb_sms_info USING btree (crt_dt, sms_trsm_sn)",
                    "ix_tb_sms_info_frst_rgtr_id CREATE INDEX ix_tb_sms_info_frst_rgtr_id ON public.tb_sms_info USING btree (frst_rgtr_id, sms_trsm_sn DESC)",
                    "ix_tb_sys_adt_log_frst_rgtr_id CREATE INDEX ix_tb_sys_adt_log_frst_rgtr_id ON public.tb_sys_adt_log USING btree (frst_rgtr_id, log_sn DESC)",
                    "ix_tb_sys_adt_log_job_nm CREATE INDEX ix_tb_sys_adt_log_job_nm ON public.tb_sys_adt_log USING btree (job_nm, log_sn DESC)",
                    "ix_tb_sys_job_succeeded_cmptn_dt CREATE INDEX ix_tb_sys_job_succeeded_cmptn_dt ON public.tb_sys_job USING btree (job_cmptn_dt, job_sn) WHERE (((prcs_stts_nm)::text = 'SUCCEEDED'::text) AND (job_cmptn_dt IS NOT NULL))",
                    "ix_tb_web_log_dmnd_user_ip_addr_trgm CREATE INDEX ix_tb_web_log_dmnd_user_ip_addr_trgm ON public.tb_web_log USING gin (dmnd_user_ip_addr gin_trgm_ops)");
            assertThat(Long.parseLong(text(statement, "SELECT 'ix_tb_sms_info_crt_dt'::regclass::oid::text")))
                    .as("미리 만든 같은 인덱스는 다시 만들지 않는다").isEqualTo(preparedIndexOid);
            runRolledBack(connection, indexSql);
            statement.execute("SET quote_all_identifiers = on");
            runRolledBack(connection, indexSql);
            statement.execute("RESET quote_all_identifiers");
        }
    }

    @Test
    @Order(1)
    @DisplayName("인덱스는 다른 정의면 멈추고 같으면 건너뛰며, 있던 정책은 첫 판으로 옮겨 고칠 수 없고, 비밀번호 이력은 사용자와 함께 지워진다")
    void appliesLookupIndexesAndAppendOnlyHistories() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.163")));
        String indexSql = new ClassPathResource(INDEX_RESOURCE).getContentAsString(StandardCharsets.UTF_8);

        long preparedIndexOid;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(texts(statement, INDEXES)).as("V2_164 전에는 다섯 인덱스가 없다").isEmpty();

            // 같은 이름이지만 정의가 다른 인덱스(예: 손으로 만든 한 열 인덱스)는 성공으로 건너뛰지 않고 멈춘다.
            statement.execute("CREATE INDEX ix_tb_rpt_info_user_id ON tb_rpt_info (user_id)");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class)
                    .hasMessageContaining("ix_tb_rpt_info_user_id")
                    .hasMessageContaining("정의가 다릅니다");
            statement.execute("DROP INDEX ix_tb_rpt_info_user_id");
            // 열 이름의 '_' 는 와일드카드가 아니다 — 기관이 더한 userxid 에 걸린 같은 이름 인덱스를 user_id 인덱스로 보지 않는다.
            statement.execute("ALTER TABLE tb_rpt_info ADD COLUMN userxid varchar(20)");
            statement.execute("CREATE INDEX ix_tb_rpt_info_user_id ON tb_rpt_info (userxid, rptp_sn)");
            assertThatThrownBy(() -> runRolledBack(connection, indexSql))
                    .isInstanceOf(SQLException.class).hasMessageContaining("정의가 다릅니다");
            statement.execute("DROP INDEX ix_tb_rpt_info_user_id");
            statement.execute("ALTER TABLE tb_rpt_info DROP COLUMN userxid");

            // DBA 가 미리 만든 같은 인덱스는 그대로 두고(다시 만들지 않는다) 나머지만 만든다.
            statement.execute("CREATE INDEX ix_tb_rpt_info_user_id ON tb_rpt_info (user_id, rptp_sn)");
            preparedIndexOid = Long.parseLong(text(statement, "SELECT 'ix_tb_rpt_info_user_id'::regclass::oid::text"));

            statement.executeUpdate("INSERT INTO tb_plcy_manage (plcy_type_cd, plcy_ttl, plcy_cn, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)"
                    + " VALUES ('V2165EDIT', '고친 정책', '<p>고친 본문</p>', TIMESTAMP '2026-01-02 09:00:00',"
                    + " TIMESTAMP '2026-03-04 10:30:00', 'writer', 'editor')");
            statement.executeUpdate("INSERT INTO tb_plcy_manage (plcy_type_cd, plcy_ttl, plcy_cn, crt_dt, frst_rgtr_id)"
                    + " VALUES ('V2165ONCE', '한 번 쓴 정책', '본문', TIMESTAMP '2026-02-03 08:00:00', 'writer')");
            // 앱 밖에서 넣은 기준선·이관 행은 저장 시각이 없을 수 있다 — 게시 시작을 모르므로 비워 둔다.
            statement.executeUpdate("INSERT INTO tb_plcy_manage (plcy_type_cd, plcy_ttl, plcy_cn, crt_dt, mdfcn_dt)"
                    + " VALUES ('V2165NODT', '시각 없는 정책', '옛 본문', NULL, NULL)");
        }

        flyway(MigrationVersion.fromVersion("2.164")).migrate();
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(texts(statement, INDEXES)).containsExactly(
                    "ix_tb_note_rcptn_rcvr_id CREATE INDEX ix_tb_note_rcptn_rcvr_id ON public.tb_note_rcptn USING btree (rcvr_id, del_yn, note_rcptn_sn)",
                    "ix_tb_rpt_info_user_id CREATE INDEX ix_tb_rpt_info_user_id ON public.tb_rpt_info USING btree (user_id, rptp_sn)",
                    "ix_tb_schdl_info_schdl_dept_id CREATE INDEX ix_tb_schdl_info_schdl_dept_id ON public.tb_schdl_info USING btree (schdl_dept_id, schdl_bgng_ymd, schdl_sn)",
                    "ix_tb_schdl_info_schdl_pic_id CREATE INDEX ix_tb_schdl_info_schdl_pic_id ON public.tb_schdl_info USING btree (schdl_pic_id, schdl_bgng_ymd, schdl_sn)",
                    "ix_tb_schdl_info_schdl_se_cd CREATE INDEX ix_tb_schdl_info_schdl_se_cd ON public.tb_schdl_info USING btree (schdl_se_cd, schdl_bgng_ymd)");
            assertThat(Long.parseLong(text(statement, "SELECT 'ix_tb_rpt_info_user_id'::regclass::oid::text")))
                    .as("미리 만든 같은 인덱스는 다시 만들지 않는다").isEqualTo(preparedIndexOid);
            // 이미 모두 있으면 다시 실행해도 아무것도 하지 않는다.
            runRolledBack(connection, indexSql);
            // 세션이 모든 식별자를 따옴표로 내보내도(quote_all_identifiers) 같은 인덱스를 다르다고 보지 않는다.
            statement.execute("SET quote_all_identifiers = on");
            runRolledBack(connection, indexSql);
            statement.execute("RESET quote_all_identifiers");
        }

        flyway(MigrationVersion.fromVersion("2.165")).migrate();
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(texts(statement, REVISIONS)).as("있던 정책은 첫 판으로 옮긴다 — 개정일시는 수정일시, 없으면 생성일시, 둘 다 없으면 비운다").containsExactly(
                    "V2165EDIT/고친 정책/<p>고친 본문</p>/2026-03-04 10:30:00/editor",
                    "V2165NODT/시각 없는 정책/옛 본문/-/-",
                    "V2165ONCE/한 번 쓴 정책/본문/2026-02-03 08:00:00/writer");
            assertThatThrownBy(() -> statement.executeUpdate("UPDATE tb_plcy_rvsn SET plcy_cn = '바꾼 본문'"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("append-only");
            assertThatThrownBy(() -> statement.executeUpdate("DELETE FROM tb_plcy_rvsn"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("append-only");
            assertThatThrownBy(() -> statement.executeUpdate("DELETE FROM tb_plcy_manage WHERE plcy_type_cd = 'V2165ONCE'"))
                    .as("판이 남은 정책은 지울 수 없다").isInstanceOf(SQLException.class)
                    .hasMessageContaining("fk_tb_plcy_rvsn_tb_plcy_manage");
            assertThat(text(statement, "SELECT count(*) FROM meta_standard_terms WHERE eng_abbr = 'PLCY_RVSN_SN' AND deprecated_yn = 'N'"))
                    .isEqualTo("1");
        }

        flyway(MigrationVersion.fromVersion("2.166")).migrate();
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            statement.executeUpdate("INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn)"
                    + " VALUES ('USRV2166HSTRY', 'v2166user', 'current-hash', '이력 사용자', 'P', 'N')");
            statement.executeUpdate("INSERT INTO tb_pswd_chg_hstry (user_insd_idntfr, user_enpswd, frst_rgtr_id, crt_dt)"
                    + " VALUES ('USRV2166HSTRY', 'old-hash-1', 'v2166user', TIMESTAMP '2026-12-01 09:00:00'),"
                    + " ('USRV2166HSTRY', 'old-hash-2', 'v2166user', TIMESTAMP '2026-12-02 09:00:00')");
            assertThatThrownBy(() -> statement.executeUpdate("INSERT INTO tb_pswd_chg_hstry (user_insd_idntfr, user_enpswd, crt_dt)"
                    + " VALUES ('USRNOBODY', 'hash', TIMESTAMP '2026-12-01 09:00:00')"))
                    .as("없는 사용자의 이력은 남지 않는다").isInstanceOf(SQLException.class)
                    .hasMessageContaining("fk_tb_pswd_chg_hstry_tb_user_info");
            statement.executeUpdate("DELETE FROM tb_user_info WHERE esntl_id = 'USRV2166HSTRY'");
            assertThat(text(statement, "SELECT count(*) FROM tb_pswd_chg_hstry WHERE user_insd_idntfr = 'USRV2166HSTRY'"))
                    .as("사용자를 지우면 이력도 함께 지운다").isEqualTo("0");
            assertThat(text(statement, "SELECT count(*) FROM meta_standard_terms WHERE eng_abbr = 'PSWD_CHG_HSTRY_SN' AND deprecated_yn = 'N'"))
                    .isEqualTo("1");
        }
    }

    /** 마이그레이션 SQL 을 한 트랜잭션에서 실행하고 되돌린다. 실패하면 그 예외를 그대로 던진다. */
    private static void runRolledBack(Connection connection, String sql) throws SQLException {
        boolean autoCommit = connection.getAutoCommit();
        connection.setAutoCommit(false);
        try (Statement statement = connection.createStatement()) {
            statement.execute(sql);
        } finally {
            connection.rollback();
            connection.setAutoCommit(autoCommit);
        }
    }

    private static List<String> texts(Statement statement, String query) throws SQLException {
        List<String> values = new ArrayList<>();
        try (ResultSet result = statement.executeQuery(query)) {
            while (result.next()) {
                values.add(result.getString(1));
            }
        }
        return values;
    }

    private static String text(Statement statement, String query) throws SQLException {
        try (ResultSet result = statement.executeQuery(query)) {
            assertThat(result.next()).as("질의가 행을 돌려주지 않았다: %s", query).isTrue();
            return result.getString(1);
        }
    }
}
