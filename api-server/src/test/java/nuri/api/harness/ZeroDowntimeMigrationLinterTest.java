package nuri.api.harness;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * Zero-Downtime Migration Safety Linter.
 *
 * <p>파괴적 DDL을 차단하는 것뿐 아니라 예외 자체도 fail-closed로 관리한다. 레지스트리 도입 전에
 * 적용된 Flyway 파일은 checksum을 바꿀 수 없으므로 자유형 {@code linter:ignore}를 소급 수정하지 않는다.
 * 대신 파일별 marker 수와 전체 내용 fingerprint를 {@code zdm-waivers.json}에 동결하고, 이를 승인으로
 * 간주하지 않는 legacy debt로 추적한다. 새 예외는 SQL marker의 안정 ID와 승인 메타데이터가 1:1로
 * 결속되어야 한다.
 */
@Tag("governance-harness")
class ZeroDowntimeMigrationLinterTest {

    private static final Logger log = LoggerFactory.getLogger(ZeroDowntimeMigrationLinterTest.class);
    private static final ObjectMapper JSON = JsonMapper.builder().configureForJackson2().build();

    private static final String WAIVER_REGISTRY_PATH = "config/governance/zdm-waivers.json";
    private static final String LEGACY_STATUS = "legacy-debt-unapproved";
    private static final String LEGACY_DEBT_CENSUS_SHA256 =
            "ee36a95c7e73bd0db853130e11ec5398e6a266ce934277b61d1d504106b54b69";
    private static final int LEGACY_DEBT_FILE_COUNT = 43;
    private static final int LEGACY_DEBT_IGNORE_COUNT = 188;
    private static final Pattern WAIVER_DIRECTIVE = Pattern.compile(
            "\\blinter:(ignore|disable-file)\\b(?:\\s+(ZDM-\\d{4}-\\d{4})(?![A-Za-z0-9-])"
                    + "(?:\\s+([^\\r\\n]+))?)?");
    private static final Pattern STRUCTURED_WAIVER_ID = Pattern.compile("ZDM-\\d{4}-\\d{4}");
    private static final Pattern SHA256 = Pattern.compile("[a-f0-9]{64}");

    /**
     * Contract 는 선행 Expand 가 <b>배포된 뒤</b> 최소 이 기간을 관측해야 한다.
     *
     * <p>버전 순서만 보면 Expand 와 Contract 를 같은 릴리스에 함께 실을 수 있다 — 그러면 구버전
     * 인스턴스가 살아 있는 동안 구조가 사라져 무중단이 깨진다. 무중단 가이드 §3 의 권고 기준
     * (최소 1개 릴리스이면서 7일)을 여기서 강제한다.
     */
    private static final int EXPAND_OBSERVATION_MIN_DAYS = 7;
    private static final Pattern RELEASE_TAG = Pattern.compile("v\\d+\\.\\d+\\.\\d+");

    /**
     * 관측 기간 정책(2026-09-16) 이전에 승인된 Contract waiver 다. 당시에는 Expand 와 Contract 를
     * 같은 배치로 배포했으므로 배포·관측 기록이 존재하지 않는다.
     *
     * <p>소급 승인이 아니라 <b>동결</b>이다. 면제는 {@code id|대상|expandMigration} 조합이 정확히
     * 일치할 때만 성립한다 — 같은 id 를 다른 대상에 재사용하거나 승인일을 되돌려 적어도 면제되지
     * 않는다.
     */
    private static final Set<String> PRE_POLICY_CONTRACT_WAIVERS = Set.of(
            "ZDM-2026-0006|api-server/src/main/resources/db/migration/V2_90__retire_blog_domain.sql|api-server/src/main/resources/db/migration/V2_89__fence_retired_blog_writes.sql",
            "ZDM-2026-0007|api-server/src/main/resources/db/migration/V2_90__retire_blog_domain.sql|api-server/src/main/resources/db/migration/V2_89__fence_retired_blog_writes.sql",
            "ZDM-2026-0008|api-server/src/main/resources/db/migration/V2_90__retire_blog_domain.sql|api-server/src/main/resources/db/migration/V2_89__fence_retired_blog_writes.sql",
            "ZDM-2026-0009|api-server/src/main/resources/db/migration/V2_90__retire_blog_domain.sql|api-server/src/main/resources/db/migration/V2_89__fence_retired_blog_writes.sql",
            "ZDM-2026-0010|api-server/src/main/resources/db/migration/V2_90__retire_blog_domain.sql|api-server/src/main/resources/db/migration/V2_89__fence_retired_blog_writes.sql",
            "ZDM-2026-0030|api-server/src/main/resources/db/migration/V2_93__contract_standard_text_lengths.sql|api-server/src/main/resources/db/migration/V2_92__fence_standard_lengths_and_normalize_sms.sql",
            "ZDM-2026-0031|api-server/src/main/resources/db/migration/V2_93__contract_standard_text_lengths.sql|api-server/src/main/resources/db/migration/V2_92__fence_standard_lengths_and_normalize_sms.sql",
            "ZDM-2026-0032|api-server/src/main/resources/db/migration/V2_93__contract_standard_text_lengths.sql|api-server/src/main/resources/db/migration/V2_92__fence_standard_lengths_and_normalize_sms.sql",
            "ZDM-2026-0033|api-server/src/main/resources/db/migration/V2_93__contract_standard_text_lengths.sql|api-server/src/main/resources/db/migration/V2_92__fence_standard_lengths_and_normalize_sms.sql",
            "ZDM-2026-0034|api-server/src/main/resources/db/migration/V2_93__contract_standard_text_lengths.sql|api-server/src/main/resources/db/migration/V2_92__fence_standard_lengths_and_normalize_sms.sql",
            "ZDM-2026-0038|api-server/src/main/resources/db/migration/V2_96__contract_institution_times_and_encrypted_rrno.sql|api-server/src/main/resources/db/migration/V2_95__fence_institution_times_and_menu_program_refs.sql",
            "ZDM-2026-0039|api-server/src/main/resources/db/migration/V2_96__contract_institution_times_and_encrypted_rrno.sql|api-server/src/main/resources/db/migration/V2_95__fence_institution_times_and_menu_program_refs.sql",
            "ZDM-2026-0040|api-server/src/main/resources/db/migration/V2_96__contract_institution_times_and_encrypted_rrno.sql|api-server/src/main/resources/db/migration/V2_94__expand_program_keys_and_encrypted_rrno.sql");

    /**
     * 사용자가 관측 기간 없이 승인한 Contract waiver 다(2026-10-05 — "이번만 내 승인하에 규칙을 무시하고
     * 진행해"). 템플릿 프로젝트라 선행 Expand 와 같은 릴리스에 싣는다. 운영 중인 도입 기관은 승계하지 않는다.
     *
     * <p>정책 완화가 아니라 <b>이름 붙은 한 건의 예외</b>다. {@code id|대상|expandMigration} 조합이 정확히 일치할 때만
     * 면제한다 — 다른 Contract 는 종전대로 릴리스 기록과 7일 관측을 요구한다. 선행 Expand 의 실재·버전 선후 검사는 그대로다.
     */
    private static final Set<String> USER_APPROVED_SAME_RELEASE_CONTRACTS = Set.of(
            "ZDM-2026-0041|api-server/src/main/resources/db/migration/V2_127__drop_retired_program_ledger_and_personal_page_contents.sql|api-server/src/main/resources/db/migration/V2_126__backfill_menu_routes_from_legacy_program_names.sql",
            "ZDM-2026-0042|api-server/src/main/resources/db/migration/V2_127__drop_retired_program_ledger_and_personal_page_contents.sql|api-server/src/main/resources/db/migration/V2_124__retire_program_permission_grants.sql",
            "ZDM-2026-0043|api-server/src/main/resources/db/migration/V2_127__drop_retired_program_ledger_and_personal_page_contents.sql|api-server/src/main/resources/db/migration/V2_125__retire_my_page_menu.sql");

    /**
     * ALTER TABLE 한 문장 — {@code IF EXISTS}·{@code ONLY}·이름 뒤 {@code *} 를 건너, 표 이름 다음부터 문장 끝(;)까지를 동작 목록으로
     * 잡는다(2026-11-19). 종전 세 패턴은 표 이름 바로 뒤의 첫 동작만 보아 {@code ALTER TABLE ONLY t DROP COLUMN c},
     * {@code ALTER TABLE IF EXISTS t DROP COLUMN c}, {@code ALTER TABLE t ADD …, DROP COLUMN c},
     * {@code ALTER COLUMN c SET DATA TYPE …} 가 통과했다(헌법 제7조는 모든 타입 변경을 막는다). 표 이름은 공백이 든 인용 식별자도
     * 읽고, 문장 끝(;)은 작은따옴표 문자열 밖에서만 찾는다({@code DEFAULT ';'} 뒤의 동작을 놓치지 않는다). 동작은 괄호·따옴표·달러
     * 인용 밖의 쉼표로 나눠 하나씩 본다. 예외 표시({@code linter:ignore})는 종전처럼 문장 첫 줄에서 읽는다.
     */
    private static final Pattern ALTER_TABLE_STATEMENT = Pattern.compile(
            "(?is)\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(?:\"[^\"]*\"|[^\\s,;(\"])+(?:\\s*\\*)?\\s+"
                    + "((?:'(?:[^']|'')*'|[^;'])*)");
    private static final Pattern DOLLAR_QUOTE_TAG = Pattern.compile("\\$(?:[A-Za-z_][A-Za-z0-9_]*)?\\$");
    private static final Pattern DROP_COLUMN_ACTION = Pattern.compile(
            "(?is)^DROP\\s+(?:COLUMN\\s+)?(?!CONSTRAINT\\b)\\w+");
    private static final Pattern ALTER_TYPE_ACTION = Pattern.compile(
            "(?is)^ALTER\\s+(?:COLUMN\\s+)?\\S+\\s+(?:SET\\s+DATA\\s+)?TYPE\\b");
    private static final Pattern RENAME_ACTION = Pattern.compile("(?is)^RENAME\\s+(?!CONSTRAINT\\b)");
    private static final String DROP_COLUMN_MESSAGE =
            "DROP COLUMN은 하위 호환성을 파괴합니다. Expand-and-Contract 최종 배포에서만 수행하십시오.";
    private static final String ALTER_TYPE_MESSAGE =
            "ALTER COLUMN TYPE은 lock/rewrite 위험이 있습니다. 신규 컬럼과 backfill을 사용하십시오.";
    private static final String RENAME_MESSAGE = "RENAME COLUMN/TABLE은 구버전 소비자를 즉시 파괴합니다.";
    private static final Pattern ADD_CLAUSE_PATTERN = Pattern.compile(
            "(?is)\\bADD\\s+(?:COLUMN\\s+)?(.*?)(?:,|$|;)");
    /** 이름 붙은 CHECK 제약 추가 — 컬럼을 더하지 않으므로 NOT NULL 컬럼 판정 밖이다. */
    private static final Pattern CHECK_CONSTRAINT_CLAUSE = Pattern.compile("(?is)\\s*CONSTRAINT\\s+[a-z0-9_]+\\s+CHECK\\b.*");
    private static final Pattern FORBIDDEN_DROP_TABLE = Pattern.compile("(?is)\\bDROP\\s+TABLE\\b");
    private static final Pattern FORBIDDEN_DROP_SEQUENCE = Pattern.compile("(?is)\\bDROP\\s+SEQUENCE\\b");
    private static final Pattern FORBIDDEN_TRUNCATE = Pattern.compile(
            "(?is)\\bTRUNCATE\\s+(?:TABLE\\s+)?\\S+");
    /**
     * Contract(축소) 단계의 표식 — 구조를 <b>없애는</b> DDL 이다.
     *
     * <p>같은 파괴적 DDL 이라도 타입 변경은 Expand 로 우회할 수 있는 반면, DROP·RENAME 은
     * 구버전 애플리케이션이 참조하던 것을 실제로 제거한다 — 헌법 제7조의 4단계 중 마지막이다.
     * 그래서 이 형태의 waiver 에만 선행 Expand 를 요구한다.
     */
    private static final Pattern CONTRACT_PHASE_OBJECT_DROP = Pattern.compile("(?is)\\bDROP\\s+(?:TABLE|SEQUENCE)\\b");

    /** Flyway 버전 접두 — {@code V2_72__...} 의 {@code 2_72} 를 뽑는다. */
    private static final Pattern MIGRATION_VERSION = Pattern.compile("^V(\\d+(?:_\\d+)*)__");

    private static final Pattern FORBIDDEN_SEQ_RENAME = Pattern.compile(
            "(?is)\\bALTER\\s+SEQUENCE\\s+\\S+\\s+RENAME\\s+");

    private static final String HISTORY_MIGRATION_DIR = "api-server/src/main/resources/db/migration/";
    /** 블롭을 읽지 못했을 때의 문구 — 블롭마다 git show 를 띄우던 때와 같은 문구를 유지한다. */
    private static final String HISTORY_BLOB_FAILURE = "Git show 실패: 기준 object/ref와 조상 관계를 확인하십시오.";
    /** cat-file 일괄 응답의 머리 줄: {@code <oid> <type> <size>}. */
    private static final Pattern BATCH_HEADER = Pattern.compile("([0-9a-f]{40}|[0-9a-f]{64}) (\\S+) (\\d{1,18})");

