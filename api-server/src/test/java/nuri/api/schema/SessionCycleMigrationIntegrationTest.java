package nuri.api.schema;

import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.postgresql.util.PSQLException;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.awaitility.Awaitility.await;

/**
 * V2_153 세션차수(즉시 토큰 무효화)와 사용자 등록일 정렬 인덱스. 기존 계정은 차수 0 으로 시작해 배포가 기존 세션을 끊지 않고,
 * 차수는 한 문장 증가로만 오르며 음수가 될 수 없다.
 */
@Tag("schema-validation")
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
@DisplayName("사용자 세션 차수와 비밀번호 오류 횟수의 스키마 확장")
class SessionCycleMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {

    @Test
    @Order(1)
    @DisplayName("V2.153 세션 차수를 초기화하고 V2.154에서 기존 계정 상태를 보존한다")
    void addsSessionCycleWithZeroDefaultAndSortIndex() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.152")));
        long users;
        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(number(statement, "SELECT count(*) FROM meta_standard_terms WHERE eng_abbr = 'SSN_CYCL'"))
                    .as("V2_153 전에는 새 용어가 없다").isZero();
            statement.executeUpdate("INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd) "
                    + "VALUES('V2153_BEFORE','v2153-before','v2153 fixture','!authentication-disabled!','P','N','20261112')");
            users = number(statement, "SELECT count(*) FROM tb_user_info");
        }

        flyway(MigrationVersion.fromVersion("2.153")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(text(statement, "SELECT data_type || ':' || numeric_precision || ':' || numeric_scale || ':'"
                    + " || is_nullable || ':' || column_default FROM information_schema.columns"
                    + " WHERE table_name = 'tb_user_info' AND column_name = 'ssn_cycl'"))
                    .isEqualTo("numeric:7:0:NO:0");
            assertThat(number(statement, "SELECT count(*) FROM tb_user_info WHERE ssn_cycl = 0"))
                    .as("기존 계정은 차수 0 으로 시작한다 — 차수를 담지 않은 기존 토큰(0)이 배포 뒤에도 통한다").isEqualTo(users);
            assertThat(text(statement, "SELECT term_name || ':' || domain_name || ':' || deprecated_yn"
                    + " FROM meta_standard_terms WHERE eng_abbr = 'SSN_CYCL'")).isEqualTo("세션차수:수N7:N");
            assertThat(text(statement, "SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_tb_user_info_crt_dt'"))
                    .contains("tb_user_info").contains("(crt_dt)");
            assertThat(number(statement, "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_tb_user_info_ssn_cycl'"))
                    .isEqualTo(1);

            String esntlId = "V2153_BEFORE";
            statement.executeUpdate("UPDATE tb_user_info SET ssn_cycl = ssn_cycl + 1 WHERE esntl_id = '" + esntlId + "'");
            assertThat(number(statement, "SELECT ssn_cycl FROM tb_user_info WHERE esntl_id = '" + esntlId + "'"))
                    .as("무효화는 한 문장 증가다").isEqualTo(1);
            assertThatThrownBy(() -> statement.executeUpdate(
                    "UPDATE tb_user_info SET ssn_cycl = -1 WHERE esntl_id = '" + esntlId + "'"))
                    .as("차수는 음수가 될 수 없다").isInstanceOf(SQLException.class);
            statement.executeUpdate("UPDATE tb_user_info SET lck_cnt = 3 WHERE esntl_id = 'V2153_BEFORE'");
        }

        flyway(MigrationVersion.fromVersion("2.154")).migrate();

        try (var connection = openConnection(); var statement = connection.createStatement()) {
            assertThat(number(statement, "SELECT count(*) FROM tb_user_info")).isEqualTo(users);
            assertThat(text(statement, "SELECT data_type || ':' || numeric_precision || ':' || numeric_scale || ':' || is_nullable"
                    + " FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tb_user_info'"
                    + " AND column_name = 'pswd_fail_nmtm'")).isEqualTo("numeric:10:0:YES");
            assertThat(number(statement, "SELECT count(*) FROM tb_user_info WHERE esntl_id = 'V2153_BEFORE'"
                    + " AND ssn_cycl = 1 AND lck_cnt = 3 AND pswd_fail_nmtm IS NULL"))
                    .as("기존 세션 차수와 실패 이력을 보존하고 새 횟수는 0회에서 시작한다").isEqualTo(1);
        }
    }

    @Test
    @Order(2)
    @DisplayName("V2_202 는 미사용 pswd_hint·pswd_crans 쓰기를 NOT VALID CHECK 로 차단하고 V2_203 은 기존 행 검증·멱등·누락 실패를 보장한다")
    void fencesAndValidatesUnusedPasswordHintColumns() throws Exception {
        AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.201")));
        String constraint = "ck_tb_user_info_pswd_hint_unused";
        try (var c = openConnection(); var s = c.createStatement()) {
            s.executeUpdate("INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd,pswd_hint,pswd_crans) "
                    + "VALUES('V2202_FENCE','v2202-fence','v2202 fixture','!authentication-disabled!','P','N','20261231','legacy-hint',NULL)");

            var stage = flyway(MigrationVersion.fromVersion("2.202"));
            assertThatThrownBy(stage::migrate).rootCause()
                    .isInstanceOfSatisfying(SQLException.class, error -> assertThat(error.getSQLState()).isEqualTo("23514"))
                    .hasMessageContaining("pswd_hint/pswd_crans");
            assertThat(number(s, "SELECT count(*) FROM pg_constraint WHERE conname = '" + constraint + "'")).isZero();

            s.executeUpdate("UPDATE tb_user_info SET pswd_hint = NULL, pswd_crans = 'legacy-answer' WHERE esntl_id = 'V2202_FENCE'");
            assertThatThrownBy(stage::migrate).rootCause()
                    .isInstanceOfSatisfying(SQLException.class, error -> assertThat(error.getSQLState()).isEqualTo("23514"))
                    .hasMessageContaining("pswd_hint/pswd_crans");
            assertThat(number(s, "SELECT count(*) FROM pg_constraint WHERE conname = '" + constraint + "'")).isZero();

            s.executeUpdate("UPDATE tb_user_info SET pswd_crans = NULL WHERE esntl_id = 'V2202_FENCE'");

            // 사전 조회 때는 보이지 않던 비어 있지 않은 쓰기가 ALTER 잠금 직전에 커밋되는 경합을 재현한다.
            try (var executor = Executors.newSingleThreadExecutor()) {
                c.setAutoCommit(false);
                s.executeUpdate("UPDATE tb_user_info SET pswd_hint = 'raced-hint' WHERE esntl_id = 'V2202_FENCE'");
                var migration = executor.submit(stage::migrate);
                await().pollInSameThread().atMost(15, TimeUnit.SECONDS).until(() ->
                        number(s, "SELECT count(*) FROM pg_locks WHERE relation = 'tb_user_info'::regclass"
                                + " AND mode = 'AccessExclusiveLock' AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))") > 0);
                c.commit();
                c.setAutoCommit(true);
                migration.get(15, TimeUnit.SECONDS);
            }

            assertThat(text(s, "SELECT contype::text || ':' || convalidated::text FROM pg_constraint"
                    + " WHERE conrelid = 'tb_user_info'::regclass AND conname = '" + constraint + "'")).isEqualTo("c:false");
            assertRejected(s, "INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd,pswd_hint) "
                    + "VALUES('V2202_BAD1','v2202-bad1','bad1','!authentication-disabled!','P','N','20261231','')", "23514", constraint);
            assertRejected(s, "INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd,pswd_crans) "
                    + "VALUES('V2202_BAD2','v2202-bad2','bad2','!authentication-disabled!','P','N','20261231','ans')", "23514", constraint);
            assertRejected(s, "UPDATE tb_user_info SET user_nm = 'renamed' WHERE esntl_id = 'V2202_FENCE'", "23514", constraint);
            s.executeUpdate("INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd) "
                    + "VALUES('V2202_CLEAN','v2202-clean','clean','!authentication-disabled!','P','N','20261231')");
            assertThat(number(s, "SELECT count(*) FROM tb_user_info WHERE esntl_id = 'V2202_CLEAN'"
                    + " AND pswd_hint IS NULL AND pswd_crans IS NULL")).isOne();

            var validate = flyway(MigrationVersion.fromVersion("2.203"));
            assertThatThrownBy(validate::migrate).rootCause().hasMessageContaining(constraint);
            assertThat(text(s, "SELECT pswd_hint FROM tb_user_info WHERE esntl_id = 'V2202_FENCE'"))
                    .as("V2_203 은 기존 값을 자동 삭제하지 않는다").isEqualTo("raced-hint");
            assertThat(text(s, "SELECT contype::text || ':' || convalidated::text FROM pg_constraint"
                    + " WHERE conrelid = 'tb_user_info'::regclass AND conname = '" + constraint + "'")).isEqualTo("c:false");

            // V2_203 의 SHARE UPDATE EXCLUSIVE 잠금은 일반 DML 을 막지 않는다.
            c.setAutoCommit(false);
            try (var c2 = openConnection(); var s2 = c2.createStatement()) {
                s.execute("LOCK TABLE tb_user_info IN SHARE UPDATE EXCLUSIVE MODE");
                s2.execute("SET LOCAL lock_timeout = '5s'");
                assertThat(s2.executeUpdate("UPDATE tb_user_info SET user_nm = 'dml-during-validate' WHERE esntl_id = 'V2202_CLEAN'"))
                        .isOne();
            } finally {
                c.rollback();
                c.setAutoCommit(true);
            }

            s.executeUpdate("UPDATE tb_user_info SET pswd_hint = NULL WHERE esntl_id = 'V2202_FENCE'");
            validate.migrate();

            assertThat(text(s, "SELECT contype::text || ':' || convalidated::text FROM pg_constraint"
                    + " WHERE conrelid = 'tb_user_info'::regclass AND conname = '" + constraint + "'")).isEqualTo("c:true");
            assertThat(number(s, "SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()"
                    + " AND table_name = 'tb_user_info' AND column_name IN ('pswd_hint', 'pswd_crans')"
                    + " AND data_type = 'character varying' AND character_maximum_length = 300 AND is_nullable = 'YES'"))
                    .as("1단계는 Expand 전용이라 두 컬럼이 그대로 남는다").isEqualTo(2);

            s.executeUpdate("UPDATE tb_user_info SET user_nm = 'renamed-clean' WHERE esntl_id = 'V2202_FENCE'");
            assertRejected(s, "UPDATE tb_user_info SET pswd_hint = 'x' WHERE esntl_id = 'V2202_CLEAN'", "23514", constraint);
            assertRejected(s, "UPDATE tb_user_info SET pswd_crans = 'y' WHERE esntl_id = 'V2202_CLEAN'", "23514", constraint);

            String v2203 = resource("/db/migration/V2_203__validate_unused_password_hint_fence.sql");
            c.setAutoCommit(false);
            try {
                s.execute(v2203);
                c.commit();
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }

            c.setAutoCommit(false);
            try {
                s.execute("ALTER TABLE tb_user_info DROP CONSTRAINT " + constraint);
                assertThatThrownBy(() -> s.execute(v2203))
                        .isInstanceOf(SQLException.class).hasMessageContaining("없습니다");
            } finally {
                c.rollback();
                c.setAutoCommit(true);
            }

            c.setAutoCommit(false);
            try {
                s.execute("ALTER TABLE tb_user_info DROP CONSTRAINT " + constraint);
                s.execute("ALTER TABLE tb_user_info ADD CONSTRAINT " + constraint + " CHECK (pswd_hint IS NULL) NOT VALID");
                assertThatThrownBy(() -> s.execute(v2203))
                        .isInstanceOf(SQLException.class).hasMessageContaining("정의가 기대와 다릅니다");
            } finally {
                c.rollback();
                c.setAutoCommit(true);
            }

            c.setAutoCommit(false);
            try {
                s.execute("ALTER TABLE tb_user_info DROP CONSTRAINT " + constraint);
                s.execute("ALTER TABLE tb_user_info ADD CONSTRAINT " + constraint + " CHECK (true)");
                assertThatThrownBy(() -> s.execute(v2203))
                        .isInstanceOf(SQLException.class).hasMessageContaining("정의가 기대와 다릅니다");
            } finally {
                c.rollback();
                c.setAutoCommit(true);
            }
            assertThat(text(s, "SELECT contype::text || ':' || convalidated::text FROM pg_constraint"
                    + " WHERE conrelid = 'tb_user_info'::regclass AND conname = '" + constraint + "'")).isEqualTo("c:true");
        }
    }

    @Test
    @Order(3)
    @DisplayName("V2_204 는 검증된 빈 두 컬럼만 제거하고 계정과 인증 정보를 보존한다")
    void contractsUnusedPasswordHints() throws Exception {
        try (var c = openConnection(); var s = c.createStatement()) {
            String columns = "SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()"
                    + " AND table_name = 'tb_user_info' AND column_name IN ('pswd_hint', 'pswd_crans')";
            String fence = "SELECT count(*) FROM pg_constraint WHERE conrelid = 'tb_user_info'::regclass"
                    + " AND conname = 'ck_tb_user_info_pswd_hint_unused' AND convalidated";
            assertThat(number(s, columns)).isEqualTo(2);
            assertThat(number(s, fence)).isOne();
            String sql = resource("/db/migration/V2_204__drop_unused_password_hint_columns.sql");
            String drop = "ALTER TABLE tb_user_info DROP CONSTRAINT ck_tb_user_info_pswd_hint_unused";
            String add = "ALTER TABLE tb_user_info ADD CONSTRAINT ck_tb_user_info_pswd_hint_unused CHECK ";
            for (String setup : new String[] {
                    drop,
                    drop + "; " + add + "(true)",
                    drop + "; " + add + "(pswd_hint IS NULL AND pswd_crans IS NULL) NOT VALID",
                    "CREATE INDEX ix_hint_fixture ON tb_user_info(pswd_hint)"}) {
                c.setAutoCommit(false);
                try {
                    s.execute(setup);
                    assertThatThrownBy(() -> s.execute(sql)).isInstanceOf(SQLException.class)
                            .hasMessageContaining(setup.startsWith(drop)
                                    ? "V2_203에서 검증한" : "추가 의존성");
                } finally {
                    c.rollback();
                    c.setAutoCommit(true);
                }
                assertThat(number(s, columns)).isEqualTo(2);
                assertThat(number(s, fence)).isOne();
            }
            c.setAutoCommit(false);
            try (var reader = openConnection(); var lock = reader.createStatement()) {
                reader.setAutoCommit(false);
                lock.execute("LOCK TABLE tb_user_info IN ACCESS SHARE MODE");
                // 잠금 시간 초과도 55P03이므로 같은 서버에서 직접 NOWAIT가 실패한 위치와 대조한다.
                var probe = (PSQLException) catchThrowable(
                        () -> s.execute("LOCK TABLE public.tb_user_info IN ACCESS EXCLUSIVE MODE NOWAIT"));
                c.rollback();
                String routine = probe.getServerErrorMessage().getRoutine();
                assertThat(routine).isNotBlank().isNotEqualTo("ProcessInterrupts");
                var error = (PSQLException) catchThrowable(() -> s.execute(sql));
                assertThat(error.getSQLState()).isEqualTo("55P03");
                assertThat(error.getServerErrorMessage().getRoutine()).isEqualTo(routine);
                reader.rollback();
            } finally {
                c.rollback();
                c.setAutoCommit(true);
            }
            assertThat(number(s, columns)).isEqualTo(2);
            assertThat(number(s, fence)).isOne();
            s.execute("CREATE TEMP TABLE expected_users AS SELECT esntl_id, user_id, pswd, ssn_cycl FROM tb_user_info");
            var contract = flyway(MigrationVersion.fromVersion("2.204"));
            contract.migrate();
            assertThat(number(s, columns)).isZero();
            assertThat(number(s, fence)).isZero();
            assertThat(number(s, "SELECT count(*) FROM tb_user_info u FULL JOIN expected_users e USING (esntl_id)"
                    + " WHERE u.esntl_id IS NULL OR e.esntl_id IS NULL OR (u.user_id, u.pswd, u.ssn_cycl)"
                    + " IS DISTINCT FROM (e.user_id, e.pswd, e.ssn_cycl)")).isZero();
            assertThat(contract.migrate().migrationsExecuted).isZero();
        }
    }

    private static void assertRejected(Statement statement, String sql, String state, String messagePart) {
        assertThatThrownBy(() -> statement.executeUpdate(sql))
                .isInstanceOfSatisfying(SQLException.class, error -> {
                    assertThat(error.getSQLState()).isEqualTo(state);
                    assertThat(error.getMessage()).contains(messagePart);
                });
    }

    private static String resource(String path) throws IOException {
        try (InputStream stream = SessionCycleMigrationIntegrationTest.class.getResourceAsStream(path)) {
            assertThat(stream).as("마이그레이션 리소스가 있어야 한다: %s", path).isNotNull();
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static long number(Statement statement, String query) throws SQLException {
        try (ResultSet result = statement.executeQuery(query)) {
            assertThat(result.next()).as("질의가 행을 돌려주지 않았다: %s", query).isTrue();
            return result.getLong(1);
        }
    }

    private static String text(Statement statement, String query) throws SQLException {
        try (ResultSet result = statement.executeQuery(query)) {
            assertThat(result.next()).as("질의가 행을 돌려주지 않았다: %s", query).isTrue();
            return result.getString(1);
        }
    }
}
