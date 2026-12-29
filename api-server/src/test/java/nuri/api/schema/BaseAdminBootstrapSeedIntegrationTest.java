package nuri.api.schema;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.fail;
import static org.junit.jupiter.api.Assertions.assertThrows;

/**
 * 생성 base의 핵심 권한 테이블과 최초 관리자 배정을 실제 PostgreSQL에서 검증한다.
 * 전체 제품 전환 후 재실행, schema-only 초기화, 명시 권한 회수 후 재실행을 분리한다.
 */
@Tag("schema-validation")
@DisplayName("생성 base day-1 관리자 부트스트랩 시드 (R__zz_seed_base_admin)")
class BaseAdminBootstrapSeedIntegrationTest extends SharedPostgresMigrationTestSupport {

    private static final String FRAMEWORK_SEED_RESOURCE = "/db/migration/R__seed_framework.sql";
    private static final String ADMIN_BOOTSTRAP_SEED_RESOURCE = "/db/migration/R__zz_seed_base_admin.sql";

    /** 부트스트랩 트리의 기대 라우트 — 전부 공통 기반(어떤 기능도 고르지 않은 구성)에 남는 화면이어야 한다. */
    private static final Set<String> EXPECTED_LEAF_ROUTES = Set.of(
            "/admin/user/manage",
            "/admin/user/departments",
            "/admin/security/authority",
            "/admin/security/group",
            "/admin/system/menus",
            "/admin/system/menus/by-authority",
            "/admin/system/programs",
            "/admin/system/common-code",
            "/admin/system/logs");