    @Test
    @DisplayName("ADD CONSTRAINT 의 CHECK 안 IS NOT NULL 은 컬럼 추가가 아니다 — DEFAULT 없는 NOT NULL 컬럼 추가는 여전히 막는다")
    void addNotNullTargetsColumnsNotCheckConstraints() {
        List<String> violations = new ArrayList<>();
        checkAddNotNullViolation("V9__x.sql",
                "ALTER TABLE t ADD CONSTRAINT ck_t_a CHECK (a IS NULL OR (b IS NOT NULL AND c IS NOT NULL));\n", violations);
        assertThat(violations).isEmpty();

        checkAddNotNullViolation("V9__x.sql", "ALTER TABLE t ADD COLUMN a varchar(8) NOT NULL;\n", violations);
        assertThat(violations).singleElement().asString().contains("DEFAULT 없는 NOT NULL 컬럼 추가");
        violations.clear();
        checkAddNotNullViolation("V9__x.sql", "ALTER TABLE t ADD a varchar(8) NOT NULL;\n", violations);
        assertThat(violations).hasSize(1);
        violations.clear();
        // 같은 문장에서 CHECK 뒤에 붙은 NOT NULL 컬럼 추가는 따로 잡는다.
        checkAddNotNullViolation("V9__x.sql",
                "ALTER TABLE t ADD CONSTRAINT ck_t_b CHECK (b IN ('x', 'y')), ADD COLUMN d integer NOT NULL;\n", violations);
        assertThat(violations).hasSize(1).allMatch(v -> v.contains("d integer NOT NULL"));
        violations.clear();
        checkAddNotNullViolation("V9__x.sql", "ALTER TABLE t ADD COLUMN e integer NOT NULL DEFAULT 0;\n", violations);
        assertThat(violations).isEmpty();
    }

    /**
     * [2026-11-19] 문법을 조금 바꿔 파괴적 DDL 을 통과시키지 못한다 — 종전 패턴은 표 이름 바로 뒤의 첫 동작만 보아 IF EXISTS·ONLY·
     * 한 문장의 여러 동작·SET DATA TYPE 이 모두 통과했다(헌법 제7조). 각 형태가 정확히 한 건으로 잡히고, 파괴적이지 않은 형태와
     * 예외 표시가 있는 문장은 잡히지 않는다.
     */
    @Test
    @DisplayName("ALTER TABLE 의 IF EXISTS·ONLY·여러 동작·SET DATA TYPE 변형도 파괴적 DDL 로 잡는다")
    void destructiveAlterTableVariantsCannotBypassTheLinter() {
        for (String sql : List.of(
                "ALTER TABLE t DROP COLUMN c;",
                "ALTER TABLE ONLY t DROP COLUMN c;",
                "ALTER TABLE IF EXISTS t DROP COLUMN c;",
                "ALTER TABLE IF EXISTS ONLY public.t DROP c;",
                "ALTER TABLE t ADD COLUMN x numeric(10,2), DROP COLUMN IF EXISTS c;",
                "ALTER TABLE t\n    ADD COLUMN x integer,\n    DROP COLUMN y;",
                "ALTER TABLE t ALTER COLUMN c TYPE bigint;",
                "ALTER TABLE ONLY t ALTER COLUMN c SET DATA TYPE bigint;",
                "ALTER TABLE t ADD CONSTRAINT ck_t CHECK (a IN ('x,y', 'z')), ALTER c SET DATA TYPE text;",
                "ALTER TABLE ONLY t RENAME COLUMN a TO b;",
                "ALTER TABLE IF EXISTS t RENAME TO u;",
                // 따옴표·주석 경계(Codex 검토): 문자열 속 ; 와 -- 가 뒤 동작을 가리지 않고, 공백 든 인용 식별자도 표 이름이다.
                "ALTER TABLE t ADD COLUMN x text DEFAULT ';', DROP COLUMN legacy;",
                "ALTER TABLE t ADD COLUMN x text DEFAULT '--', DROP COLUMN y;",
                "ALTER TABLE \"my table\" DROP COLUMN c;",
                // DO 블록 본문은 실행되는 코드다 — 달러 인용 안의 DDL 도 잡는다.
                "DO $$ BEGIN ALTER TABLE t DROP COLUMN c; END $$;",
                "DO $$ BEGIN EXECUTE 'ALTER TABLE t DROP COLUMN c'; END $$;")) {
            List<String> violations = new ArrayList<>();
            checkAlterTableActions("V9__x.sql", stripSqlComments(sql), violations);
            assertThat(violations).as(sql).hasSize(1);
        }
        for (String sql : List.of(
                "ALTER TABLE t ADD COLUMN c varchar(30);",
                "ALTER TABLE ONLY t DROP CONSTRAINT ck_t;",
                "ALTER TABLE t ALTER COLUMN c DROP DEFAULT, ALTER COLUMN c SET DEFAULT 'a,b';",
                "ALTER TABLE t RENAME CONSTRAINT a TO b;",
                "ALTER TABLE t ADD CONSTRAINT ck_t CHECK (a IN ('DROP COLUMN x', 'y'));",
                "ALTER TABLE ONLY t DROP COLUMN c; -- linter:ignore ZDM-2026-9999 fixture",
                // 문자열 리터럴 안의 글자는 동작이 아니다.
                "ALTER TABLE t ADD COLUMN x text DEFAULT $$x, DROP COLUMN fake$$;",
                "ALTER TABLE t ADD COLUMN x text DEFAULT 'it''s, DROP COLUMN z';",
                "-- ALTER TABLE t DROP COLUMN c;\nALTER TABLE t ADD COLUMN c integer;",
                "/* ALTER TABLE t DROP COLUMN c; */ ALTER TABLE t ADD COLUMN c integer;")) {
            List<String> violations = new ArrayList<>();
            checkAlterTableActions("V9__x.sql", stripSqlComments(sql), violations);
            assertThat(violations).as(sql).isEmpty();
        }
        // Contract(축소) 판정도 같은 분해를 쓴다 — 열 제거·이름 변경은 어느 위치에 있어도 Contract 다. 타입 변경과 추가는 아니다.
        assertThat(isContractPhaseDdl("ALTER TABLE ONLY t DROP COLUMN c;")).isTrue();
        assertThat(isContractPhaseDdl("ALTER TABLE t ADD COLUMN a integer, DROP COLUMN b;")).isTrue();
        assertThat(isContractPhaseDdl("ALTER TABLE IF EXISTS t RENAME COLUMN a TO b;")).isTrue();
        assertThat(isContractPhaseDdl("DROP TABLE t;")).isTrue();
        assertThat(isContractPhaseDdl("ALTER TABLE t ALTER COLUMN c SET DATA TYPE bigint;")).isFalse();
        assertThat(isContractPhaseDdl("ALTER TABLE t ADD COLUMN c varchar(30);")).isFalse();
    }

    @Test
    void migrationHistoryRejectsModifiedProtectedVersion(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        writeHistorySql(root, "V1__original.sql", "SELECT 2;\n");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
        fixture.git("add", ".");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
        fixture.git("commit", "-qm", "alter protected migration");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
    }

    @Test
    void migrationHistoryObservesWorktreeChangesAfterPreviousCheck(@TempDir Path root) throws Exception {
        historyFixture(root);
        assertThat(migrationHistoryViolations(root, Map.of())).isEmpty();

        writeHistorySql(root, "V1__original.sql", "SELECT 9;\n");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));

        writeHistorySql(root, "V1__original.sql", "SELECT 1;\n");
        assertThat(migrationHistoryViolations(root, Map.of())).isEmpty();
    }

    @Test
    void migrationHistoryRejectsDeletedAndRenamedVersions(@TempDir Path root) throws Exception {
        historyFixture(root);
        Files.move(root.resolve(HISTORY_MIGRATION_DIR + "V1__original.sql"),
                root.resolve(HISTORY_MIGRATION_DIR + "V2__renamed.sql"));
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
        Files.delete(root.resolve(HISTORY_MIGRATION_DIR + "V2__renamed.sql"));
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
    }

    @Test
    void migrationHistoryCannotMaskIndexOrCommittedTamperingWithRestoredWorktree(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        writeHistorySql(root, "V1__original.sql", "SELECT 9;\n");
        fixture.git("add", ".");
        writeHistorySql(root, "V1__original.sql", "SELECT 1;\n");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
        fixture.git("commit", "-qm", "protected migration tampering");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
    }

    @Test
    void migrationHistoryRejectsProtectedVersionRemovedFromIndexOrCommitWithWorktreeCopy(@TempDir Path root)
            throws Exception {
        // index·커밋에서만 지우고 작업 트리 사본(같은 내용의 일반 파일)을 남긴 경우다. 작업 트리 판정은 통과하므로
        // cat-file 의 `<name> missing` 응답을 파일별 위반으로 내는 분기만 이것을 잡는다(전체 검사 실패가 아니다).
        HistoryFixture fixture = historyFixture(root);
        String unreadable = "V1__original.sql: 커밋 또는 index의 보호 versioned SQL을 읽을 수 없습니다.";
        fixture.git("rm", "--cached", "-q", HISTORY_MIGRATION_DIR + "V1__original.sql");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.endsWith(unreadable))
                .noneMatch(v -> v.startsWith("Versioned migration Git history 검증 실패"));
        fixture.git("commit", "-qm", "drop protected migration from history only");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.endsWith(unreadable))
                .noneMatch(v -> v.startsWith("Versioned migration Git history 검증 실패"));
    }

    @Test
    void migrationHistoryAllowsNewVersionRepeatableAndCheckoutNewlines(@TempDir Path root) throws Exception {
        historyFixture(root);
        writeHistorySql(root, "V2__new.sql", "SELECT 2;\n");
        writeHistorySql(root, "R__refresh.sql", "SELECT 3;\n");
        writeHistorySql(root, "V1__original.sql", "SELECT 1;\r\n");
        assertThat(migrationHistoryViolations(root, Map.of())).isEmpty();
    }

    @Test
    void migrationHistoryRejectsMissingProtectedRef(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        fixture.git("update-ref", "-d", "refs/remotes/origin/main");
        assertThat(migrationHistoryViolations(root, Map.of())).isNotEmpty();
    }

    @Test
    void migrationHistoryRejectsShallowHistory(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        Files.writeString(root.resolve(".git/shallow"), fixture.base() + "\n");
        assertThat(migrationHistoryViolations(root, Map.of())).isNotEmpty();
    }

    @Test
    void migrationHistoryAcceptsValidPullRequestAndRejectsTampering(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        fixture.git("checkout", "-qb", "feature");
        writeHistorySql(root, "V2__new.sql", "SELECT 2;\n");
        fixture.git("add", ".");
        fixture.git("commit", "-qm", "new migration");
        String head = fixture.git("rev-parse", "HEAD");
        fixture.git("checkout", "-q", "main");
        fixture.git("merge", "--no-ff", "-qm", "tested merge", "feature");
        Map<String, String> env = historyEvent(root, "pull_request", "refs/pull/7/merge",
                fixture.git("rev-parse", "HEAD"), Map.of("pull_request", Map.of(
                        "base", Map.of("sha", fixture.base(), "ref", "main"), "head", Map.of("sha", head))));
        assertThat(migrationHistoryViolations(root, env)).isEmpty();
        writeHistorySql(root, "V1__original.sql", "SELECT 9;\n");
        assertThat(migrationHistoryViolations(root, env)).anyMatch(v -> v.contains("V1__original.sql"));
    }

    @Test
    void migrationHistoryRejectsForgedPullRequestParentsAndCheckout(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        Map<String, String> env = historyEvent(root, "pull_request", "refs/pull/7/merge", fixture.base(),
                Map.of("pull_request", Map.of("base", Map.of("sha", fixture.base(), "ref", "main"),
                        "head", Map.of("sha", fixture.base()))));
        assertThat(migrationHistoryViolations(root, env)).isNotEmpty();
        env = historyEvent(root, "workflow_dispatch", "refs/heads/main", "a".repeat(40), Map.of());
        assertThat(migrationHistoryViolations(root, env)).isNotEmpty();
    }

    @Test
    void migrationHistoryAcceptsPushBeforeAndRejectsZeroMissingOrUnknownBase(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        writeHistorySql(root, "V2__new.sql", "SELECT 2;\n");
        fixture.git("add", ".");
        fixture.git("commit", "-qm", "new migration");
        String head = fixture.git("rev-parse", "HEAD");
        fixture.git("update-ref", "refs/remotes/origin/main", head);
        assertThat(migrationHistoryViolations(root,
                historyEvent(root, "push", "refs/heads/main", head, Map.of("before", fixture.base())))).isEmpty();
        for (String invalid : List.of("", "0".repeat(40), "a".repeat(40))) {
            assertThat(migrationHistoryViolations(root,
                    historyEvent(root, "push", "refs/heads/main", head, Map.of("before", invalid))))
                    .as("invalid push before: %s", invalid).isNotEmpty();
        }
        assertThat(migrationHistoryViolations(root, historyEvent(root, "push", "refs/heads/main", head,
                Map.of("before", fixture.base(), "forced", true)))).isNotEmpty();
    }

    @Test
    void migrationHistoryRejectsNonAncestorPushBefore(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        fixture.git("checkout", "-qb", "other");
        Files.writeString(root.resolve("other.txt"), "other\n");
        fixture.git("add", ".");
        fixture.git("commit", "-qm", "other branch");
        String other = fixture.git("rev-parse", "HEAD");
        fixture.git("checkout", "-q", "main");
        assertThat(migrationHistoryViolations(root, historyEvent(root, "push", "refs/heads/main",
                fixture.base(), Map.of("before", other)))).isNotEmpty();
    }

    @Test
    void migrationHistoryRejectsInheritedStackedPullRequestTampering(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        fixture.git("checkout", "-qb", "parent");
        writeHistorySql(root, "V1__original.sql", "SELECT 8;\n");
        fixture.git("add", ".");
        fixture.git("commit", "-qm", "parent tampering");
        String base = fixture.git("rev-parse", "HEAD");
        fixture.git("checkout", "-qb", "child");
        writeHistorySql(root, "V2__new.sql", "SELECT 2;\n");
        fixture.git("add", ".");
        fixture.git("commit", "-qm", "child addition");
        String head = fixture.git("rev-parse", "HEAD");
        fixture.git("checkout", "-q", "parent");
        fixture.git("merge", "--no-ff", "-qm", "tested stacked merge", "child");
        assertThat(migrationHistoryViolations(root, historyEvent(root, "pull_request", "refs/pull/8/merge",
                fixture.git("rev-parse", "HEAD"), Map.of("pull_request", Map.of(
                        "base", Map.of("sha", base, "ref", "parent"), "head", Map.of("sha", head))))))
                .anyMatch(v -> v.contains("V1__original.sql"));
    }

    @Test
    void migrationHistorySupportsManualProtectedTagAndContinuousDeployRuns(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        fixture.git("tag", "v1.0.0");
        assertThat(migrationHistoryViolations(root,
                historyEvent(root, "workflow_dispatch", "refs/heads/main", fixture.base(), Map.of()))).isEmpty();
        assertThat(migrationHistoryViolations(root, historyEvent(root, "push", "refs/tags/v1.0.0",
                fixture.base(), Map.of("before", "0".repeat(40))))).isEmpty();
        assertThat(migrationHistoryViolations(root, historyEvent(root, "workflow_run", "refs/heads/main",
                fixture.base(), Map.of("workflow_run", Map.of("head_sha", fixture.base()))))).isEmpty();
        assertThat(migrationHistoryViolations(root, historyEvent(root, "workflow_run", "refs/heads/main",
                fixture.base(), Map.of("workflow_run", Map.of("head_sha", "a".repeat(40)))))).isNotEmpty();
        fixture.git("checkout", "-qb", "unmerged");
        writeHistorySql(root, "V2__new.sql", "SELECT 2;\n");
        fixture.git("add", ".");
        fixture.git("commit", "-qm", "unmerged change");
        fixture.git("tag", "v2.0.0");
        String unmerged = fixture.git("rev-parse", "HEAD");
        assertThat(migrationHistoryViolations(root, historyEvent(root, "push", "refs/tags/v2.0.0",
                unmerged, Map.of("before", "0".repeat(40))))).isNotEmpty();
        assertThat(migrationHistoryViolations(root, historyEvent(root, "workflow_run", "refs/heads/main",
                unmerged, Map.of("workflow_run", Map.of("head_sha", unmerged))))).isNotEmpty();
    }

    @Test
    void migrationHistoryRejectsMissingEventOrUnsupportedCiEvent(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        assertThat(migrationHistoryViolations(root, Map.of("GITHUB_ACTIONS", "true"))).isNotEmpty();
        assertThat(migrationHistoryViolations(root,
                historyEvent(root, "schedule", "refs/heads/main", fixture.base(), Map.of()))).isNotEmpty();
    }

    @Test
    void migrationHistoryDoesNotUseProducerGitForVerifiedProjection(@TempDir Path root) throws Exception {
        historyFixture(root);
        Path artifact = root.resolve("build/artifact");
        writeProjectedHistoryProfile(artifact);
        writeHistorySql(artifact, "V1__baseline.sql", "SELECT 9;\n");
        assertThat(migrationHistoryViolations(artifact, Map.of("GITHUB_ACTIONS", "true"))).isEmpty();
        Files.delete(artifact.resolve("reusable-base-lock.json"));
        assertThat(migrationHistoryViolations(artifact, Map.of())).isNotEmpty();
    }

    @Test
    void migrationHistoryRejectsUnmarkedSourceBelowProducerGit(@TempDir Path root) throws Exception {
        historyFixture(root);
        Path artifact = root.resolve("build/unmarked");
        writeUnmarkedPresets(artifact);
        writeHistorySql(artifact, "V1__baseline.sql", "SELECT 9;\n");
        assertThat(migrationHistoryViolations(artifact, Map.of())).isNotEmpty();
    }

    @Test
    void migrationHistoryStillChecksAdopterWithItsOwnGit(@TempDir Path root) throws Exception {
        historyFixture(root);
        writeProjectedHistoryProfile(root);
        writeHistorySql(root, "V1__original.sql", "SELECT 9;\n");
        assertThat(migrationHistoryViolations(root, Map.of())).anyMatch(v -> v.contains("V1__original.sql"));
    }

    @Test
    void migrationHistoryAcceptsVerifiedProjectionWithFreshGitInit(@TempDir Path root) throws Exception {
        historyFixture(root);
        Path artifact = root.resolve("build/fresh-projection");
        writeProjectedHistoryProfile(artifact);
        Files.createDirectories(artifact.resolve(".github"));
        Files.writeString(artifact.resolve(".github/required-checks.json"), "{\"branch\":\"main\"}");
        writeHistorySql(artifact, "V1__baseline.sql", "SELECT 9;\n");
        historyGit(artifact, "init", "--quiet");

        assertThat(ReusableHarnessProfile.load(artifact).projected()).isTrue();
        assertThat(artifact.resolve(".git")).isDirectory();
        assertThat(Files.isSameFile(artifact,
                Path.of(historyGit(artifact, "rev-parse", "--show-toplevel").strip()))).isTrue();
        assertThat(historyGit(artifact, "for-each-ref", "--format=%(refname)")).isBlank();
        assertThatThrownBy(() -> historyCommit(artifact, "HEAD")).isInstanceOf(IOException.class);
        assertThat(migrationHistoryViolations(artifact, Map.of())).isEmpty();
        assertThat(migrationHistoryViolations(artifact, Map.of("GITHUB_ACTIONS", "true"))).isEmpty();
    }

    @Test
    void migrationHistoryRejectsCorruptGitMetadataInFreshProjection(@TempDir Path root) throws Exception {
        historyFixture(root);
        for (String metadata : List.of("HEAD", "packed-refs")) {
            Path artifact = root.resolve("build/broken-" + metadata);
            writeProjectedHistoryProfile(artifact);
            historyGit(artifact, "init", "--quiet");
            Files.writeString(artifact.resolve(".git").resolve(metadata), "invalid Git metadata\n");

            assertThat(migrationHistoryViolations(artifact, Map.of())).isNotEmpty();
            assertThat(migrationHistoryViolations(artifact, Map.of("GITHUB_ACTIONS", "true"))).isNotEmpty();
        }
    }

    @Test
    void migrationHistoryRejectsShallowFreshProjection(@TempDir Path root) throws Exception {
        writeProjectedHistoryProfile(root);
        historyGit(root, "init", "--quiet");
        Files.writeString(root.resolve(".git/shallow"), "a".repeat(40) + "\n");

        assertThat(migrationHistoryViolations(root, Map.of())).isNotEmpty();
        assertThat(migrationHistoryViolations(root, Map.of("GITHUB_ACTIONS", "true"))).isNotEmpty();
    }

    @Test
    void migrationHistoryRejectsUnmarkedFreshGitInit(@TempDir Path root) throws Exception {
        historyFixture(root);
        Path artifact = root.resolve("build/unmarked-fresh-repository");
        writeUnmarkedPresets(artifact);
        Files.createDirectories(artifact.resolve(".github"));
        Files.writeString(artifact.resolve(".github/required-checks.json"), "{\"branch\":\"main\"}");
        writeHistorySql(artifact, "V1__baseline.sql", "SELECT 9;\n");
        historyGit(artifact, "init", "--quiet");

        assertThat(ReusableHarnessProfile.load(artifact).projected()).isFalse();
        assertThat(artifact.resolve(".git")).isDirectory();
        assertThat(historyGit(artifact, "for-each-ref", "--format=%(refname)")).isBlank();
        assertThatThrownBy(() -> historyCommit(artifact, "HEAD")).isInstanceOf(IOException.class);
        assertThat(migrationHistoryViolations(artifact, Map.of())).isNotEmpty();
        assertThat(migrationHistoryViolations(artifact, Map.of("GITHUB_ACTIONS", "true"))).isNotEmpty();
    }

    @Test
    void migrationHistoryStillChecksProjectedAdopterWithDetachedHeadAndNoRefs(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        writeProjectedHistoryProfile(root);
        fixture.git("checkout", "--detach", "-q", fixture.base());
        fixture.git("update-ref", "-d", "refs/heads/main");
        fixture.git("update-ref", "-d", "refs/remotes/origin/main");

        assertThat(ReusableHarnessProfile.load(root).projected()).isTrue();
        assertThat(historyCommit(root, "HEAD")).isEqualTo(fixture.base());
        assertThat(historyGit(root, "for-each-ref", "--format=%(refname)")).isBlank();
        assertThat(migrationHistoryViolations(root, Map.of())).isNotEmpty();
        assertThat(migrationHistoryViolations(root, Map.of("GITHUB_ACTIONS", "true"))).isNotEmpty();
    }

    @Test
    void migrationHistoryStillChecksProjectedAdopterWithRefsAndUnbornHead(@TempDir Path root) throws Exception {
        HistoryFixture fixture = historyFixture(root);
        writeProjectedHistoryProfile(root);
        fixture.git("symbolic-ref", "HEAD", "refs/heads/unborn");

        assertThat(ReusableHarnessProfile.load(root).projected()).isTrue();
        assertThatThrownBy(() -> historyCommit(root, "HEAD")).isInstanceOf(IOException.class);
        assertThat(historyGit(root, "for-each-ref", "--format=%(refname)")).isNotBlank();
        assertThat(historyCommit(root, "refs/remotes/origin/main")).isEqualTo(fixture.base());
        assertThat(migrationHistoryViolations(root, Map.of())).isNotEmpty();
        assertThat(migrationHistoryViolations(root, Map.of("GITHUB_ACTIONS", "true"))).isNotEmpty();
    }

    private static List<String> migrationHistoryViolations(Path root, Map<String, String> environment) {
        List<String> violations = new ArrayList<>();
        try {
            root = root.toAbsolutePath().normalize();
            // ADR-0018 projections replace the producer V2 history with a new V1 baseline.
            // Validate the existing manifest/lock/source contract before recognizing an initial projection.
            boolean projected = ReusableHarnessProfile.load(root).projected();
            if (!Files.exists(root.resolve(".git"), LinkOption.NOFOLLOW_LINKS)) {
                if (projected) {
                    log.info("Verified generated archive has no own Git history; producer history is not inherited. "
                            + "DDL, waiver and projection contracts remain active.");
                    return violations;
                }
                throw new IOException("검사 root 자체의 .git이 없습니다. 부모 저장소 또는 현재 HEAD로 기준을 대체하지 않습니다.");
            }
            // 두 질의를 rev-parse 한 번으로 묻는다. 출력은 인자 순서대로 한 줄씩이며 마지막 줄이 shallow 여부다.
            String repository = historyGit(root, "rev-parse", "--show-toplevel", "--is-shallow-repository").strip();
            int lastLine = repository.lastIndexOf('\n');
            if (lastLine < 0) throw new IOException("Git 저장소 top-level과 shallow 여부를 읽을 수 없습니다.");
            if (!Files.isSameFile(root, Path.of(repository.substring(0, lastLine).strip()))) {
                throw new IOException("Git top-level이 검사 root와 다릅니다.");
            }
            if (!"false".equals(repository.substring(lastLine + 1).strip())) {
                throw new IOException("얕은 Git 이력입니다. 전체 보호 이력을 fetch한 뒤 다시 검사하십시오.");
            }
            if (projected && historyGit(root, "for-each-ref", "--format=%(refname)").isBlank()) {
                Path ownGit = root.resolve(".git");
                if (!Files.isDirectory(ownGit, LinkOption.NOFOLLOW_LINKS)
                        || !Files.isSameFile(ownGit,
                                Path.of(historyGit(root, "rev-parse", "--absolute-git-dir").strip()))) {
                    throw new IOException("빈 projection 저장소의 자체 Git 디렉터리를 확인할 수 없습니다.");
                }
                // Empty refs plus a valid symbolic branch HEAD prove an unborn repository.
                // Every Git command must succeed; a detached/corrupt HEAD is not empty history.
                String unbornHead = historyGit(root, "symbolic-ref", "--quiet", "HEAD").strip();
                if (!unbornHead.startsWith("refs/heads/")) {
                    throw new IOException("빈 projection 저장소의 HEAD가 정상 branch를 가리키지 않습니다.");
                }
                historyGit(root, "check-ref-format", unbornHead);
                log.info("Verified generated projection has an unborn own Git repository; "
                        + "DDL, waiver and projection contracts remain active.");
                return violations;
            }
            String branch = JSON.readTree(root.resolve(".github/required-checks.json").toFile())
                    .path("branch").asString();
            if (branch.isBlank()) throw new IOException("required-checks의 보호 branch가 없습니다.");
            historyGit(root, "check-ref-format", "refs/heads/" + branch);
            String protectedRef = "refs/remotes/origin/" + branch;
            List<String> resolved = historyCommits(root, protectedRef, "HEAD");
            String protectedCommit = resolved.get(0);
            String testedCommit = resolved.get(1);
            Set<String> baselines = new LinkedHashSet<>();

            if (!"true".equals(environment.get("GITHUB_ACTIONS"))) {
                baselines.add(historyMergeBase(root, protectedCommit, testedCommit));
            } else {
                String eventName = environment.getOrDefault("GITHUB_EVENT_NAME", "");
                String ref = environment.getOrDefault("GITHUB_REF", "");
                String sha = requireHistorySha(environment.getOrDefault("GITHUB_SHA", ""));
                if (!testedCommit.equals(sha)) throw new IOException("tested HEAD와 GITHUB_SHA가 다릅니다.");
                String eventPath = environment.getOrDefault("GITHUB_EVENT_PATH", "");
                if (eventPath.isBlank()) throw new IOException("GitHub event payload가 없습니다.");
                JsonNode event = JSON.readTree(Path.of(eventPath).toFile());
                if ("pull_request".equals(eventName)) {
                    JsonNode pullRequest = event.path("pull_request");
                    String base = requireHistorySha(pullRequest.path("base").path("sha").asString());
                    String head = requireHistorySha(pullRequest.path("head").path("sha").asString());
                    String baseBranch = pullRequest.path("base").path("ref").asString();
                    if (!ref.matches("refs/pull/[0-9]+/merge") || baseBranch.isBlank()) {
                        throw new IOException("PR merge ref 또는 base branch가 유효하지 않습니다.");
                    }
                    historyCommits(root, base, head);
                    List<String> parents = List.of(historyGit(root, "rev-list", "--parents", "-n", "1", testedCommit)
                            .strip().split("\\s+"));
                    if (!parents.equals(List.of(testedCommit, base, head))) {
                        throw new IOException("tested PR merge의 실제 두 부모가 event base/head와 다릅니다.");
                    }
                    if (branch.equals(baseBranch)) requireHistoryAncestor(root, base, protectedCommit);
                    baselines.add(base);
                    // Stacked PRs must not inherit a protected migration edit from their parent branch.
                    baselines.add(historyMergeBase(root, protectedCommit, base));
                } else if ("push".equals(eventName) && ref.startsWith("refs/heads/")) {
                    if (!ref.equals("refs/heads/" + branch) && !ref.equals("refs/heads/master")) {
                        throw new IOException("지원하지 않는 branch push입니다: 보호 branch의 PR 검사를 사용하십시오.");
                    }
                    if (event.path("forced").asBoolean(false)) {
                        throw new IOException("강제 branch push는 보호 이력 기준으로 허용하지 않습니다.");
                    }
                    String before = requireHistorySha(event.path("before").asString());
                    historyCommit(root, before);
                    requireHistoryAncestor(root, before, testedCommit);
                    requireHistoryAncestor(root, testedCommit, historyCommit(root, ref));
                    baselines.add(before);
                    baselines.add(historyMergeBase(root, protectedCommit, before));
                } else if (("push".equals(eventName) && ref.startsWith("refs/tags/")) || "workflow_run".equals(eventName)) {
                    // A newly created tag legitimately has an all-zero 'before'. The tagged commit
                    // must already belong to the protected history; release CI evidence stays separate.
                    // 지속 배포(workflow_run)도 같다 — 그 커밋이 기존 마이그레이션을 바꿨다면 그것을 부른 main push CI 가 before 와 대조했다.
                    String target = "workflow_run".equals(eventName)
                            ? requireHistorySha(event.path("workflow_run").path("head_sha").asString())
                            : historyCommit(root, ref);
                    if (!testedCommit.equals(target)) {
                        throw new IOException("release tag 또는 지속 배포를 부른 커밋이 tested HEAD가 아닙니다.");
                    }
                    requireHistoryAncestor(root, testedCommit, protectedCommit);
                    baselines.add(testedCommit);
                } else if ("workflow_dispatch".equals(eventName)) {
                    if (!ref.startsWith("refs/heads/") && !ref.startsWith("refs/tags/")) {
                        throw new IOException("수동 실행 ref가 branch/tag가 아닙니다.");
                    }
                    if (!testedCommit.equals(historyCommit(root, ref))) {
                        throw new IOException("수동 실행 ref와 tested HEAD가 다릅니다.");
                    }
                    baselines.add(historyMergeBase(root, protectedCommit, testedCommit));
                } else {
                    throw new IOException("지원하지 않는 GitHub event입니다. pull_request, branch/tag push, workflow_run, workflow_dispatch만 지원합니다.");
                }
            }
            for (String baseline : baselines) {
                Set<String> committedChanges = new HashSet<>(List.of(historyGit(root, "diff", "--no-ext-diff",
                        "--no-textconv", "--no-renames", "--name-only", "-z", baseline, testedCommit,
                        "--", HISTORY_MIGRATION_DIR).split("\\x00")));
                Set<String> stagedChanges = new HashSet<>(List.of(historyGit(root, "diff", "--cached", "--no-ext-diff",
                        "--no-textconv", "--no-renames", "--name-only", "-z", baseline,
                        "--", HISTORY_MIGRATION_DIR).split("\\x00")));
                String paths = historyGit(root, "ls-tree", "-r", "--name-only", "-z", baseline,
                        "--", HISTORY_MIGRATION_DIR);
                List<String> protectedPaths = new ArrayList<>();
                Set<String> blobNames = new LinkedHashSet<>();
                for (String relative : paths.split("\\x00")) {
                    if (!Path.of(relative).getFileName().toString().matches("V[^/]+__[^/]+\\.sql")) continue;
                    protectedPaths.add(relative);
                    blobNames.add(baseline + ":" + relative);
                    for (String revision : List.of(testedCommit, "")) {
                        if ((revision.isEmpty() ? stagedChanges : committedChanges).contains(relative)) {
                            blobNames.add(revision + ":" + relative);
                        }
                    }
                }
                // 기준·커밋·index 블롭을 cat-file 프로세스 하나로 읽는다(파일마다 git show 를 띄우지 않는다).
                Map<String, byte[]> blobs = historyBlobs(root, blobNames);
                for (String relative : protectedPaths) {
                    byte[] baselineBlob = blobs.get(baseline + ":" + relative);
                    if (baselineBlob == null) throw new IOException(HISTORY_BLOB_FAILURE);
                    String original = normalizeNewlines(strictUtf8(baselineBlob));
                    // Local checks protect what will be committed/pushed as well as the visible worktree.
                    // Restoring only the worktree must not conceal a modified index or committed blob.
                    for (String revision : List.of(testedCommit, "")) {
                        if ((revision.isEmpty() ? stagedChanges : committedChanges).contains(relative)) {
                            try {
                                byte[] blob = blobs.get(revision + ":" + relative);
                                if (blob == null) throw new IOException(HISTORY_BLOB_FAILURE);
                                if (!original.equals(normalizeNewlines(strictUtf8(blob)))) {
                                    violations.add(relative + ": 커밋 또는 index에서 보호 versioned SQL을 변경했습니다.");
                                }
                            } catch (IOException missingBlob) {
                                violations.add(relative + ": 커밋 또는 index의 보호 versioned SQL을 읽을 수 없습니다.");
                            }
                        }
                    }
                    Path current = root.resolve(relative).normalize();
                    if (!current.startsWith(root) || !Files.isRegularFile(current, LinkOption.NOFOLLOW_LINKS)
                            || !current.toRealPath().startsWith(root.toRealPath())) {
                        violations.add(relative + ": 보호 기준에 있던 versioned SQL이 삭제·개명되었거나 일반 파일이 아닙니다.");
                    } else if (!original.equals(normalizeNewlines(HarnessSourceIndex.readFresh(current)))) {
                        violations.add(relative + ": 보호 기준에 있던 versioned SQL의 내용이 변경되었습니다. 새 버전으로 보정하십시오.");
                    }
                }
            }
        } catch (IOException | RuntimeException failure) {
            violations.add("Versioned migration Git history 검증 실패: " + failure.getMessage()
                    + " 보호 origin ref와 전체 이력을 준비하십시오; HEAD 재동결은 허용하지 않습니다.");
        }
        return violations;
    }

    private static String requireHistorySha(String sha) throws IOException {
        if (!sha.matches("[a-f0-9]{40}") || sha.equals("0".repeat(40))) {
            throw new IOException("event의 immutable commit SHA가 누락되었거나 유효하지 않습니다.");
        }
        return sha;
    }

    private static String historyCommit(Path root, String ref) throws IOException {
        return historyGit(root, "rev-parse", "--verify", ref + "^{commit}").strip();
    }

    private static String historyMergeBase(Path root, String protectedCommit, String candidate) throws IOException {
        return requireHistorySha(historyGit(root, "merge-base", protectedCommit, candidate).strip());
    }

    private static void requireHistoryAncestor(Path root, String ancestor, String descendant) throws IOException {
        historyGit(root, "merge-base", "--is-ancestor", ancestor, descendant);
    }

    /**
     * 여러 ref 를 {@code cat-file --batch-check} 한 번으로 commit 에 해석한다. {@link #historyCommit} 과 같은
     * {@code <ref>^{commit}} 이며, 하나라도 해석되지 않으면 그 단건 해석과 같은 문구로 실패한다.
     */
    private static List<String> historyCommits(Path root, String... refs) throws IOException {
        List<String> commits = new ArrayList<>();
        Map<String, String> headers = historyBatch(root, "--batch-check",
                List.of(refs).stream().map(ref -> ref + "^{commit}").toList(), null);
        for (String ref : refs) {
            Matcher header = BATCH_HEADER.matcher(headers.getOrDefault(ref + "^{commit}", ""));
            if (!header.matches() || !"commit".equals(header.group(2))) {
                throw new IOException("Git rev-parse 실패: 기준 object/ref와 조상 관계를 확인하십시오.");
            }
            commits.add(header.group(1));
        }
        return commits;
    }

    /**
     * {@code <rev>:<path>} 블롭들을 {@code cat-file --batch} 한 번으로 읽는다. {@code git show} 와 같은 원시
     * 바이트다(textconv·smudge 를 적용하지 않는다). 없거나 블롭이 아닌 object 는 결과에 넣지 않는다 —
     * 호출자가 기준 블롭이면 검사 전체를, 커밋·index 블롭이면 그 파일을 실패로 낸다.
     *
     * <p>이름은 인자가 아니라 입력 파일로 넘긴다. 인자로 넘기던 {@code git show <rev>:<path>} 는 그 인자가
     * 파일인지 보려고 작업 디렉터리 기준 경로를 lstat 해서, 경로가 긴 worktree 에서 Windows 260자 한계에 걸렸다.
     */
    private static Map<String, byte[]> historyBlobs(Path root, Set<String> names) throws IOException {
        Map<String, byte[]> blobs = new LinkedHashMap<>();
        if (names.isEmpty()) return blobs;
        historyBatch(root, "--batch", List.copyOf(names), blobs);
        return blobs;
    }

    /**
     * cat-file 일괄 모드를 실행하고 요청 순서대로 응답을 나눈다. 요청 이름별 머리 줄을 돌려주며,
     * {@code blobs} 가 있으면({@code --batch}) 블롭 본문을 거기에 담는다. 형식이 어긋난 출력은 검증 실패다.
     */
    private static Map<String, String> historyBatch(Path root, String mode, List<String> names,
            Map<String, byte[]> blobs) throws IOException {
        StringBuilder request = new StringBuilder();
        for (String name : names) {
            if (name.indexOf('\n') >= 0 || name.indexOf('\r') >= 0) {
                throw new IOException("Git object 이름에 줄바꿈이 있어 일괄 조회할 수 없습니다.");
            }
            request.append(name).append('\n');
        }
        Path input = Files.createTempFile("zdm-history-git-", ".in");
        try {
            Files.writeString(input, request, StandardCharsets.UTF_8);
            byte[] output = runHistoryGit(root, input, HarnessSourceIndex::readFreshBytes, "cat-file", mode);
            Map<String, String> headers = new LinkedHashMap<>();
            int cursor = 0;
            for (String name : names) {
                int newline = cursor;
                while (newline < output.length && output[newline] != '\n') newline++;
                if (newline >= output.length) throw new IOException("Git cat-file 출력이 요청보다 짧습니다.");
                String header = new String(output, cursor, newline - cursor, StandardCharsets.UTF_8);
                cursor = newline + 1;
                headers.put(name, header);
                if (header.equals(name + " missing")) continue;
                Matcher matcher = BATCH_HEADER.matcher(header);
                if (!matcher.matches()) throw new IOException("Git cat-file 출력 형식이 예상과 다릅니다.");
                if (blobs == null) continue;
                long size = Long.parseLong(matcher.group(3));
                if (size > output.length - cursor - 1L || output[cursor + (int) size] != '\n') {
                    throw new IOException("Git cat-file 출력이 object 크기와 맞지 않습니다.");
                }
                if ("blob".equals(matcher.group(2))) {
                    blobs.put(name, java.util.Arrays.copyOfRange(output, cursor, cursor + (int) size));
                }
                cursor += (int) size + 1;
            }
            if (cursor != output.length) throw new IOException("Git cat-file 출력에 요청하지 않은 응답이 있습니다.");
            return headers;
        } finally {
            Files.deleteIfExists(input);
        }
    }

    /** {@link HarnessSourceIndex#readFresh} 와 같은 엄격한 UTF-8 해석 — 잘못된 바이트는 예외다. */
    private static String strictUtf8(byte[] bytes) throws IOException {
        return StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes))
                .toString();
    }

    private static String historyGit(Path root, String... arguments) throws IOException {
        return runHistoryGit(root, null, HarnessSourceIndex::readFresh, arguments);
    }

    @FunctionalInterface
    private interface HistoryOutput<T> {
        T read(Path output) throws IOException;
    }

    /**
     * 격리 환경에서 git 을 한 번 실행한다. {@code input} 이 있으면 그 파일을 표준 입력으로 주고 오류 출력은
     * 버린다(표준 출력에 섞이면 일괄 응답을 나눌 수 없다). 없으면 종전대로 오류 출력을 표준 출력에 합친다.
     */
    private static <T> T runHistoryGit(Path root, Path input, HistoryOutput<T> reader, String... arguments)
            throws IOException {
        List<String> command = new ArrayList<>(List.of("git", "--no-optional-locks", "-c", "core.pager=cat"));
        command.addAll(List.of(arguments));
        // SQL blobs can exceed a pipe buffer. A bounded process writing to a temporary file cannot
        // deadlock while the caller waits; output is never printed and the file is always removed.
        Path output = Files.createTempFile("zdm-history-git-", ".tmp");
        Process process = null;
        try {
            ProcessBuilder builder = new ProcessBuilder(command).directory(root.toFile())
                    .redirectOutput(output.toFile());
            if (input == null) {
                builder.redirectErrorStream(true);
            } else {
                builder.redirectInput(input.toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
            }
            for (String variable : List.of("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
                    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES")) builder.environment().remove(variable);
            builder.environment().put("GIT_TERMINAL_PROMPT", "0");
            process = builder.start();
            if (!process.waitFor(10, TimeUnit.SECONDS)) throw new IOException("Git history 명령 시간이 초과됐습니다.");
            if (process.exitValue() != 0) {
                throw new IOException("Git " + arguments[0] + " 실패: 기준 object/ref와 조상 관계를 확인하십시오.");
            }
            return reader.read(output);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IOException("Git history 검사가 중단됐습니다.", interrupted);
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
            Files.deleteIfExists(output);
        }
    }

    /**
     * 보호 기준 저장소의 원본. 시험마다 git 프로세스 9개로 같은 저장소를 다시 만들지 않고, 클래스에서 한 번
     * 만든 것을 복사한다 — 각 시험이 시작하는 커밋 트리·ref·설정은 같다. 달라지는 것은 시험마다 다르던 commit
     * SHA 가 이제 시험끼리 같다는 점과 훅 견본 같은 template 파일이 없다는 점뿐이며, 둘에 기대는 시험은 없다.
     * index 의 stat 정보가 복사로 달라져도 git 은 내용을 다시 해시해 판정한다.
     */
    @TempDir
    static Path historyTemplateDirectory;
    private static HistoryFixture historyTemplate;

    private static HistoryFixture historyFixture(Path root) throws Exception {
        HistoryFixture template = historyTemplate();
        copyHistoryTemplate(template.root(), root);
        return new HistoryFixture(root, template.base());
    }

    private static synchronized HistoryFixture historyTemplate() throws Exception {
        if (historyTemplate != null && historyTemplate.root().equals(historyTemplateDirectory)) return historyTemplate;
        Path root = historyTemplateDirectory;
        writeUnmarkedPresets(root);
        Files.createDirectories(root.resolve(".github"));
        Files.writeString(root.resolve(".github/required-checks.json"), "{\"branch\":\"main\"}");
        writeHistorySql(root, "V1__original.sql", "SELECT 1;\n");
        writeHistorySql(root, "R__refresh.sql", "SELECT 1;\n");
        HistoryFixture fixture = new HistoryFixture(root, "");
        // 빈 template: 기계마다 다른 init.templateDir(훅 등)이 섞이지 않고 복사할 파일도 준다.
        fixture.git("init", "-q", "--template=", "-b", "main");
        // git config 4회 대신 저장소 설정 파일에 한 번 쓴다 — 저장소에 남는 설정 상태는 같다.
        Files.writeString(root.resolve(".git/config"), "[user]\n\tname = Migration fixture\n"
                + "\temail = migration-fixture@example.invalid\n[commit]\n\tgpgsign = false\n"
                + "[core]\n\tautocrlf = false\n", StandardCharsets.UTF_8, StandardOpenOption.APPEND);
        fixture.git("add", ".");
        fixture.git("commit", "-qm", "protected baseline");
        String base = fixture.git("rev-parse", "HEAD");
        fixture.git("update-ref", "refs/remotes/origin/main", base);
        historyTemplate = new HistoryFixture(root, base);
        return historyTemplate;
    }

    /** 원본 저장소를 빈 시험 디렉터리에 그대로(빈 디렉터리·속성 포함) 복사한다. 저장소 소스가 아닌 임시 fixture 다. */
    private static void copyHistoryTemplate(Path template, Path target) throws IOException {
        Files.walkFileTree(template, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult preVisitDirectory(Path directory, BasicFileAttributes attributes) throws IOException {
                Files.createDirectories(target.resolve(template.relativize(directory).toString()));
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes attributes) throws IOException {
                Files.copy(file, target.resolve(template.relativize(file).toString()), StandardCopyOption.COPY_ATTRIBUTES);
                return FileVisitResult.CONTINUE;
            }
        });
    }

    private static void writeHistorySql(Path root, String name, String sql) throws IOException {
        Path path = root.resolve(HISTORY_MIGRATION_DIR + name);
        Files.createDirectories(path.getParent());
        Files.writeString(path, sql);
    }

    private static Map<String, String> historyEvent(
            Path root, String event, String ref, String sha, Map<String, ?> payload) throws IOException {
        Path path = root.resolve("history-event.json");
        Files.writeString(path, JSON.writeValueAsString(payload));
        return Map.of("GITHUB_ACTIONS", "true", "GITHUB_EVENT_NAME", event, "GITHUB_REF", ref,
                "GITHUB_SHA", sha, "GITHUB_EVENT_PATH", path.toString());
    }

    /** 원본 저장소 모양 — 시작 구성 선언은 있지만 생성물 표지(active)가 없다(11단계 C5). */
    private static void writeUnmarkedPresets(Path root) throws IOException {
        Files.createDirectories(root.resolve("config/modules"));
        Files.writeString(root.resolve("config/modules/presets.json"), "{\"presets\":[]}");
    }

    private static void writeProjectedHistoryProfile(Path root) throws IOException {
        Files.createDirectories(root.resolve("config/governance"));
        Files.createDirectories(root.resolve("config/modules"));
        String presets = "{\"active\":\"fixture\",\"presets\":[{\"id\":\"fixture\",\"domains\":[]}]}";
        Files.writeString(root.resolve("config/modules/presets.json"), presets);
        Files.writeString(root.resolve("reusable-base-lock.json"), JSON.writeValueAsString(Map.of(
                "profile", "fixture", "composition", Map.of("resolvedDomains", List.of()), "sourceCommit", "a".repeat(40),
                "java", Map.of("excludedDomains", List.of()))));
        String source = "foundation/src/main/java/Fixture.java";
        for (String module : List.of("foundation", "business-core", "business-app", "api-server")) {
            Files.createDirectories(root.resolve(module + "/src/main/java"));
        }
        Files.writeString(root.resolve(source), "class Fixture {}\n");
        Files.writeString(root.resolve("config/governance/reusable-harness-profile.json"),
                JSON.writeValueAsString(Map.of("schemaVersion", 2, "profile", "fixture", "domains", List.of(),
                        "sourceCommit", "a".repeat(40), "excludedDomains", List.of(),
                        "presetsSha256", sha256(presets), "retained", List.of(Map.of("path", source)))));
    }

    private record HistoryFixture(Path root, String base) {
        private String git(String... arguments) throws Exception {
            List<String> command = new ArrayList<>(List.of("git", "-c", "core.hooksPath="));
            command.addAll(List.of(arguments));
            Process process = new ProcessBuilder(command).directory(root.toFile()).redirectErrorStream(true).start();
            if (!process.waitFor(10, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                throw new IOException("Isolated migration Git fixture command timed out");
            }
            String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
            if (process.exitValue() != 0) throw new IOException("Isolated migration Git fixture failed: " + output);
            return output;
        }
    }

    @Test
    @DisplayName("Flyway 무중단 DDL과 waiver registry를 fail-closed로 감사")
    void auditZeroDowntimeMigrationScripts() throws IOException {
        Path repoRoot = HarnessSourceIndex.repoRoot();
        Path migrationDir = SchemaNamingLinterTest.resolveMigrationDir().toAbsolutePath().normalize();
        List<Path> migrationFiles = HarnessSourceIndex.filesUnder(
                        migrationDir, path -> path.getFileName().toString().endsWith(".sql"))
                .stream()
                .sorted()
                .toList();

        Map<String, String> migrationContents = new LinkedHashMap<>();
        for (Path path : migrationFiles) {
            migrationContents.put(relativePath(repoRoot, path), HarnessSourceIndex.read(path));
        }

        List<String> violations = new ArrayList<>();
        violations.addAll(migrationHistoryViolations(repoRoot, System.getenv()));
        validateWaiverRegistry(repoRoot, migrationDir, migrationContents, violations);
        for (Map.Entry<String, String> entry : migrationContents.entrySet()) {
            auditDdl(entry.getKey(), entry.getValue(), violations);
        }

        if (!violations.isEmpty()) {
            StringBuilder sb = new StringBuilder();
            sb.append("\n========================================================================\n");
            sb.append("[ZERO-DOWNTIME LINTER] 파괴적 DDL 또는 waiver registry 위반을 차단했습니다.\n");
            sb.append("========================================================================\n");
            for (String violation : violations) {
                sb.append("- ").append(violation).append("\n");
            }
            sb.append("\n조치: docs/02-architecture/zero-downtime-migration.md를 확인하십시오.\n");
            sb.append("신규 예외: SQL에 '-- linter:ignore ZDM-YYYY-NNNN <reason>'을 쓰고 ")
                    .append(WAIVER_REGISTRY_PATH)
                    .append("에 reason/owner/approvedAt/expiresAt/evidence를 등록해야 합니다.\n");
            fail(sb.toString());
        }

        log.info("모든 Flyway SQL과 ZDM waiver registry가 fail-closed 계약을 준수합니다.");
    }

    /**
     * Contract 단계 waiver 가 <b>선행 Expand 를 지목했는가</b>를 합성 입력으로 검증한다.
     *
     * <p>[왜 합성 입력인가] 실제 레지스트리의 {@code waivers} 는 현재 0건이다. 이 규칙을 실물로
     * 증명하려면 가짜 waiver 와 그것을 가리키는 SQL marker 를 저장소에 넣어야 하는데, 그러면
     * 증명하려고 만든 예외가 영구히 남는다. 검증 로직이 순수 함수라 JSON 만으로 green 과 red 를
     * 모두 보일 수 있다.
     *
     * <p><b>[2026-09-12] 픽스처를 저장소의 실제 migration 에서 격리 sandbox 로 옮겼다.</b> 종전에는
     * {@code V2_16}·{@code V2_13}·{@code V2_18}·{@code V2_10} 을 <b>이름으로</b> 지목했는데, 재사용 base
     * 투영본은 원본 V2 체인을 검증된 V1 baseline 으로 통째로 교체하므로 그 파일들이 없어 네 판정이
     * 모두 vacuous 해지고 이 테스트가 red 였다(demo 투영본 실측). 규칙은 저장소 내용과 무관하므로
     * 임시 디렉터리에 픽스처를 만들어 증명한다 — 본체에서도 투영본에서도 <b>같은 네 판정이 실제로</b>
     * 실행되며, 역사적 migration 의 개명·삭제에 더 이상 끌려다니지 않는다.
     *
     * <p>[무엇이 red 여야 하는가] ① Contract DDL 인데 expandMigration 이 없다 ② 자기 자신을
     * 지목한다(같은 마이그레이션에서 Expand 와 Contract 를 함께 하는 것) ③ 지목한 Expand 가
     * 오히려 뒤 버전이다. 셋 다 무중단을 깨는 형태다.
     */
    @Test
    @DisplayName("Contract waiver는 선행 Expand 마이그레이션을 지목해야 한다")
    void contractWaiverRequiresPrecedingExpand(@TempDir Path root) throws IOException {
        Path sandbox = root.toAbsolutePath().normalize();
        Path migrationDir = sandbox.resolve("db").resolve("migration");
        Files.createDirectories(migrationDir);
        Files.createDirectories(sandbox.resolve("docs"));
        // 선행 Expand 규칙을 통과하려면 배포·관측 기록도 있어야 한다 — 그 축은 아래 테스트가 따로 본다.
        writeReleaseLog(sandbox, "docs/release-log.md", "v0.2.0", LocalDate.now().minusDays(30),
                "V2_13__expand_add_column.sql");
        String contractSql = "db/migration/V2_16__contract_drop_column.sql";
        String earlier = "db/migration/V2_13__expand_add_column.sql";
        String later = "db/migration/V2_18__expand_after_contract.sql";
        String additive = "db/migration/V2_10__add_foreign_key_only.sql";
        // Contract 성격(열 제거)과 비-Contract 성격(추가만)을 isContractPhaseDdl 이 실제로 가르는지까지 본다.
        writeFixture(sandbox, contractSql, "ALTER TABLE tb_zdm_fixture DROP COLUMN legacy_col;");
        writeFixture(sandbox, earlier, "ALTER TABLE tb_zdm_fixture ADD COLUMN new_col varchar(30);");
        writeFixture(sandbox, later, "ALTER TABLE tb_zdm_fixture ADD COLUMN later_col varchar(30);");
        writeFixture(sandbox, additive,
                "ALTER TABLE tb_zdm_fixture ADD CONSTRAINT fk_zdm_fixture FOREIGN KEY (new_col)"
                        + " REFERENCES tb_zdm_parent(id);");

        // 앞선 Expand 를 지목하면 이 규칙에서 걸리지 않는다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, earlier)).isEmpty();

        // ① 지목이 없다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, null))
                .anySatisfy(message -> assertThat(message).contains("expandMigration"));

        // ② 자기 자신을 지목한다 — 같은 마이그레이션에서 Expand 와 Contract 를 함께 한 것이다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, contractSql))
                .anySatisfy(message -> assertThat(message).contains("같습니다"));

        // ③ 지목한 Expand 가 오히려 뒤 버전이다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, later))
                .anySatisfy(message -> assertThat(message).contains("앞선 버전"));

        // Contract 성격이 아닌 파일에는 이 규칙을 적용하지 않는다 — 과잉 요구를 막는다.
        assertThat(expandViolations(sandbox, migrationDir, additive, null)).isEmpty();
    }

    /**
     * 격리 sandbox 픽스처 기록 — 저장소를 건드리지 않는다. sandbox 는 {@code @TempDir} 라 시험이 끝나면 폴더째 지워진다
     * (예전 {@code deleteOnExit} 는 파일만 지워 실행마다 빈 폴더 트리가 임시 폴더에 쌓였다).
     */
    private static void writeFixture(Path sandbox, String relativePath, String sql) throws IOException {
        Path target = sandbox.resolve(relativePath);
        Files.writeString(target, sql + System.lineSeparator(), StandardCharsets.UTF_8);
    }

    /** 버전 비교가 자릿수에 속지 않는지 — 문자열 비교면 V2_9 가 V2_72 보다 뒤로 판정된다. */
    @Test
    @DisplayName("Flyway 버전은 문자열이 아니라 세그먼트로 비교한다")
    void migrationVersionsCompareBySegment() {
        assertThat(compareMigrationVersions("V2_9__a.sql", "V2_72__b.sql")).isNegative();
        assertThat(compareMigrationVersions("V2_72__b.sql", "V2_9__a.sql")).isPositive();
        assertThat(compareMigrationVersions("V2_13__a.sql", "V2_13__b.sql")).isZero();
        // 버전을 읽지 못하면 통과가 아니라 위반으로 다뤄야 한다(fail-closed).
        assertThat(compareMigrationVersions("R__repeatable.sql", "V2_1__a.sql"))
                .isEqualTo(Integer.MIN_VALUE);
    }

    /**
     * 관측 기간 규칙의 red 증명 — 합성 입력이라 저장소 SQL·registry 를 건드리지 않는다.
     *
     * <p>[무엇이 red 여야 하는가] ① 배포 기록 없음 ② 태그 형식 ③ 미래 배포일 ④ 관측 기간 미달
     * ⑤ 근거 파일 없음 ⑥ 기록에 그 태그 행 없음 ⑦ 행의 배포일 불일치 ⑧ 행이 선행 Expand 를
     * 싣지 않음 ⑨ 같은 릴리스에 Contract 가 함께 실림.
     */
    @Test
    @DisplayName("Contract waiver는 선행 Expand의 배포와 7일 관측을 기록으로 증명해야 한다")
    void contractWaiverRequiresObservedExpandRelease(@TempDir Path root) throws IOException {
        Path sandbox = root.toAbsolutePath().normalize();
        Path migrationDir = sandbox.resolve("db").resolve("migration");
        Files.createDirectories(migrationDir);
        Files.createDirectories(sandbox.resolve("docs"));
        String contractSql = "db/migration/V2_16__contract_drop_column.sql";
        String expandSql = "db/migration/V2_13__expand_add_column.sql";
        writeFixture(sandbox, contractSql, "ALTER TABLE tb_zdm_fixture DROP COLUMN legacy_col;");
        writeFixture(sandbox, expandSql, "ALTER TABLE tb_zdm_fixture ADD COLUMN new_col varchar(30);");
        LocalDate today = LocalDate.parse("2026-10-01");
        LocalDate deployedAt = today.minusDays(8);
        writeReleaseLog(sandbox, "docs/release-log.md", "v0.2.0", deployedAt,
                "V2_13__expand_add_column.sql");

        // 관측 기간을 지난 배포 기록이 있으면 통과한다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.2.0", deployedAt, "docs/release-log.md"), today)).isEmpty();

        // ① 배포 기록이 없다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql, null, today))
                .anySatisfy(message -> assertThat(message).contains("expandRelease"));

        // ② 태그가 릴리스 형식이 아니다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("0.2.0", deployedAt, "docs/release-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("vX.Y.Z"));

        // ③ 배포일이 미래다 — 아직 일어나지 않은 일을 근거로 쓸 수 없다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.2.0", today.plusDays(1), "docs/release-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("미래"));

        // ④ 관측 기간이 지나지 않았다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.2.0", today.minusDays(6), "docs/release-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("관측 기간"));

        // ⑤ 근거 파일이 없다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.2.0", deployedAt, "docs/missing-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("evidence"));

        // ⑥ 기록에 그 태그 행이 없다.
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.9.0", deployedAt, "docs/release-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("행이 없습니다"));

        // ⑦ 기록의 배포일이 원장과 다르다.
        writeReleaseLog(sandbox, "docs/other-date-log.md", "v0.2.0", today.minusDays(20),
                "V2_13__expand_add_column.sql");
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.2.0", deployedAt, "docs/other-date-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("배포일이 deployedAt"));

        // ⑧ 태그 행이 선행 Expand 를 싣지 않았다.
        writeReleaseLog(sandbox, "docs/other-log.md", "v0.2.0", deployedAt, "V2_11__unrelated_change.sql");
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.2.0", deployedAt, "docs/other-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("싣지 않았습니다"));

        // ⑨ 선행 Expand 와 Contract 가 같은 릴리스에 함께 실렸다 — 순서 검사만으로는 잡히지 않는다.
        writeReleaseLog(sandbox, "docs/same-release-log.md", "v0.2.0", deployedAt,
                "V2_13__expand_add_column.sql · V2_16__contract_drop_column.sql");
        assertThat(expandViolations(sandbox, migrationDir, contractSql, expandSql,
                release("v0.2.0", deployedAt, "docs/same-release-log.md"), today))
                .anySatisfy(message -> assertThat(message).contains("같은 릴리스"));
    }

    /** 합성 릴리스 기록 — 린터가 읽는 마크다운 표와 같은 모양이다. */
    private static void writeReleaseLog(
            Path sandbox, String relativePath, String tag, LocalDate deployedAt, String migrations)
            throws IOException {
        writeFixture(sandbox, relativePath, String.join(System.lineSeparator(),
                "| 릴리스 태그 | 배포일(UTC) | 환경 | 포함 마이그레이션 | 근거 |",
                "|---|---|---|---|---|",
                "| " + tag + " | " + deployedAt + " | institution-production | " + migrations
                        + " | 합성 픽스처 |"));
    }

    private static tools.jackson.databind.node.ObjectNode release(
            String tag, LocalDate deployedAt, String evidence) {
        tools.jackson.databind.node.ObjectNode node = JSON.createObjectNode();
        node.put("tag", tag);
        node.put("deployedAt", deployedAt.toString());
        node.put("environment", "institution-production");
        node.put("evidence", evidence);
        return node;
    }

    private static List<String> expandViolations(
            Path repoRoot, Path migrationDir, String waivedPath, String expandPath) {
        return expandViolations(repoRoot, migrationDir, waivedPath, expandPath,
                validRelease(LocalDate.now().minusDays(30)), LocalDate.now());
    }

    private static List<String> expandViolations(
            Path repoRoot, Path migrationDir, String waivedPath, String expandPath,
            tools.jackson.databind.node.ObjectNode release, LocalDate today) {
        tools.jackson.databind.node.ObjectNode entry = JSON.createObjectNode();
        entry.put("id", "ZDM-2099-0001");
        if (expandPath != null) {
            entry.put("expandMigration", expandPath);
        }
        if (release != null) {
            entry.set("expandRelease", release);
        }
        List<String> violations = new ArrayList<>();
        validateExpandPrecedesContract(
                repoRoot, migrationDir, entry, waivedPath, "waivers[0]", today, violations);
        return violations;
    }

    /** 기본 합성 릴리스 — 관측 기간을 지난 유효한 배포다. */
    private static tools.jackson.databind.node.ObjectNode validRelease(LocalDate deployedAt) {
        return release("v0.2.0", deployedAt, "docs/release-log.md");
    }
    private static void validateWaiverRegistry(
            Path repoRoot,
            Path migrationDir,
            Map<String, String> migrationContents,
            List<String> violations) throws IOException {
        Path registryPath = repoRoot.resolve(WAIVER_REGISTRY_PATH).normalize();
        if (!Files.isRegularFile(registryPath)) {
            violations.add("waiver registry가 없습니다: " + WAIVER_REGISTRY_PATH);
            return;
        }

        JsonNode root;
        try {
            root = JSON.readTree(HarnessSourceIndex.read(registryPath));
        } catch (RuntimeException exception) {
            violations.add("waiver registry JSON을 해석할 수 없습니다: " + exception.getMessage());
            return;
        }
        if (!root.isObject()) {
            violations.add("waiver registry 루트는 JSON object여야 합니다.");
            return;
        }
        if (root.path("schemaVersion").asInt(-1) != 1) {
            violations.add("waiver registry schemaVersion은 1이어야 합니다.");
        }
        if (!"zero-downtime-migration-waiver-registry".equals(root.path("authority").asString())) {
            violations.add("waiver registry authority가 올바르지 않습니다.");
        }
        if (!"-- linter:ignore ZDM-YYYY-NNNN <reason>".equals(root.path("markerFormat").asString())) {
            violations.add("waiver registry markerFormat이 구현 계약과 다릅니다.");
        }
        if (!root.path("legacyDebtPolicy").asString().toLowerCase()
                .contains("not retroactive approval")) {
            violations.add("legacyDebtPolicy에 기존 marker가 소급 승인이 아님을 명시해야 합니다.");
        }
        String contractReleasePolicy = root.path("contractReleasePolicy").asString().toLowerCase();
        if (!contractReleasePolicy.contains("observation window")
                || !contractReleasePolicy.contains("not retroactive approval")) {
            violations.add("contractReleasePolicy에 관측 기간 규칙과 기존 waiver가 소급 승인이"
                    + " 아님을 명시해야 합니다.");
        }

        LocalDate today = LocalDate.now();
        Set<String> legacyPaths = validateLegacyDebt(
                root.path("legacyDebt"), repoRoot, migrationDir, migrationContents, today, violations);
        Map<String, List<DirectiveUse>> usesById = collectDirectiveUses(
                migrationContents, legacyPaths, violations);
        validateStructuredWaivers(
                root.path("waivers"), repoRoot, migrationDir, usesById, today, violations);
    }

    private static Set<String> validateLegacyDebt(
            JsonNode entries,
            Path repoRoot,
            Path migrationDir,
            Map<String, String> migrationContents,
            LocalDate today,
            List<String> violations) {
        Set<String> legacyPaths = new HashSet<>();
        List<String> censusRows = new ArrayList<>();
        int totalIgnoreCount = 0;
        if (!entries.isArray()) {
            violations.add("legacyDebt는 JSON array여야 합니다.");
            return legacyPaths;
        }

        for (int index = 0; index < entries.size(); index++) {
            JsonNode entry = entries.get(index);
            String label = "legacyDebt[" + index + "]";
            String path = requiredText(entry, "path", label, violations);
            int expectedCount = entry.path("ignoreCount").asInt(-1);
            String expectedHash = requiredText(entry, "contentSha256", label, violations);
            String owner = requiredText(entry, "owner", label, violations);
            String reviewByText = requiredText(entry, "reviewBy", label, violations);
            String status = requiredText(entry, "status", label, violations);
            String reason = requiredText(entry, "reason", label, violations);
            censusRows.add(path + "|" + expectedCount + "|" + expectedHash);
            totalIgnoreCount += Math.max(expectedCount, 0);

            if (!legacyPaths.add(path)) {
                violations.add(label + ": 중복 legacy path — " + path);
            }
            if (expectedCount < 1) {
                violations.add(label + ": ignoreCount는 1 이상이어야 합니다.");
            }
            if (!SHA256.matcher(expectedHash).matches()) {
                violations.add(label + ": contentSha256는 소문자 SHA-256이어야 합니다.");
            }
            if (!LEGACY_STATUS.equals(status)) {
                violations.add(label + ": 기존 자유형 marker는 승인으로 소급할 수 없으며 status="
                        + LEGACY_STATUS + "여야 합니다.");
            }
            if (entry.has("approvedAt") || entry.has("approvedBy")
                    || entry.path("approved").asBoolean(false)) {
                violations.add(label + ": legacy debt에 승인 메타데이터를 소급 기록할 수 없습니다.");
            }
            if (!reason.toLowerCase().contains("legacy-debt")
                    || !reason.toLowerCase().contains("not retroactive approval")) {
                violations.add(label + ": legacy debt이며 소급 승인이 아님을 reason에 명시해야 합니다.");
            }
            if (owner.isBlank()) {
                violations.add(label + ": owner가 비어 있습니다.");
            }

            LocalDate reviewBy = parseDate(reviewByText, label + ".reviewBy", violations);
            if (reviewBy != null && !reviewBy.isAfter(today)) {
                violations.add(label + ": reviewBy가 도래/만료했습니다 — " + reviewBy);
            }

            Path migrationPath = resolveRegisteredMigrationPath(
                    repoRoot, migrationDir, path, label, violations);
            String content = migrationContents.get(path);
            if (migrationPath == null || content == null) {
                violations.add(label + ": 등록된 migration 파일이 없습니다 — " + path);
                continue;
            }

            int actualCount = countOccurrences(content, "linter:ignore");
            if (actualCount != expectedCount) {
                violations.add(label + ": 자유형 marker 수 drift — expected="
                        + expectedCount + ", actual=" + actualCount);
            }
            String actualHash = sha256(normalizeNewlines(content));
            if (!actualHash.equals(expectedHash)) {
                violations.add(label + ": 적용 migration 내용 fingerprint drift — expected="
                        + expectedHash + ", actual=" + actualHash);
            }
        }

        censusRows.sort(String::compareTo);
        String actualCensusHash = sha256(String.join("\n", censusRows));
        if (entries.size() != LEGACY_DEBT_FILE_COUNT
                || totalIgnoreCount != LEGACY_DEBT_IGNORE_COUNT
                || !LEGACY_DEBT_CENSUS_SHA256.equals(actualCensusHash)) {
            violations.add("legacy debt census drift — 기존 43파일/188건 인벤토리에 새 자유형 예외를 "
                    + "추가하거나 교체할 수 없습니다. files=" + entries.size()
                    + ", ignores=" + totalIgnoreCount + ", censusSha256=" + actualCensusHash);
        }
        return legacyPaths;
    }

    private static Map<String, List<DirectiveUse>> collectDirectiveUses(
            Map<String, String> migrationContents,
            Set<String> legacyPaths,
            List<String> violations) {
        Map<String, List<DirectiveUse>> usesById = new LinkedHashMap<>();
        for (Map.Entry<String, String> migration : migrationContents.entrySet()) {
            String path = migration.getKey();
            String[] lines = normalizeNewlines(migration.getValue()).split("\n", -1);
            for (int lineIndex = 0; lineIndex < lines.length; lineIndex++) {
                Matcher matcher = WAIVER_DIRECTIVE.matcher(lines[lineIndex]);
                while (matcher.find()) {
                    if (legacyPaths.contains(path)) {
                        // 전체 파일 fingerprint와 marker count가 별도 검증되므로 기존 SQL은 수정하지 않는다.
                        continue;
                    }
                    String directive = matcher.group(1);
                    String id = matcher.group(2);
                    if (id == null) {
                        violations.add(path + ":" + (lineIndex + 1)
                                + " 신규/미등록 자유형 linter:" + directive
                                + " — 안정 ID와 registry 승인이 필요합니다.");
                        continue;
                    }
                    String inlineReason = matcher.group(3) == null ? "" : matcher.group(3).trim();
                    if (inlineReason.length() < 10) {
                        violations.add(path + ":" + (lineIndex + 1)
                                + " structured waiver marker에 10자 이상의 인라인 사유가 필요합니다 — " + id);
                    }
                    usesById.computeIfAbsent(id, ignored -> new ArrayList<>())
                            .add(new DirectiveUse(path, directive, lineIndex + 1));
                }
            }
        }
        return usesById;
    }

    private static void validateStructuredWaivers(
            JsonNode entries,
            Path repoRoot,
            Path migrationDir,
            Map<String, List<DirectiveUse>> usesById,
            LocalDate today,
            List<String> violations) {
        if (!entries.isArray()) {
            violations.add("waivers는 JSON array여야 합니다.");
            return;
        }

        Set<String> registeredIds = new HashSet<>();
        for (int index = 0; index < entries.size(); index++) {
            JsonNode entry = entries.get(index);
            String label = "waivers[" + index + "]";
            String id = requiredText(entry, "id", label, violations);
            String path = requiredText(entry, "path", label, violations);
            String directive = requiredText(entry, "directive", label, violations);
            String reason = requiredText(entry, "reason", label, violations);
            String owner = requiredText(entry, "owner", label, violations);
            String approvedAtText = requiredText(entry, "approvedAt", label, violations);
            String expiresAtText = requiredText(entry, "expiresAt", label, violations);
            String evidence = requiredText(entry, "evidence", label, violations);

            if (!registeredIds.add(id)) {
                violations.add(label + ": 중복 waiver ID — " + id);
            }
            if (!STRUCTURED_WAIVER_ID.matcher(id).matches()) {
                violations.add(label + ": ID는 ZDM-YYYY-NNNN 형식이어야 합니다 — " + id);
            }
            if (!"ignore".equals(directive) && !"disable-file".equals(directive)) {
                violations.add(label + ": directive는 ignore 또는 disable-file이어야 합니다.");
            }
            if (reason.length() < 20) {
                violations.add(label + ": reason은 구체적인 안전성 사유를 20자 이상 기록해야 합니다.");
            }
            if (owner.isBlank()) {
                violations.add(label + ": owner가 비어 있습니다.");
            }
            resolveRegisteredMigrationPath(repoRoot, migrationDir, path, label, violations);
            validateEvidence(repoRoot, evidence, label, violations);
            validateExpandPrecedesContract(repoRoot, migrationDir, entry, path, label, today, violations);

            LocalDate approvedAt = parseDate(approvedAtText, label + ".approvedAt", violations);
            LocalDate expiresAt = parseDate(expiresAtText, label + ".expiresAt", violations);
            if (approvedAt != null && approvedAt.isAfter(today)) {
                violations.add(label + ": approvedAt이 미래입니다 — " + approvedAt);
            }
            if (expiresAt != null && !expiresAt.isAfter(today)) {
                violations.add(label + ": expiresAt이 도래/만료했습니다 — " + expiresAt);
            }
            if (approvedAt != null && expiresAt != null && !expiresAt.isAfter(approvedAt)) {
                violations.add(label + ": expiresAt은 approvedAt보다 뒤여야 합니다.");
            }

            List<DirectiveUse> uses = usesById.getOrDefault(id, List.of());
            if (uses.size() != 1) {
                violations.add(label + ": waiver ID는 SQL marker 한 곳과 1:1이어야 합니다 — actual=" + uses.size());
            } else {
                DirectiveUse use = uses.get(0);
                if (!path.equals(use.path())) {
                    violations.add(label + ": registry path와 SQL marker path가 다릅니다 — actual=" + use.path());
                }
                if (!directive.equals(use.directive())) {
                    violations.add(label + ": registry directive와 SQL marker가 다릅니다 — actual="
                            + use.directive() + " at line " + use.line());
                }
            }
        }

        for (Map.Entry<String, List<DirectiveUse>> use : usesById.entrySet()) {
            if (!registeredIds.contains(use.getKey())) {
                for (DirectiveUse location : use.getValue()) {
                    violations.add(location.path() + ":" + location.line()
                            + " registry에 없는 waiver ID — " + use.getKey());
                }
            }
        }
    }

    private static void auditDdl(String path, String content, List<String> violations) {
        Matcher directives = WAIVER_DIRECTIVE.matcher(content);
        while (directives.find()) {
            if ("disable-file".equals(directives.group(1))) {
                log.info("File [{}] is skipped by structured linter:disable-file directive.", path);
                return;
            }
        }

        String cleanContent = stripSqlComments(content);
        checkAlterTableActions(path, cleanContent, violations);
        checkAddNotNullViolation(path, cleanContent, violations);
        checkViolationWithIgnore(path, cleanContent, FORBIDDEN_DROP_TABLE,
                "DROP TABLE은 최상위 파괴 DDL입니다.", violations);
        checkViolationWithIgnore(path, cleanContent, FORBIDDEN_DROP_SEQUENCE,
                "DROP SEQUENCE는 채번 소비자를 즉시 파괴할 수 있습니다.", violations);
        checkViolationWithIgnore(path, cleanContent, FORBIDDEN_TRUNCATE,
                "TRUNCATE는 비가역 데이터 소거입니다.", violations);
        checkViolationWithIgnore(path, cleanContent, FORBIDDEN_SEQ_RENAME,
                "ALTER SEQUENCE RENAME은 채번 문자열 결속을 파괴합니다.", violations);
    }

    /** ALTER TABLE 문장마다 동작을 나눠 열 제거·타입 변경·이름 변경을 찾는다. 예외 표시는 문장 첫 줄에서 읽는다. */
    static void checkAlterTableActions(String path, String content, List<String> violations) {
        Matcher statement = ALTER_TABLE_STATEMENT.matcher(content);
        while (statement.find()) {
            int lineEnd = content.indexOf("\n", statement.start());
            // 줄바꿈이 없는 마지막 줄도 문장 끝(;) 뒤의 예외 표시까지 읽는다.
            String firstLine = lineEnd != -1 ? content.substring(statement.start(), lineEnd) : content.substring(statement.start());
            if (firstLine.contains("linter:ignore")) {
                continue;
            }
            String header = content.substring(statement.start(), statement.start(1));
            for (String action : topLevelActions(statement.group(1))) {
                String message = destructiveActionMessage(action);
                if (message != null) {
                    violations.add(String.format("%s: %s (구문: %s)",
                            path, message, (header + action).trim().replaceAll("\\s+", " ")));
                }
            }
        }
    }

    /** 동작 하나가 파괴적이면 그 안내 문구를, 아니면 null 을 돌려준다. */
    private static String destructiveActionMessage(String action) {
        if (DROP_COLUMN_ACTION.matcher(action).find()) return DROP_COLUMN_MESSAGE;
        if (ALTER_TYPE_ACTION.matcher(action).find()) return ALTER_TYPE_MESSAGE;
        if (RENAME_ACTION.matcher(action).find()) return RENAME_MESSAGE;
        return null;
    }

    /**
     * 작은따옴표 문자열 밖의 주석만 걷는다(2026-11-19). 종전 정규식은 문자열 속 {@code '--'}·{@code '/*'} 를 주석으로 읽어 같은 줄
     * 뒤의 DDL 을 지웠다. {@code linter:ignore} 가 든 줄 주석은 남긴다(예외 표시를 읽어야 한다). 달러 인용({@code DO $$ … $$}) 본문은
     * 실행되는 코드라 문자열로 보지 않는다 — 그 안의 주석은 걷고 DDL 은 검사한다.
     */
    static String stripSqlComments(String content) {
        StringBuilder out = new StringBuilder(content.length());
        boolean quoted = false;
        for (int i = 0; i < content.length(); i++) {
            char ch = content.charAt(i);
            if (quoted) {
                out.append(ch);
                if (ch == '\'') quoted = false;
                continue;
            }
            if (ch == '\'') {
                quoted = true;
                out.append(ch);
            } else if (ch == '/' && i + 1 < content.length() && content.charAt(i + 1) == '*') {
                int end = content.indexOf("*/", i + 2);
                i = end == -1 ? content.length() - 1 : end + 1;
            } else if (ch == '-' && i + 1 < content.length() && content.charAt(i + 1) == '-') {
                int eol = i;
                while (eol < content.length() && content.charAt(eol) != '\n' && content.charAt(eol) != '\r') eol++;
                String comment = content.substring(i, eol);
                if (comment.contains("linter:ignore")) out.append(comment);
                i = eol - 1;
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    /** ALTER TABLE 의 동작 목록을 괄호·작은따옴표·큰따옴표·달러 인용 밖의 쉼표로 나눈다. */
    static List<String> topLevelActions(String actions) {
        List<String> result = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        int depth = 0;
        char quote = 0;
        String dollar = null;
        for (int i = 0; i < actions.length(); i++) {
            char ch = actions.charAt(i);
            if (dollar != null) {
                if (actions.startsWith(dollar, i)) {
                    current.append(dollar);
                    i += dollar.length() - 1;
                    dollar = null;
                } else {
                    current.append(ch);
                }
                continue;
            }
            if (quote != 0) {
                if (ch == quote) quote = 0;
                current.append(ch);
                continue;
            }
            if (ch == '\'' || ch == '"') {
                quote = ch;
            } else if (ch == '$') {
                Matcher tag = DOLLAR_QUOTE_TAG.matcher(actions).region(i, actions.length());
                if (tag.lookingAt()) {
                    dollar = tag.group();
                    current.append(dollar);
                    i += dollar.length() - 1;
                    continue;
                }
            } else if (ch == '(') {
                depth++;
            } else if (ch == ')') {
                depth = Math.max(0, depth - 1);
            } else if (depth == 0 && ch == ',') {
                addAction(result, current);
                current.setLength(0);
                continue;
            }
            current.append(ch);
        }
        addAction(result, current);
        return result;
    }

    private static void addAction(List<String> result, StringBuilder action) {
        String trimmed = action.toString().trim();
        if (!trimmed.isEmpty()) result.add(trimmed);
    }

    /** Contract(축소) 성격 — 표·시퀀스 제거, 또는 ALTER TABLE 동작 가운데 열 제거·이름 변경이 하나라도 있다. */
    static boolean isContractPhaseDdl(String sql) {
        if (CONTRACT_PHASE_OBJECT_DROP.matcher(sql).find()) return true;
        Matcher statement = ALTER_TABLE_STATEMENT.matcher(sql);
        while (statement.find()) {
            for (String action : topLevelActions(statement.group(1))) {
                if (DROP_COLUMN_ACTION.matcher(action).find() || RENAME_ACTION.matcher(action).find()) return true;
            }
        }
        return false;
    }

    private static void checkViolationWithIgnore(
            String path, String content, Pattern pattern, String errorMessage, List<String> violations) {
        Matcher matcher = pattern.matcher(content);
        while (matcher.find()) {
            String matchedStatement = matcher.group(0);
            int lineEnd = content.indexOf("\n", matcher.start());
            String targetLine = lineEnd != -1
                    ? content.substring(matcher.start(), lineEnd)
                    : matchedStatement;
            if (targetLine.contains("linter:ignore")) {
                continue;
            }
            violations.add(String.format("%s: %s (구문: %s)",
                    path, errorMessage, matchedStatement.trim().replaceAll("\\s+", " ")));
        }
    }

    private static void checkAddNotNullViolation(String path, String content, List<String> violations) {
        Matcher matcher = ADD_CLAUSE_PATTERN.matcher(content);
        while (matcher.find()) {
            String addClause = matcher.group(1);
            String upperClause = addClause.toUpperCase();
            // [2026-11-12 V2_151] ADD CONSTRAINT <이름> CHECK (...) 는 컬럼을 더하지 않는다 — CHECK 안의 IS NOT NULL 을 NOT NULL 컬럼
            //   추가로 읽던 오탐을 걷는다. 컬럼 추가(ADD [COLUMN] ...)와 그 밖의 ADD 는 종전대로 본다.
            if (CHECK_CONSTRAINT_CLAUSE.matcher(addClause).matches()) {
                continue;
            }
            if (upperClause.contains("NOT")
                    && upperClause.contains("NULL")
                    && !upperClause.contains("DEFAULT")) {
                int lineEnd = content.indexOf("\n", matcher.start());
                String targetLine = lineEnd != -1
                        ? content.substring(matcher.start(), lineEnd)
                        : addClause;
                if (!targetLine.contains("linter:ignore")) {
                    violations.add(path + ": DEFAULT 없는 NOT NULL 컬럼 추가는 구버전 INSERT를 파괴합니다."
                            + " (구문: ADD " + addClause.trim().replaceAll("\\s+", " ") + ")");
                }
            }
        }
    }

    /**
     * Contract(축소) waiver 는 <b>선행 Expand 마이그레이션</b>을 지목해야 한다.
     *
     * <p>[왜 필요한가] 헌법 제7조는 Expand → Sync → Redirect → Contract 4단계를 예외 없이
     * 요구한다. 그런데 하네스는 파괴적 DDL 차단과 waiver 메타데이터만 봤기 때문에,
     * <b>한 파일에서 Expand 와 Contract 를 함께 해도 waiver 만 있으면 통과</b>했다.
     * 그러면 구버전 애플리케이션이 참조하던 구조가 같은 배포에서 사라져 무중단이 깨진다.
     *
     * <p>[무엇을 검사하는가] 버전 순서만 검사한다 — 지목한 Expand 가 실재하고, waiver 대상보다
     * <b>엄격히 앞선 버전</b>이어야 한다. 같은 파일을 지목하는 자기참조도 막는다.
     *
     * <p>[무엇을 검사하지 않는가] 호환 기간(관측 창)과 backfill 완료는 검사하지 않는다 —
     * 이 저장소에는 release·배포 시점을 나타내는 모델이 없어 "몇 번의 릴리스가 지났는가" 를
     * 판정할 근거가 없다. 없는 근거로 필드를 만들면 첫 실제 사용에서 맞지 않는다.
     * 그 축은 GAP-ZDM-001 에 남긴다.
     */
    private static void validateExpandPrecedesContract(
            Path repoRoot, Path migrationDir, JsonNode entry, String waivedPath,
            String label, LocalDate today, List<String> violations) {
        Path waived = repoRoot.resolve(waivedPath).toAbsolutePath().normalize();
        String waivedSql;
        try {
            waivedSql = Files.isRegularFile(waived) ? normalizeNewlines(HarnessSourceIndex.read(waived)) : "";
        } catch (IOException failure) {
            violations.add(label + ": waiver 대상 SQL을 읽지 못했습니다 — " + waivedPath);
            return;
        }
        if (!isContractPhaseDdl(waivedSql)) {
            return; // Contract 성격이 아니면 선행 Expand 를 요구하지 않는다.
        }

        JsonNode declared = entry.path("expandMigration");
        if (!declared.isString() || declared.asString().isBlank()) {
            violations.add(label + ": Contract(DROP/RENAME) waiver에는 선행 Expand 마이그레이션을"
                    + " expandMigration 으로 지목해야 합니다 — " + waivedPath);
            return;
        }
        String expandPath = declared.asString();
        if (expandPath.equals(waivedPath)) {
            violations.add(label + ": expandMigration이 waiver 대상과 같습니다 — 같은 마이그레이션에서"
                    + " Expand 와 Contract 를 함께 하면 무중단이 깨집니다.");
            return;
        }
        Path expand = resolveRegisteredMigrationPath(repoRoot, migrationDir, expandPath, label, violations);
        if (expand == null) {
            return;
        }
        if (!Files.isRegularFile(expand)) {
            violations.add(label + ": expandMigration 파일이 없습니다 — " + expandPath);
            return;
        }
        int order = compareMigrationVersions(expand.getFileName().toString(), waived.getFileName().toString());
        if (order == Integer.MIN_VALUE) {
            violations.add(label + ": 마이그레이션 버전을 읽지 못했습니다 — " + expandPath + " / " + waivedPath);
        } else if (order >= 0) {
            violations.add(label + ": expandMigration은 waiver 대상보다 앞선 버전이어야 합니다 — "
                    + expandPath + " ≥ " + waivedPath);
        } else {
            validateExpandReleaseObservation(
                    repoRoot, entry, waivedPath, expandPath, label, today, violations);
        }
    }

    /**
     * 선행 Expand 가 <b>먼저 배포되고 관측 기간을 지났는지</b>를 기록으로 확인한다.
     *
     * <p>[왜 필요한가] 버전 순서 검사는 두 migration 의 선후만 본다. 같은 릴리스에 함께 실으면
     * 구버전 인스턴스가 살아 있는 동안 구조가 사라지므로 무중단이 깨지는데, 순서 검사만으로는
     * 그것을 구분할 수 없다.
     *
     * <p>[무엇을 증명하고 무엇을 증명하지 않는가] 이 검사는 저장소 안의 릴리스 기록과 날짜를
     * 대조한다. 실제로 그 릴리스가 운영에 배포됐는지는 운영 증거의 몫이며(GAP-ZDM-001) 여기서
     * 증명하지 않는다. 기록이 없거나 읽을 수 없으면 통과가 아니라 위반이다.
     */
    private static void validateExpandReleaseObservation(
            Path repoRoot, JsonNode entry, String waivedPath, String expandPath,
            String label, LocalDate today, List<String> violations) {
        String id = entry.path("id").asString("");
        if (PRE_POLICY_CONTRACT_WAIVERS.contains(id + "|" + waivedPath + "|" + expandPath)) {
            return; // 정책 시행 전 동결분 — 소급 승인이 아니다.
        }
        if (USER_APPROVED_SAME_RELEASE_CONTRACTS.contains(id + "|" + waivedPath + "|" + expandPath)) {
            return; // 사용자가 이 한 건만 관측 기간 없이 승인했다.
        }

        JsonNode release = entry.path("expandRelease");
        if (!release.isObject()) {
            violations.add(label + ": Contract waiver는 선행 Expand 의 배포·관측 기록을"
                    + " expandRelease{tag,deployedAt,environment,evidence} 로 남겨야 합니다 — " + waivedPath);
            return;
        }
        String tag = release.path("tag").asString("");
        String environment = release.path("environment").asString("");
        String evidence = release.path("evidence").asString("");
        if (!RELEASE_TAG.matcher(tag).matches()) {
            violations.add(label + ".expandRelease: tag는 vX.Y.Z 릴리스 태그여야 합니다 — " + tag);
        }
        if (environment.isBlank()) {
            violations.add(label + ".expandRelease: 배포 환경을 적어야 합니다.");
        }
        LocalDate deployedAt = parseDate(
                release.path("deployedAt").asString(""), label + ".expandRelease.deployedAt", violations);
        if (deployedAt == null) {
            violations.add(label + ".expandRelease: deployedAt이 없습니다 — " + waivedPath);
        } else if (deployedAt.isAfter(today)) {
            violations.add(label + ".expandRelease: deployedAt이 미래입니다 — " + deployedAt);
        } else if (deployedAt.plusDays(EXPAND_OBSERVATION_MIN_DAYS).isAfter(today)) {
            violations.add(label + ".expandRelease: 선행 Expand 배포 후 관측 기간("
                    + EXPAND_OBSERVATION_MIN_DAYS + "일)이 지나지 않았습니다 — deployedAt=" + deployedAt);
        }

        if (evidence.startsWith("https://")) {
            violations.add(label + ".expandRelease: evidence는 대조 가능한 저장소 릴리스 기록이어야 합니다.");
            return;
        }
        validateEvidence(repoRoot, evidence, label + ".expandRelease", violations);
        Path evidencePath = repoRoot.resolve(evidence).toAbsolutePath().normalize();
        if (!evidencePath.startsWith(repoRoot) || !Files.isRegularFile(evidencePath)) {
            return;
        }
        String releaseLog;
        try {
            releaseLog = normalizeNewlines(HarnessSourceIndex.read(evidencePath));
        } catch (IOException failure) {
            violations.add(label + ".expandRelease: 릴리스 기록을 읽지 못했습니다 — " + evidence);
            return;
        }
        String row = releaseRow(releaseLog, tag);
        if (row == null) {
            violations.add(label + ".expandRelease: 릴리스 기록에 " + tag + " 행이 없습니다 — " + evidence);
            return;
        }
        if (deployedAt != null && !row.contains(deployedAt.toString())) {
            violations.add(label + ".expandRelease: " + tag + " 행의 배포일이 deployedAt(" + deployedAt
                    + ")과 다릅니다 — 기록과 원장이 어긋난 채로 통과시키지 않는다.");
        }
        String expandFile = migrationFileName(expandPath);
        String waivedFile = migrationFileName(waivedPath);
        if (!row.contains(expandFile)) {
            violations.add(label + ".expandRelease: " + tag + " 행이 선행 Expand 를 싣지 않았습니다 — "
                    + expandFile);
        }
        if (row.contains(waivedFile)) {
            violations.add(label + ".expandRelease: 선행 Expand 와 Contract 가 같은 릴리스(" + tag
                    + ")에 함께 실렸습니다 — " + waivedFile);
        }
    }

    /** 릴리스 기록(마크다운 표)에서 첫 칸이 태그인 행을 찾는다. 없으면 null 이고 호출부가 위반으로 다룬다. */
    private static String releaseRow(String releaseLog, String tag) {
        for (String line : releaseLog.split("\n")) {
            String trimmed = line.trim();
            if (!trimmed.startsWith("|")) {
                continue;
            }
            String[] cells = trimmed.split("\\|");
            if (cells.length > 1 && cells[1].trim().replace("`", "").equals(tag)) {
                return trimmed;
            }
        }
        return null;
    }

    private static String migrationFileName(String path) {
        int slash = path.lastIndexOf('/');
        return slash >= 0 ? path.substring(slash + 1) : path;
    }

    /**
     * Flyway 버전을 세그먼트 단위로 비교한다.
     *
     * <p>문자열 비교로는 {@code V2_9} 가 {@code V2_72} 보다 뒤로 판정된다 — 자릿수가 다르기
     * 때문이다. 읽지 못하면 {@link Integer#MIN_VALUE} 를 돌려 호출부가 <b>통과가 아니라</b>
     * 위반으로 다루게 한다(fail-closed).
     */
    private static int compareMigrationVersions(String left, String right) {
        Matcher leftMatcher = MIGRATION_VERSION.matcher(left);
        Matcher rightMatcher = MIGRATION_VERSION.matcher(right);
        if (!leftMatcher.find() || !rightMatcher.find()) {
            return Integer.MIN_VALUE;
        }
        String[] leftParts = leftMatcher.group(1).split("_");
        String[] rightParts = rightMatcher.group(1).split("_");
        for (int index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
            int a = index < leftParts.length ? Integer.parseInt(leftParts[index]) : 0;
            int b = index < rightParts.length ? Integer.parseInt(rightParts[index]) : 0;
            if (a != b) {
                return Integer.compare(a, b);
            }
        }
        return 0;
    }

    private static Path resolveRegisteredMigrationPath(
            Path repoRoot, Path migrationDir, String relativePath, String label, List<String> violations) {
        if (relativePath.isBlank() || relativePath.contains("\\") || relativePath.contains("..")) {
            violations.add(label + ": path는 정규화된 저장소 상대 경로여야 합니다 — " + relativePath);
            return null;
        }
        Path resolved = repoRoot.resolve(relativePath).toAbsolutePath().normalize();
        if (!resolved.startsWith(migrationDir) || !relativePath.endsWith(".sql")) {
            violations.add(label + ": path는 Flyway migration SQL이어야 합니다 — " + relativePath);
            return null;
        }
        return resolved;
    }

    private static void validateEvidence(Path repoRoot, String evidence, String label, List<String> violations) {
        if (evidence.startsWith("https://")) {
            return;
        }
        if (evidence.isBlank() || evidence.contains("\\") || evidence.contains("..")) {
            violations.add(label + ": evidence는 기존 저장소 상대 경로 또는 https URL이어야 합니다.");
            return;
        }
        Path evidencePath = repoRoot.resolve(evidence).toAbsolutePath().normalize();
        if (!evidencePath.startsWith(repoRoot) || !Files.isRegularFile(evidencePath)) {
            violations.add(label + ": evidence 경로가 존재하지 않습니다 — " + evidence);
        }
    }

    private static String requiredText(JsonNode entry, String field, String label, List<String> violations) {
        JsonNode value = entry.path(field);
        if (!value.isString() || value.asString().isBlank()) {
            violations.add(label + ": 필수 문자열 필드 누락/공백 — " + field);
            return "";
        }
        return value.asString();
    }

    private static LocalDate parseDate(String value, String label, List<String> violations) {
        if (value.isBlank()) {
            return null;
        }
        try {
            return LocalDate.parse(value);
        } catch (DateTimeParseException exception) {
            violations.add(label + ": ISO-8601 날짜가 아닙니다 — " + value);
            return null;
        }
    }

    private static int countOccurrences(String content, String token) {
        int count = 0;
        int offset = 0;
        while ((offset = content.indexOf(token, offset)) >= 0) {
            count++;
            offset += token.length();
        }
        return count;
    }

    private static String relativePath(Path repoRoot, Path path) {
        return repoRoot.toAbsolutePath().normalize()
                .relativize(path.toAbsolutePath().normalize())
                .toString()
                .replace('\\', '/');
    }

    private static String normalizeNewlines(String content) {
        return content.replace("\r\n", "\n").replace('\r', '\n');
    }

    private static String sha256(String content) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(content.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte value : digest) {
                hex.append(String.format("%02x", value));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("JVM에 SHA-256 구현이 없습니다.", exception);
        }
    }

    private record DirectiveUse(String path, String directive, int line) {
    }
}