    @Test
    @DisplayName("제품 권한은 보존하고 빈 base에만 초기 명시 권한과 메뉴를 만든다")
    void bootstrapSeedIsProfileSafeAndUnlocksAdmin() throws Exception {
        JsonNode compositionExpectation = readCompositionExpectation(resolveRepoRoot());
        JsonNode expectedOperationGrants = compositionExpectation == null
                ? readDefaultOperationGrants() : compositionExpectation.path("operationGrants");
        migrateThroughAuthorizationCutover();
        String frameworkSeedSql = readSeedSql(FRAMEWORK_SEED_RESOURCE);
        String adminBootstrapSeedSql = readSeedSql(ADMIN_BOOTSTRAP_SEED_RESOURCE);
        try (Connection connection = openConnection(); Statement statement = connection.createStatement()) {
            Map<String, Long> before = snapshotSeedTargets(statement);
            statement.execute(frameworkSeedSql);
            statement.execute(adminBootstrapSeedSql);
            assertThat(snapshotSeedTargets(statement)).as("전환 완료 제품 DB 재실행은 no-op").isEqualTo(before);

            // 이 클래스 소유 disposable DB에서만 schema-only baseline의 빈 데이터를 재현한다.
            // 운영 Contract는 데이터를 비우지 않으며, 이 fixture 작업은 배포 코드에 존재하지 않는다.
            statement.execute("TRUNCATE tb_authrt_grnt_map,tb_authrt_user_map,tb_authrt_chg_hstry,"
                    + "tb_menu_info,tb_authrt_info,tb_user_info RESTART IDENTITY CASCADE");
            statement.execute(frameworkSeedSql);
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_authrt_info")).isEqualTo(2);
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_authrt_user_map "
                    + "WHERE scrty_dcsn_trgt_id='USRCNFRM_00000000001' AND authrt_cd='ROLE_ADMIN'")).isEqualTo(1);
            statement.execute(adminBootstrapSeedSql);
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_authrt_info "
                    + "WHERE authrt_cd IN ('ROLE_ADMIN','ROLE_SYSTEM','ROLE_USER')")).isEqualTo(3);
            assertThat(singleLong(statement,"SELECT count(*) FROM information_schema.tables WHERE table_schema='public' "
                    + "AND table_name IN ('tb_role_info','tb_role_prgrm_map','tb_role_hierarchy','tb_authrt_role_map','tb_user_authrt_map','tb_menu_crt_dtl')")).isZero();
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_authrt_chg_hstry WHERE chg_type_cd='UPDATE' "
                    + "AND chg_artcl_nm='legacy_authorization_contract'")).isEqualTo(1);
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_menu_info WHERE modern_route='/admin/security/role'")).isZero();
            if (compositionExpectation == null) {
                assertThat(singleLong(statement,"SELECT count(*) FROM tb_menu_info WHERE up_menu_sn IS NULL AND use_yn='Y' AND del_yn='N'")).isEqualTo(1);
                assertThat(singleLong(statement,"SELECT count(*) FROM tb_menu_info WHERE up_menu_sn IS NULL AND modern_route IS NOT NULL")).isZero();
                assertThat(new TreeSet<>(stringColumn(statement,"SELECT modern_route FROM tb_menu_info WHERE up_menu_sn IS NOT NULL")))
                        .isEqualTo(new TreeSet<>(EXPECTED_LEAF_ROUTES));
                // V2_119 가 제품 DB 의 같은 메뉴를 '화면 관리' 로 바꾼다. 새 base 도 같은 이름으로 시작해야 한다.
                assertThat(stringColumn(statement,"SELECT menu_nm FROM tb_menu_info WHERE modern_route='/admin/system/programs'"))
                        .as("화면 목록 메뉴 이름").containsExactly("화면 관리");
            } else {
                assertCompositionSeed(statement, compositionExpectation);
                assertCompositionMutationsRejected(connection, statement, compositionExpectation);
            }
            assertOperationGrants(statement, expectedOperationGrants);
            assertUnexpectedOperationGrantRejected(statement, expectedOperationGrants);
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_menu_info WHERE use_yn <> 'Y' OR del_yn <> 'N'")).isZero();
            List<String> hiddenFromAdmin = stringColumn(statement,"SELECT coalesce(menu.modern_route,menu.menu_nm) FROM tb_menu_info menu WHERE NOT EXISTS "
                    + "(SELECT 1 FROM tb_authrt_grnt_map grant_row WHERE grant_row.authrt_cd='ROLE_ADMIN' "
                    + "AND grant_row.authrt_type_cd='NAVIGATION' AND grant_row.authrt_grnt_cd=menu.menu_sn::text)");
            if (compositionExpectation == null) {
                assertThat(hiddenFromAdmin).isEmpty();
                // 원본 부트스트랩 시드는 관리자 메뉴만 만든다. 생성기 시드는 원본 그룹별 배정을 투영한다(assertCompositionSeed).
                assertThat(singleLong(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='NAVIGATION' AND authrt_cd <> 'ROLE_ADMIN'")).isZero();
            } else {
                assertNavigationEnterable(statement);
                assertAdminCannotEnter(statement, hiddenFromAdmin);
            }

            long maxSeeded = singleLong(statement,"SELECT max(menu_sn) FROM tb_menu_info");
            assertThat(singleLong(statement,"INSERT INTO tb_menu_info(menu_nm,menu_ordr,modern_route) "
                    + "VALUES('초기화 후 신규',99,'/generated-after-bootstrap') RETURNING menu_sn")).isGreaterThan(maxSeeded);
            Map<String, Long> bootstrapped = snapshotSeedTargets(statement);
            statement.execute(frameworkSeedSql);
            statement.execute(adminBootstrapSeedSql);
            assertThat(snapshotSeedTargets(statement)).isEqualTo(bootstrapped);

            // 회수한 OP/NAV/회원 배정은 repeatable checksum 변경 시에도 복구하면 안 된다.
            statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_ADMIN' "
                    + "AND ((authrt_type_cd='OPERATION' AND authrt_grnt_cd='MENU_CREATE') OR authrt_type_cd='NAVIGATION')");
            statement.executeUpdate("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id='USRCNFRM_00000000001'");
            Map<String, Long> revoked = snapshotSeedTargets(statement);
            statement.execute(frameworkSeedSql);
            statement.execute(adminBootstrapSeedSql);
            assertThat(snapshotSeedTargets(statement)).isEqualTo(revoked);
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_authrt_user_map")).isZero();
            assertThat(singleLong(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_ADMIN' "
                    + "AND authrt_type_cd='OPERATION' AND authrt_grnt_cd='MENU_CREATE'")).isZero();
        }
        assertRoutesSurviveEveryProfile(compositionExpectation);
    }

    // ---- 경로 계약 -----------------------------------------------------------------

    /**
     * 시드된 모든 라우트가 (a) frontend 실제 페이지 파일로 존재하고,
     * (b) 어떤 기능 파일({@code config/modules/<기능>.json})의 화면 경로({@code owns.frontend}·{@code owns.frontendAny})에도
     * 걸리지 않음을 단언한다 — 그 경로는 공통 기반만 고른 구성에서 모두 지워진다(11단계 C4 에서 pack {@code removePaths} 대신
     * 기능 소유를 읽는다). 라우트가 선택 기능으로 옮겨 가면 이 계약이 red 가 된다.
     */
    private void assertRoutesSurviveEveryProfile(JsonNode compositionExpectation) throws IOException {
        Path repoRoot = resolveRepoRoot();
        List<String> removePaths = new ArrayList<>();
        Set<String> expectedRoutes = new TreeSet<>();
        if (compositionExpectation == null) {
            expectedRoutes.addAll(EXPECTED_LEAF_ROUTES);
            removePaths.addAll(featureFrontendPaths(repoRoot));
        } else {
            compositionExpectation.path("menus").forEach(menu -> {
                if (!menu.path("modern_route").isNull()) expectedRoutes.add(menu.path("modern_route").asString());
            });
            compositionExpectation.path("removePaths").forEach(path -> removePaths.add(path.asString()));
        }

        List<String> violations = new ArrayList<>();
        for (String route : expectedRoutes) {
            String appRelative = "src/app" + URI.create(route).getPath();
            Path page = repoRoot.resolve("frontend").resolve(appRelative).resolve("page.tsx");
            if (!Files.isRegularFile(page)) {
                violations.add(route + ": frontend 페이지 부재 — " + page);
            }
            for (String removed : removePaths) {
                if (appRelative.equals(removed) || appRelative.startsWith(removed + "/")) {
                    violations.add(route + ": 프로필 removePaths 에 포함 — " + removed
                            + " (생성 base 에서 이 라우트가 소거되어 부트스트랩 메뉴가 죽은 링크가 된다)");
                }
            }
        }
        assertThat(violations)
                .as("부트스트랩 라우트는 해당 구성에서 잔존해야 한다 (legacy 기본 라우트는 모든 프로필)")
                .isEmpty();
    }

    /** Reuse the canonical hash/resolver contract; expected rows never come from the generated SQL or DB rows. */
    private JsonNode readCompositionExpectation(Path root) throws Exception {
        Path lockPath = root.resolve("reusable-base-lock.json");
        if (!Files.isRegularFile(lockPath)
                || !JsonMapper.builder().configureForJackson2().build().readTree(lockPath.toFile()).has("composition")) {
            assertThat(Files.exists(root.resolve("config/governance/upstream-review/project-composer-selection.json")))
                    .as("unbound composition cannot replace the legacy bootstrap contract").isFalse();
            return null;
        }
        String probe = """
                import { readFileSync } from 'node:fs';
                import { validateReusableGovernance } from './scripts/reusable-governance-integrity.mjs';
                import { readAdopterProject } from './scripts/reusable-adopter-project.mjs';
                import { upstreamRelinquished } from './scripts/adoption-review.mjs';
                import { verifyProjectComposition } from './scripts/project-composer-recipe.mjs';
                import { compositionDigest } from './scripts/project-composer-catalog.mjs';
                import { projectCompositionMenus, projectCompositionNavigation } from './scripts/project-composer-db.mjs';
                import { validateProjectComposerMenus } from './scripts/project-composer-menu-preview.mjs';
                const read = path => JSON.parse(readFileSync(path, 'utf8'));
                // 원본 승계를 포기한 프로젝트(ADR-0066)는 소스 결속을 주장하지 않으므로 결속 검사를 건너뛴다. 기대값은 아래처럼
                // 생성 때 남긴 원본 구성 스냅숏에서 그대로 도출한다.
                if (!upstreamRelinquished(process.cwd())) {
                  const adopter = readAdopterProject(process.cwd());
                  if (validateReusableGovernance(process.cwd(), { adopter: Boolean(adopter) }).length)
                    throw new Error('Composer provenance is invalid');
                }
                const selection = read('config/governance/upstream-review/project-composer-selection.json');
                const composition = verifyProjectComposition(selection.composition, selection.catalog);
                const raw = read('config/project-composer-menus.json');
                const snapshot = validateProjectComposerMenus(raw, raw.sourceMigrationHash);
                const projection = projectCompositionMenus({ menus: snapshot.menus, menuRoutes: composition.menuRoutes,
                  excludedMenuTabs: composition.excludedMenuTabs });
                const permissions = read('config/governance/upstream-review/permission-catalog.json');
                if (compositionDigest(permissions) !== selection.catalog.provenance.permissionsHash)
                  throw new Error('Original permission catalog differs from the verified composition');
                const selected = new Set(composition.permissionCodes);
                const operationGrants = permissions.permissions.filter(row => selected.has(row.code))
                  .flatMap(row => row.defaultGroups.map(group => ({ authrt_cd: group, authrt_grnt_cd: row.code })));
                const navigation = projectCompositionNavigation({ menus: projection.menus, navigation: snapshot.navigation,
                  operationGrants: operationGrants.map(row => [row.authrt_cd, row.authrt_grnt_cd]),
                  pageAccess: { pagePermissions: permissions.pagePermissions, pagePermissionModes: permissions.pagePermissionModes } });
                process.stdout.write(JSON.stringify({ ...projection, operationGrants,
                  navigationGrants: navigation.map(row => ({ authrt_cd: row.authrt_cd, authrt_grnt_cd: String(row.menu_sn) })),
                  removePaths: composition.frontend.removePaths }));
                """;
        Path output = Files.createTempFile("composer-bootstrap-contract-", ".json");
        Process process = null;
        try {
            // Fixed source and cwd; no shell and no recipe value is an executable argument.
            process = new ProcessBuilder("node", "--input-type=module", "--eval", probe)
                    .directory(root.toFile()).redirectErrorStream(true).redirectOutput(output.toFile()).start();
            try {
                if (!process.waitFor(180, TimeUnit.SECONDS)) {
                    process.destroyForcibly();
                    process.waitFor(10, TimeUnit.SECONDS);
                    fail("Composer bootstrap provenance verification timed out");
                }
                assertThat(process.exitValue()).as("Composer bootstrap provenance verification failed").isZero();
                JsonNode expected = JsonMapper.builder().configureForJackson2().build().readTree(output.toFile());
                for (String key : List.of("menus", "operationGrants", "navigationGrants", "removePaths")) {
                    assertThat(expected.path(key).isArray()).as("Missing composer bootstrap expectation: %s", key).isTrue();
                }
                assertThat(expected.path("menus")).isNotEmpty();
                assertThat(expected.path("operationGrants")).isNotEmpty();
                return expected;
            } catch (InterruptedException interrupted) {
                process.destroyForcibly();
                Thread.currentThread().interrupt();
                throw new IOException("Composer bootstrap provenance verification interrupted", interrupted);
            }
        } finally {
            // destroyForcibly is asynchronous. Never let a Windows output-file lock
            // replace the original timeout/interruption with a cleanup exception.
            if (process != null && process.isAlive()) {
                process.destroyForcibly();
                try {
                    process.waitFor(10, TimeUnit.SECONDS);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
            }
            if (process == null || !process.isAlive()) {
                try {
                    Files.deleteIfExists(output);
                } catch (IOException cleanupFailure) {
                    output.toFile().deleteOnExit();
                }
            } else {
                output.toFile().deleteOnExit();
            }
        }
    }

    private void assertCompositionSeed(Statement statement, JsonNode expected) throws Exception {
        assertJsonRows(statement, "SELECT menu_sn,up_menu_sn,menu_ordr,menu_nm,menu_expln,"
                + "modern_route,use_yn,del_yn FROM tb_menu_info", expected.path("menus"), "selected menu hierarchy and destinations");
        assertJsonRows(statement, "SELECT authrt_cd,authrt_grnt_cd FROM tb_authrt_grnt_map WHERE authrt_type_cd='NAVIGATION'",
                expected.path("navigationGrants"), "exact selected NAVIGATION grants");
        assertOperationGrants(statement, expected.path("operationGrants"));
    }

    /**
     * 그룹마다 표시하는 메뉴는 그 그룹의 기능 권한으로 들어갈 수 있어야 한다.
     * 판정은 라우트 게이트(proxy.ts → page-authorization.ts)와 같다: {@code /admin} 밖은 열려 있고,
     * 등록되지 않은 {@code /admin} 경로는 닫혀 있으며, ALL 모드는 모든 권한을 요구한다.
     */
    private void assertNavigationEnterable(Statement statement) throws Exception {
        JsonNode catalog = readPermissionCatalog();
        Map<String, Set<String>> granted = operationGrantsByGroup(statement);
        List<String> blocked = new ArrayList<>();
        int routed = 0;
        try (ResultSet rows = statement.executeQuery("SELECT grant_row.authrt_cd, menu.modern_route FROM tb_authrt_grnt_map grant_row "
                + "JOIN tb_menu_info menu ON menu.menu_sn::text = grant_row.authrt_grnt_cd "
                + "WHERE grant_row.authrt_type_cd='NAVIGATION' AND menu.modern_route IS NOT NULL")) {
            while (rows.next()) {
                routed++;
                String group = rows.getString(1);
                String route = rows.getString(2);
                if (!canEnterRoute(route, granted.getOrDefault(group, Set.of()), catalog)) {
                    blocked.add(group + ":" + route);
                }
            }
        }
        assertThat(routed).as("routed NAVIGATION grants").isPositive();
        assertThat(blocked).as("groups must be able to enter every menu they see").isEmpty();
    }

    /** 관리자에게 보이지 않는 메뉴는 기본 배정이 없는 권한의 화면뿐이다. 들어갈 수 있는 화면을 숨긴 채 시작하면 안 된다. */
    private void assertAdminCannotEnter(Statement statement, List<String> hiddenRoutes) throws Exception {
        JsonNode catalog = readPermissionCatalog();
        Set<String> admin = operationGrantsByGroup(statement).getOrDefault("ROLE_ADMIN", Set.of());
        assertThat(hiddenRoutes).as("menus hidden from the administrator must need a permission without a default group")
                .allSatisfy(route -> assertThat(canEnterRoute(route, admin, catalog)).as(route).isFalse());
    }

    private JsonNode readPermissionCatalog() throws IOException {
        try (InputStream stream = getClass().getResourceAsStream("/authorization/permission-catalog.json")) {
            assertThat(stream).as("classpath permission catalog must exist").isNotNull();
            return JsonMapper.builder().configureForJackson2().build().readTree(stream);
        }
    }

    private static Map<String, Set<String>> operationGrantsByGroup(Statement statement) throws Exception {
        Map<String, Set<String>> granted = new LinkedHashMap<>();
        try (ResultSet rows = statement.executeQuery("SELECT authrt_cd,authrt_grnt_cd FROM tb_authrt_grnt_map WHERE authrt_type_cd='OPERATION'")) {
            while (rows.next()) {
                granted.computeIfAbsent(rows.getString(1), group -> new TreeSet<>()).add(rows.getString(2));
            }
        }
        return granted;
    }

    private static boolean canEnterRoute(String route, Set<String> granted, JsonNode catalog) {
        String path = route.split("[?#]", 2)[0].replaceAll("/$", "");
        if (path.isEmpty()) {
            path = "/";
        }
        String lower = path.toLowerCase(java.util.Locale.ROOT);
        if (!lower.equals("/admin") && !lower.startsWith("/admin/")) {
            return true;
        }
        JsonNode pages = catalog.path("pagePermissions");
        String[] segments = path.split("/", -1);
        Map.Entry<String, JsonNode> entry = pages.has(path) ? Map.entry(path, pages.get(path)) : null;
        if (entry == null) {
            for (Map.Entry<String, JsonNode> candidate : pages.properties()) {
                String[] parts = candidate.getKey().replaceAll("/$", "").split("/", -1);
                boolean same = parts.length == segments.length;
                for (int index = 0; same && index < parts.length; index++) {
                    same = parts[index].matches("\\[[^.\\[\\]]+\\]") ? !segments[index].isEmpty() : parts[index].equals(segments[index]);
                }
                if (same) {
                    entry = candidate;
                    break;
                }
            }
        }
        if (entry == null) {
            return false;
        }
        List<String> required = new ArrayList<>();
        entry.getValue().forEach(code -> required.add(code.asString()));
        JsonNode mode = catalog.path("pagePermissionModes").path(entry.getKey());
        if (mode.isString() && "ALL".equals(mode.asString())) {
            return !required.isEmpty() && granted.containsAll(required);
        }
        return required.isEmpty() || required.stream().anyMatch(granted::contains);
    }

    /** No group receives a permission merely because the code exists in PermissionCodes.ALL. */
    private JsonNode readDefaultOperationGrants() throws IOException {
        try (InputStream stream = getClass().getResourceAsStream("/authorization/permission-catalog.json")) {
            assertThat(stream).as("classpath permission catalog must exist").isNotNull();
            ObjectMapper mapper = JsonMapper.builder().configureForJackson2().build();
            JsonNode permissions = mapper.readTree(stream).path("permissions");
            assertThat(permissions.isArray()).as("permission catalog must declare its entries").isTrue();
            assertThat(permissions).isNotEmpty();
            var expected = mapper.createArrayNode();
            for (JsonNode permission : permissions) {
                assertThat(permission.path("code").isString()).isTrue();
                assertThat(permission.path("defaultGroups").isArray())
                        .as("defaultGroups must be explicit for %s", permission.path("code").asString()).isTrue();
                for (JsonNode group : permission.path("defaultGroups")) {
                    assertThat(group.isString()).isTrue();
                    expected.addObject().put("authrt_cd", group.asString())
                            .put("authrt_grnt_cd", permission.path("code").asString());
                }
            }
            assertThat(expected).as("base must retain its explicitly granted operations").isNotEmpty();
            return expected;
        }
    }

    private void assertOperationGrants(Statement statement, JsonNode expected) throws Exception {
        assertJsonRows(statement, "SELECT authrt_cd,authrt_grnt_cd FROM tb_authrt_grnt_map WHERE authrt_type_cd='OPERATION'",
                expected, "exact OPERATION permission and default-group pairs, including non-admin groups");
    }

    /** A non-admin overgrant must fail the same assertion, then only the synthetic row is removed. */
    private void assertUnexpectedOperationGrantRejected(Statement statement, JsonNode expected) throws Exception {
        String syntheticGrant = "authrt_cd='ROLE_SYSTEM' AND authrt_type_cd='OPERATION' "
                + "AND authrt_grnt_cd='BOOTSTRAP_RED_PROBE'";
        assertThat(singleLong(statement, "SELECT count(*) FROM tb_authrt_grnt_map WHERE " + syntheticGrant)).isZero();
        assertThat(statement.executeUpdate("INSERT INTO tb_authrt_grnt_map(authrt_cd,authrt_type_cd,authrt_grnt_cd) "
                + "VALUES('ROLE_SYSTEM','OPERATION','BOOTSTRAP_RED_PROBE')")).isEqualTo(1);
        try {
            assertThrows(AssertionError.class, () -> assertOperationGrants(statement, expected));
        } finally {
            assertThat(statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE " + syntheticGrant)).isEqualTo(1);
        }
        assertOperationGrants(statement, expected);
    }

    private void assertJsonRows(Statement statement, String query, JsonNode expected, String label) throws Exception {
        try (ResultSet result = statement.executeQuery("SELECT COALESCE(json_agg(row_to_json(expected_rows)),'[]'::json)::text FROM ("
                + query + ") expected_rows")) {
            assertThat(result.next()).isTrue();
            JsonNode actual = JsonMapper.builder().configureForJackson2().build().readTree(result.getString(1));
            List<JsonNode> actualRows = new ArrayList<>(), expectedRows = new ArrayList<>();
            actual.forEach(actualRows::add);
            expected.forEach(expectedRows::add);
            assertThat(actualRows).as(label).containsExactlyInAnyOrderElementsOf(expectedRows);
        }
    }

    /** Deliberate corruption in this class-owned disposable DB must be red, then roll back every change. */
    private void assertCompositionMutationsRejected(Connection connection, Statement statement, JsonNode expected) throws Exception {
        for (String mutation : List.of(
                "UPDATE tb_menu_info SET menu_nm=menu_nm || '__unexpected__' WHERE menu_sn=(SELECT min(menu_sn) FROM tb_menu_info)",
                "DELETE FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_ADMIN' AND authrt_type_cd='NAVIGATION'",
                "DELETE FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_USER' AND authrt_type_cd='NAVIGATION'",
                "DELETE FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_ADMIN' AND authrt_type_cd='OPERATION' AND authrt_grnt_cd='MENU_CREATE'")) {
            connection.setAutoCommit(false);
            try {
                assertThat(statement.executeUpdate(mutation)).isPositive();
                assertThrows(AssertionError.class, () -> assertCompositionSeed(statement, expected));
            } finally {
                connection.rollback();
                connection.setAutoCommit(true);
            }
            assertCompositionSeed(statement, expected);
        }
    }

    /** 모든 기능 파일의 화면 경로. 기능 파일이 하나도 없거나 경로가 비면 판정할 수 없는 것이라 실패한다(조용한 통과 금지). */
    private static List<String> featureFrontendPaths(Path repoRoot) throws IOException {
        ObjectMapper mapper = JsonMapper.builder().configureForJackson2().build();
        Set<String> skipped = Set.of("_schema.json", "core.json", "presets.json");
        List<String> paths = new ArrayList<>();
        int features = 0;
        try (var files = Files.newDirectoryStream(repoRoot.resolve("config/modules"), "*.json")) {
            for (Path file : files) {
                if (skipped.contains(file.getFileName().toString())) continue;
                features += 1;
                JsonNode owns = mapper.readTree(file.toFile()).path("owns");
                owns.path("frontend").forEach(path -> paths.add(path.asString()));
                owns.path("frontendAny").forEach(rule -> paths.add(rule.path("path").asString()));
            }
        }
        if (features == 0 || paths.isEmpty() || paths.stream().anyMatch(String::isBlank)) {
            fail("게이트 무결성 파손: config/modules 의 기능 파일 화면 경로를 읽지 못했습니다 (기능 " + features + "개, 경로 "
                    + paths.size() + "개). 조용한 skip 은 false-green 입니다.");
        }
        return paths;
    }

    private static Path resolveRepoRoot() {
        Path current = Paths.get("").toAbsolutePath();
        for (int depth = 0; depth < 6 && current != null; depth += 1) {
            if (Files.isRegularFile(current.resolve("config/modules/core.json"))) {
                return current;
            }
            current = current.getParent();
        }
        fail("게이트 무결성 파손: config/modules/core.json 을 찾을 수 없습니다 (workingDir="
                + Paths.get("").toAbsolutePath() + "). 조용한 skip 은 false-green 입니다.");
        throw new IllegalStateException("unreachable");
    }

    // ---- 유틸 ----------------------------------------------------------------------

    private String readSeedSql(String resource) throws IOException {
        try (InputStream stream = getClass().getResourceAsStream(resource)) {
            if (stream == null) {
                return fail("부트스트랩 시드 파일이 classpath 에 없습니다: " + resource
                        + " — 파일 삭제/개명은 생성 base 의 day-1 관리자 잠금을 되살립니다.");
            }
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    /** 시드가 건드릴 수 있는 모든 테이블의 행 수 스냅샷 — no-op/멱등 판정의 기준. */
    private Map<String, Long> snapshotSeedTargets(Statement statement) throws SQLException {
        Map<String, Long> counts = new LinkedHashMap<>();
        for (String table : List.of(
                "tb_authrt_info", "tb_authrt_user_map", "tb_authrt_grnt_map", "tb_authrt_chg_hstry",
                "tb_user_info", "tb_com_clsf_cd", "tb_menu_info")) {
            counts.put(table, singleLong(statement, "SELECT count(*) FROM " + table));
        }
        return counts;
    }

    private long singleLong(Statement statement, String sql) throws SQLException {
        try (ResultSet result = statement.executeQuery(sql)) {
            assertThat(result.next()).isTrue();
            return result.getLong(1);
        }
    }

    private List<String> stringColumn(Statement statement, String sql) throws SQLException {
        List<String> values = new ArrayList<>();
        try (ResultSet result = statement.executeQuery(sql)) {
            while (result.next()) {
                values.add(result.getString(1));
            }
        }
        return values;
    }
}
