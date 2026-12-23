package nuri.api.harness;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.fail;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertFalse;

/**
 * 🛡️ 배포 형상 안전성 린터 — "운영 배포가 조용히 개발 기본값으로 굳는 것" 을 차단한다.
 *
 * <p>[근거] 2026-08-01 Wave 0 감사에서 <b>잘 작성된 {@code application-prod.yml} 을 배포 경로가 한 번도
 * 쓰지 않는다</b>는 것이 저장소 최대 단일 위험으로 판정됐다. {@code docker-compose.yml} 에
 * {@code SPRING_PROFILES_ACTIVE} 주입 지점이 아예 없어 컨테이너가 항상 base 프로파일로 기동했고, 그 결과
 * ① 약한 dev 기본값(JWT_SECRET·algorithmKey)이 그대로 살아 있었고 ② base actuator 가 {@code env,beans} 를
 * 노출하며 {@code health.show-details: always} 였다(=/actuator/health 는 whitelist 라 <b>미인증 접근 가능</b>).
 * 같은 감사에서 {@code application-prod.yml} 에 {@code jdbc-url} 이 없어 <b>prod 프로파일은 애초에 기동조차
 * 불가능</b>했다는 사실도 실측됐다. 이 게이트는 그 4건의 봉합을 기계로 못박는다.
 *
 * <p>[규칙] 아래 중 하나라도 어기면 위반이다.
 * <ol>
 *   <li>base {@code application.yml} 의 {@code management.endpoints.web.exposure.include} 에
 *       {@code env}/{@code beans}/{@code *} 가 있으면 위반(자격증명·마스터키 노출면).</li>
 *   <li>base {@code application.yml} 의 {@code management.endpoint.health.show-details} 가
 *       {@code always} 면 위반(익명 접근 경로에서 컴포넌트 상세 노출). prod yml 은 재선언한 경우에만 동일 검사.</li>
 *   <li>base {@code docker-compose.yml} 이 {@code SPRING_PROFILES_ACTIVE} 주입 지점을 잃거나 특정 프로파일로
 *       하드코딩되면 위반(주입 지점 소멸 = 회귀 원복, 하드코딩 = CI e2e·ZAP·로컬 개발 전멸).</li>
 *   <li>{@code docker-compose.prod.yml} 이 없거나 {@code SPRING_PROFILES_ACTIVE: prod} 를 지정하지 않으면 위반.</li>
 *   <li>{@code docker-compose.prod.yml} 이 {@code SPRING_APPLICATION_JSON} 을 재정의하지 않으면 위반 —
 *       base 의 JSON 이 datasource 를 개발 DB 로 못 박고 있고 SAJ 는 OS 환경변수·prod yml 보다 <b>상위</b>라,
 *       교체하지 않으면 운영 DB 설정이 조용히 무시된다.</li>
 *   <li>{@code application.yml}/{@code application-prod.yml} 의 {@code spring.datasource} 에 {@code url}
 *       키가 없으면 위반(기동 차단 결함).</li>
 *   <li>base {@code application.yml} 에 {@code spring.datasource.hikari.connection-timeout} 이 없거나 상한
 *       ({@value #MAX_CONNECTION_TIMEOUT_MS}ms)을 넘으면 위반.</li>
 *   <li>Boot 가 조용히 무시하는 평평한 {@code spring.datasource.{jdbc-url,connection-timeout,...}} 키가 재유입되거나,
 *       hikari 최대/최소 풀 크기·pool-name 이 누락·역전·과대 설정되거나, main 에 수동 DataSource 빈이 생기면 위반.</li>
 * </ol>
 *
 * <p><b>수량 하한 동결은 의도적으로 만들지 않는다</b> — 풀 크기 등 "N 이상" 동결은 항목 교체로 우회되고
 * 정당한 부채 상환까지 막는 안티패턴으로 기각됐다(AGENTS.md Evidence guardrails H2). 여기서 다루는 수치는 <b>상한</b>(timeout)뿐이다.
 *
 * <p>Spring 컨텍스트를 띄우지 않는 순수 정적 텍스트 스캔. 경로 해석은 IdentityAxisLinterTest 의
 * {@code resolveRepoRoot()}(settings.gradle 탐색) 관행을 재사용한다.
 */
@Tag("governance-harness")
class ConfigSafetyLinterTest {

    private static final Logger log = LoggerFactory.getLogger(ConfigSafetyLinterTest.class);

    // ---- 감사 대상 파일 (하나라도 없으면 게이트 파손 → 즉시 실패) ----------------------
    private static final String COMPOSE_BASE = "docker-compose.yml";
    private static final String COMPOSE_PROD = "docker-compose.prod.yml";
    private static final String COMPOSE_OBSERVABILITY = "docker-compose.observability.yml";
    private static final String API_DOCKERFILE = "api-server/Dockerfile";
    private static final String ASYNC_CONFIG =
            "foundation/src/main/java/nuri/foundation/core/config/AsyncConfig.java";
    private static final String APP_YML = "api-server/src/main/resources/application.yml";
    private static final String APP_PROD_YML = "api-server/src/main/resources/application-prod.yml";
    private static final String APP_TEST_BASE_YML = "api-server/src/test/resources/application.yml";

    // ---- 판정 키 ---------------------------------------------------------------------
    private static final String KEY_ALLOW_BEAN_OVERRIDING = "spring.main.allow-bean-definition-overriding";
    private static final String KEY_ALLOW_CIRCULAR_REFERENCES = "spring.main.allow-circular-references";
    private static final String KEY_EXPOSURE_INCLUDE = "management.endpoints.web.exposure.include";
    private static final String KEY_SHOW_DETAILS = "management.endpoint.health.show-details";
    private static final String KEY_DATASOURCE_URL = "spring.datasource.url";
    private static final String KEY_CONNECTION_TIMEOUT = "spring.datasource.hikari.connection-timeout";
    private static final String KEY_MAX_POOL_SIZE = "spring.datasource.hikari.maximum-pool-size";
    private static final String KEY_MIN_IDLE = "spring.datasource.hikari.minimum-idle";
    private static final String KEY_POOL_NAME = "spring.datasource.hikari.pool-name";
    private static final String KEY_MULTIPART_MAX_FILE_SIZE = "spring.servlet.multipart.max-file-size";
    private static final String KEY_MULTIPART_MAX_REQUEST_SIZE = "spring.servlet.multipart.max-request-size";
    /** Boot DataSourceAutoConfiguration 이 바인딩하지 않는 평평한 키 — 선언해도 조용히 무시된다. */
    private static final Set<String> IGNORED_FLAT_DATASOURCE_KEYS = Set.of(
            "spring.datasource.jdbc-url", "spring.datasource.connection-timeout",
            "spring.datasource.maximum-pool-size", "spring.datasource.minimum-idle",
            "spring.datasource.pool-name", "spring.datasource.leak-detection-threshold");
    /** [W1-12] 관리 포트 분리 여부. 이 키가 선언된 순간 헬스체크 이전·호스트 미노출 두 전제가 함께 요구된다. */
    private static final String KEY_MANAGEMENT_PORT = "management.server.port";

    /** [W0-04 보완] 운영 배포 스크립트. prod 오버레이를 실제로 물고 있어야 위 모든 prod 설정이 적용된다. */
    private static final String DEPLOY_SCRIPT = "scripts/deploy.sh";

    /** actuator 기본 노출에서 영구 배제할 엔드포인트 — env=환경변수 전량(DB 자격증명·ALGORITHM_KEY), beans=빈 그래프. */
    private static final Set<String> FORBIDDEN_ACTUATOR_ENDPOINTS = Set.of("env", "beans", "configprops", "*");

    /** 커넥션 획득 대기 상한(ms). 상한만 검사한다 — 하한 동결은 AGENTS.md Evidence guardrails H2로 기각된 안티패턴. */
    private static final long MAX_CONNECTION_TIMEOUT_MS = 10_000L;
    private static final long MAX_POOL_SIZE = 50L;
    private static final long MAX_MULTIPART_FILE_BYTES = 10L * 1024 * 1024;
    private static final long MAX_MULTIPART_REQUEST_BYTES = 50L * 1024 * 1024;
    private static final long MIN_API_STOP_GRACE_SECONDS = 305L;
    private static final long MIN_DB_STOP_GRACE_SECONDS = 30L;

    // ---- 파싱 정규식 -----------------------------------------------------------------
    /** YAML 매핑 한 줄: 들여쓰기 + 키 + 값. 시퀀스({@code - item})·연속행은 매칭되지 않는다. */
    private static final Pattern YAML_KEY = Pattern.compile("^(\\s*)([A-Za-z0-9_.\\-]+)\\s*:(.*)$");

    /** compose 의 환경변수 라인(주석 제거 후 매칭하므로 문서 본문 언급은 잡히지 않는다). */
    private static final Pattern COMPOSE_PROFILES_ACTIVE =
            Pattern.compile("(?m)^\\s*SPRING_PROFILES_ACTIVE\\s*:(.*)$");
    private static final Pattern COMPOSE_APPLICATION_JSON =
            Pattern.compile("(?m)^\\s*SPRING_APPLICATION_JSON\\s*:(.*)$");

    /** vacuity 방지: compose 파일이 실제로 api 서비스를 정의하고 있는지(구조가 통째로 바뀌면 위 매칭이 무의미). */
    private static final Pattern COMPOSE_API_SERVICE = Pattern.compile("(?m)^\\s+api\\s*:\\s*$");
    private static final Pattern COMPOSE_API_BLOCK = Pattern.compile(
            "(?ms)^  api\\s*:\\s*\\R(.*?)(?=^  [A-Za-z0-9_.-]+\\s*:\\s*$|^volumes\\s*:\\s*$|^networks\\s*:\\s*$|\\z)");
    private static final Pattern COMPOSE_DB_BLOCK = Pattern.compile(
            "(?ms)^  db\\s*:\\s*\\R(.*?)(?=^  [A-Za-z0-9_.-]+\\s*:\\s*$|^volumes\\s*:\\s*$|^networks\\s*:\\s*$|\\z)");
    private static final Pattern COMPOSE_STOP_GRACE_SECONDS = Pattern.compile(
            "(?m)^\\s{4}stop_grace_period\\s*:\\s*\\\"?(\\d+)s\\\"?\\s*$");
    private static final String API_EXEC_ENTRYPOINT =
            "ENTRYPOINT [\"sh\", \"-c\", \"exec java $JAVA_OPTS -jar app.jar\"]";
    private static final String LOG_EXECUTOR_DRAIN_SIGNAL =
            "executor.setTaskTerminationTimeout(60_000);";

    /** {@code ${VAR:default}} 형태에서 default 를 뽑는다(placeholder 를 숫자 파싱 실패로 오판하지 않기 위함). */
    private static final Pattern PLACEHOLDER_DEFAULT = Pattern.compile("^\\$\\{[^:}]*:([^}]*)}$");

    /**
     * [W1-12] compose 헬스체크가 찌르는 {@code /actuator/health} 의 포트. 관리 포트와 일치해야 한다.
     * {@code http://localhost:8080/...} 과 {@code http://localhost:${MANAGEMENT_PORT:-9090}/...} 두 형태를
     * 모두 받는다(후자의 닫는 중괄호를 허용하지 않으면 placeholder 형태가 '재정의 없음' 으로 오판된다).
     */
    private static final Pattern COMPOSE_HEALTHCHECK_ACTUATOR =
            Pattern.compile("https?://[^\\s\"']*?(\\d+)\\}?/actuator/health");

    /** [W1-12] compose 의 호스트 포트 매핑({@code - "9090:9090"} / {@code - 9090:9090}). */
    /**
     * [J-1 · 2026-08-04 → 2026-09-14 GAP-SEC-004] 신뢰 프록시 경계는 <b>두 파일에 걸쳐</b> 성립한다 —
     * {@code docker-compose.yml} 이 Next(frontend) 컨테이너에 준 <b>고정 주소</b>와
     * {@code docker-compose.prod.yml} 의 {@code TRUSTED_PROXIES} 기본값이 정확히 같아야 한다.
     *
     * <p>둘이 갈라지면 <b>양방향 모두 나쁘다</b>: 프록시가 신뢰 목록에서 빠지면 모든 클라이언트 IP 가
     * Next 컨테이너 하나로 수렴해 레이트리밋이 전역 단일 버킷이 되고(가용성),
     * 반대로 목록이 넓어지면 8080 에 직접 접근하는 클라이언트가 자기 XFF 를 위조할 수 있게 된다(무결성).
     *
     * <p>[왜 서브넷 전체가 아닌가 — 2026-09-14 리허설 실측] 종전 기준은 "egov-net 서브넷을 신뢰" 였다.
     * 그러면 <b>도커 게이트웨이(서브넷 .1)도 신뢰</b>된다. 공개 포트로 직접 온 요청은 Docker Desktop·rootless
     * Docker·호스트 루프백 경유에서 출발지가 게이트웨이 주소로 바뀌므로, 격리 운영 오버레이 스택에서
     * api 공개 포트에 {@code X-Forwarded-For} 를 실어 보내자 위조 IP 가 로그인 기록에 남았고
     * <b>로그인 IP 제한도 우회</b>됐다. 신뢰 대상은 프록시 컨테이너의 고정 주소 하나여야 한다.
     */
    private static final Pattern COMPOSE_NET_SUBNET =
            Pattern.compile("(?m)^\\s*-\\s*subnet\\s*:\\s*([0-9./]+)\\s*$");

    /** 동적 할당 구간. 고정 주소가 이 구간 밖에 있어야 다른 컨테이너(스크레이퍼 등)에게 먼저 배정되지 않는다. */
    private static final Pattern COMPOSE_NET_IP_RANGE =
            Pattern.compile("(?m)^\\s*ip_range\\s*:\\s*([0-9./]+)\\s*$");

    /** 게이트웨이. ip_range 를 주면 도커가 게이트웨이를 그 구간 첫 주소로 잡으므로 명시를 요구한다(리허설 실측). */
    private static final Pattern COMPOSE_NET_GATEWAY =
            Pattern.compile("(?m)^\\s*gateway\\s*:\\s*([0-9.]+)\\s*$");

    private static final Pattern COMPOSE_IPV4_ADDRESS =
            Pattern.compile("(?m)^\\s*ipv4_address\\s*:\\s*([0-9.]+)\\s*$");

    private static final Pattern COMPOSE_TRUSTED_PROXIES =
            Pattern.compile("(?m)^\\s*TRUSTED_PROXIES\\s*:\\s*\\$\\{TRUSTED_PROXIES:-([^}]*)}\\s*$");
    private static final Pattern COMPOSE_PROD_MFA_REQUIRE_PROTECTED =
            Pattern.compile("(?m)^\\s*MFA_REQUIRE_PROTECTED\\s*:\\s*\\$\\{MFA_REQUIRE_PROTECTED:-true}\\s*$");

    private static final Pattern COMPOSE_HOST_PORT_MAPPING =
            Pattern.compile("(?m)^\\s*-\\s*\"?(\\d+):(\\d+)\"?\\s*$");

    /**
     * [GAP-SEC-004 · H5] 신뢰 프록시 판정의 red 증명. 저장소 파일이 아니라 합성 compose 로 각 위반 형태가
     * 실제로 잡히는지 본다 — 저장소가 정상일 때는 위 전체 감사가 이 분기를 한 번도 red 로 실행하지 않기 때문이다.
     */
    @Test
    @DisplayName("[GAP-SEC-004] 신뢰 프록시는 Next 고정 주소 하나 — 서브넷 신뢰·주소 누락·ip_range 겹침·게이트웨이·다른 서비스 주소는 red")
    void trustedProxyBoundaryRejectsSpoofableShapes() {
        String base = "services:\n"
                + "  api:\n    image: api\n"
                + "  frontend:\n    image: web\n    networks:\n      egov-net:\n        ipv4_address: 172.28.0.10\n"
                + "networks:\n  egov-net:\n    ipam:\n      config:\n        - subnet: 172.28.0.0/24\n          gateway: 172.28.0.1\n          ip_range: 172.28.0.128/25\n";
        String prod = "services:\n  api:\n    environment:\n      TRUSTED_PROXIES: ${TRUSTED_PROXIES:-172.28.0.10/32}\n";
        org.junit.jupiter.api.Assertions.assertEquals(List.of(), trustedProxyBoundaryViolations(base, prod));

        String address = "        ipv4_address: 172.28.0.10\n";
        Map<String, String[]> cases = new LinkedHashMap<>();
        cases.put("서브넷 전체 신뢰(리허설에서 위조된 형상)", new String[] {base, prod.replace("172.28.0.10/32", "172.28.0.0/24"), "게이트웨이"});
        cases.put("프록시 외 대역 추가", new String[] {base, prod.replace("172.28.0.10/32", "172.28.0.10/32,10.0.0.0/8"), "하나"});
        cases.put("다른 주소 신뢰", new String[] {base, prod.replace("172.28.0.10/32", "172.28.0.11/32"), "하나"});
        cases.put("고정 주소 누락", new String[] {base.replace(address, ""), prod, "고정 주소를 갖지 않습니다"});
        cases.put("주석 속 고정 주소", new String[] {base.replace(address, "        # ipv4_address: 172.28.0.10\n"), prod, "고정 주소를 갖지 않습니다"});
        cases.put("다른 서비스의 고정 주소", new String[] {base.replace(address, "").replace("  api:\n    image: api\n",
                "  api:\n    image: api\n    networks:\n      egov-net:\n        ipv4_address: 172.28.0.10\n"), prod, "고정 주소를 갖지 않습니다"});
        cases.put("동적 구간과 겹침", new String[] {base.replace("172.28.0.128/25", "172.28.0.0/25"), prod, "ip_range"});
        cases.put("ip_range 누락", new String[] {base.replace("          ip_range: 172.28.0.128/25\n", ""), prod, "ip_range"});
        cases.put("게이트웨이를 프록시로 지정", new String[] {base.replace("172.28.0.10\n", "172.28.0.1\n"),
                prod.replace("172.28.0.10/32", "172.28.0.1/32"), "게이트웨이·브로드캐스트"});
        cases.put("서브넷 밖 주소", new String[] {base.replace("172.28.0.10\n", "172.29.0.10\n"),
                prod.replace("172.28.0.10/32", "172.29.0.10/32"), "서브넷 안에 있지 않습니다"});
        cases.put("gateway 명시 누락", new String[] {base.replace("          gateway: 172.28.0.1\n", ""), prod, "gateway 명시"});
        cases.put("명시 게이트웨이를 프록시로 지정", new String[] {base.replace("gateway: 172.28.0.1", "gateway: 172.28.0.10"), prod,
                "게이트웨이·브로드캐스트"});

        for (Map.Entry<String, String[]> entry : cases.entrySet()) {
            List<String> violations = trustedProxyBoundaryViolations(entry.getValue()[0], entry.getValue()[1]);
            org.junit.jupiter.api.Assertions.assertTrue(
                    violations.stream().anyMatch(v -> v.contains(entry.getValue()[2])),
                    entry.getKey() + " 가 잡히지 않았습니다: " + violations);
        }
    }

    /** [H5] 운영 컨테이너 격리의 red 증명. 합성 오버레이로 각 누락·우회 형태가 실제로 잡히는지 본다. */
    @Test
    @DisplayName("운영 api·frontend·edge 는 권한 제거·권한 상승 차단·메모리 상한을 갖고, api 힙은 상한을 따르는 고정 JVM 옵션이다")
    void prodContainerHardeningRejectsMissingIsolation() {
        String hardening = "    mem_limit: ${X_MEM_LIMIT:-512m}\n    cap_drop:\n      - ALL\n    security_opt:\n      - no-new-privileges:true\n";
        String prod = "services:\n"
                + "  db:\n    environment:\n      POSTGRES_USER: u\n"
                + "  api:\n    environment:\n      JAVA_OPTS: \"-XX:InitialRAMPercentage=35 -XX:MaxRAMPercentage=70\"\n" + hardening
                + "  frontend:\n    environment:\n      UI_DENSITY:\n" + hardening
                + "  edge:\n    image: nginx\n" + hardening.replace("    cap_drop:\n      - ALL\n", "    cap_drop: [ALL]\n");
        org.junit.jupiter.api.Assertions.assertEquals(List.of(), prodContainerHardeningViolations(prod));

        Map<String, String[]> cases = new LinkedHashMap<>();
        cases.put("edge 권한 유지", new String[] {prod.replace("    cap_drop: [ALL]\n", ""), "edge: cap_drop"});
        cases.put("frontend 권한 상승 허용", new String[] {prod.replaceFirst(
                "(?s)(  frontend:.*?)      - no-new-privileges:true\n", "$1      - seccomp:unconfined\n"), "frontend: security_opt"});
        cases.put("api 메모리 상한 없음", new String[] {prod.replaceFirst("(?s)(  api:.*?)    mem_limit: [^\n]+\n", "$1"), "api: mem_limit"});
        cases.put("api 고정 힙", new String[] {prod.replace("-XX:InitialRAMPercentage=35 -XX:MaxRAMPercentage=70", "-Xms512m -Xmx512m"),
                "MaxRAMPercentage"});
        cases.put("호스트 환경의 JVM 옵션", new String[] {prod.replace(
                "\"-XX:InitialRAMPercentage=35 -XX:MaxRAMPercentage=70\"", "${API_JAVA_OPTS:--XX:MaxRAMPercentage=70}"), "호스트 환경"});
        cases.put("JVM 옵션 누락", new String[] {prod.replaceFirst("      JAVA_OPTS: [^\n]+\n", "      SPRING_PROFILES_ACTIVE: prod\n"),
                "JAVA_OPTS 가 없습니다"});
        cases.put("서비스 블록 누락", new String[] {prod.replaceFirst("(?s)  edge:.*", ""), "edge 서비스 블록"});

        for (Map.Entry<String, String[]> entry : cases.entrySet()) {
            List<String> violations = prodContainerHardeningViolations(entry.getValue()[0]);
            org.junit.jupiter.api.Assertions.assertTrue(
                    violations.stream().anyMatch(v -> v.contains(entry.getValue()[1])),
                    entry.getKey() + " 가 잡히지 않았습니다: " + violations);
        }
    }

    @Test
    @DisplayName("🛡️ 배포 형상 안전성 — prod 오버레이 존재·actuator 노출면·prod 기동가능성 회귀 차단 (Wave 0)")
    void auditDeploymentConfigSafety() throws IOException {
        Path root = resolveRepoRoot();

        // ── vacuity ①: 감사 대상 파일 전부 존재해야 한다. 하나라도 없으면 조용한 통과가 아니라 실패.
        Path composeBase = requireFile(root, COMPOSE_BASE);
        Path composeProd = requireFile(root, COMPOSE_PROD);
        Path apiDockerfile = requireFile(root, API_DOCKERFILE);
        Path asyncConfig = requireFile(root, ASYNC_CONFIG);
        Path appYml = requireFile(root, APP_YML);
        Path appProdYml = requireFile(root, APP_PROD_YML);

        Map<String, String> base = flattenYaml(appYml);
        Map<String, String> prod = flattenYaml(appProdYml);
        String composeBaseSrc = stripComments(HarnessSourceIndex.read(composeBase));
        String composeProdSrc = stripComments(HarnessSourceIndex.read(composeProd));
        String apiDockerfileSrc = stripComments(HarnessSourceIndex.read(apiDockerfile));
        String asyncConfigSrc = stripComments(HarnessSourceIndex.read(asyncConfig));

        // ── vacuity ②: 파싱이 조용히 붕괴하면 아래 검사가 전부 vacuous 통과가 된다.
        //    실측(2026-08-01): application.yml 147 키 / application-prod.yml 62 키.
        if (base.size() < 80 || prod.size() < 30) {
            fail("게이트 무결성 파손: YAML 파싱 결과가 하한 미만입니다 (application.yml=" + base.size()
                    + "/80, application-prod.yml=" + prod.size() + "/30) — 파일 구조·파서 파손 의심 (workingDir="
                    + Paths.get("").toAbsolutePath() + ").");
        }
        if (!COMPOSE_API_SERVICE.matcher(composeBaseSrc).find()
                || !COMPOSE_API_SERVICE.matcher(composeProdSrc).find()) {
            fail("게이트 무결성 파손: compose 파일에서 'api' 서비스 정의를 찾지 못했습니다 — 서비스명 변경/구조 개편 시"
                    + " 이 린터의 환경변수 검사가 통째로 vacuous 해집니다. 린터를 함께 갱신하십시오.");
        }

        List<String> violations = new ArrayList<>();

        // ── 1·2) actuator 노출면 (base 는 필수 선언, prod 는 재선언한 경우에만 값 검사)
        auditActuatorExposure("application.yml", base, true, violations);
        auditActuatorExposure("application-prod.yml", prod, false, violations);

        // ── 3) base compose: 프로파일 주입 지점 존재 + 하드코딩 금지
        auditBaseProfileInjection(composeBaseSrc, violations);
        auditTrustedProxyBoundary(composeBaseSrc, composeProdSrc, violations);

        // ── 4·5) prod 오버레이: 프로파일 prod 고정 + SPRING_APPLICATION_JSON 재정의
        auditProdOverlay(composeProdSrc, violations);

        // ── 6) datasource url (Boot 표준 바인딩 — 없으면 기동 불가)
        auditDatasourceUrl("application.yml", base, violations);
        auditDatasourceUrl("application-prod.yml", prod, violations);

        // ── 7) hikari connection-timeout 상한
        auditConnectionTimeout(base, violations);
        auditEffectiveHikariKeys(base, prod, violations);
        auditNoManualDataSourceBean(root, violations);
        auditMultipartLimits(base, prod, violations);

        // ── 8) [W1-12] 관리 포트 분리 형상의 두 전제 (헬스체크 이전 · 호스트 미노출)
        auditManagementPortSeparation(prod, composeProdSrc, composeBaseSrc, violations);
        Path composeObsPath = root.resolve(COMPOSE_OBSERVABILITY);
        if (!ReusableHarnessProfile.current().projected()) {
            String composeObsSrc = stripComments(HarnessSourceIndex.read(requireFile(root, COMPOSE_OBSERVABILITY)));
            violations.addAll(observabilityManagementIsolationViolations(composeBaseSrc, composeObsSrc));
        } else if (Files.isRegularFile(composeObsPath)) {
            String composeObsSrc = stripComments(HarnessSourceIndex.read(composeObsPath));
            violations.addAll(observabilityManagementIsolationViolations(composeBaseSrc, composeObsSrc));
        }

        // ── 9) [W0-04 보완] 배포 스크립트가 prod 오버레이를 물고 있는가
        auditDeployScriptUsesProdOverlay(root, violations);

        // ── 10) [2026-09-02] 번들 DB 의 운영 노출면
        auditBundledDatabaseExposure(composeBaseSrc, composeProdSrc, violations);

        // ── 11) [2026-09-02] 첨부 named volume 지속성과 최초 전환 fail-closed
        auditAttachmentStorageTransition(root, composeBaseSrc, violations);

        // ── 12) accepted 비동기 작업이 컨테이너 재기동 중 강제 종료되지 않는가
        auditApiShutdownDrain(composeBaseSrc, apiDockerfileSrc, asyncConfigSrc, violations);

        // ── 13) [2026-10-21] 운영 컨테이너 격리 — 권한 제거·권한 상승 차단·메모리 상한과 그 상한을 따르는 api 힙
        violations.addAll(prodContainerHardeningViolations(composeProdSrc));

        // ── 14) [ADR-0054] 운영 보호계정 MFA 기본 강제와 배포 사전 키링 검증
        Path deployScriptPath = root.resolve(DEPLOY_SCRIPT);
        if (Files.isRegularFile(deployScriptPath)) {
            String deployStripped = stripComments(HarnessSourceIndex.read(deployScriptPath));
            violations.addAll(prodMfaProtectionViolations(composeProdSrc, deployStripped, prod));
            violations.addAll(rrnoKeyringDeployPreflightViolations(deployStripped));
            violations.addAll(prodJwtAsymmetricBoundaryViolations(composeProdSrc, deployStripped));
        }

        // ── 15) [2026-11-12 Wave 2] 중복 빈 덮어쓰기·순환 참조 조용한 허용 차단 — 운영 base·기본 test base 모두 명시 false,
        //        모든 main 프로파일 yml(application-*.yml)의 true 재허용 금지
        Path appTestBaseYml = requireFile(root, APP_TEST_BASE_YML);
        Map<String, Map<String, String>> profileYamls = new LinkedHashMap<>();
        try (var overlayStream = Files.newDirectoryStream(
                root.resolve("api-server/src/main/resources"), "application-*.yml")) {
            List<Path> sortedOverlays = new ArrayList<>();
            overlayStream.forEach(sortedOverlays::add);
            sortedOverlays.sort(java.util.Comparator.comparing(p -> p.getFileName().toString()));
            for (Path overlayPath : sortedOverlays) {
                profileYamls.put(overlayPath.getFileName().toString(), flattenYaml(overlayPath));
            }
        }
        violations.addAll(beanDefinitionOverridingViolations(base, flattenYaml(appTestBaseYml), profileYamls));
        violations.addAll(prodErrorAndInfoExposureViolations(base, prod));

        if (!violations.isEmpty()) {
            StringBuilder sb = new StringBuilder();
            sb.append("\n========================================================================\n");
            sb.append("🛡️ [CONFIG SAFETY LINTER] 배포 형상 회귀가 감지되었습니다! (Wave 0 봉합 원복)\n");
            sb.append("========================================================================\n");
            for (String v : violations) {
                sb.append("❌ ").append(v).append("\n");
            }
            sb.append("\n💡 이 게이트가 지키는 것: 운영 배포가 개발 기본값(약한 시크릿·넓은 actuator 노출면·개발 DB)으로\n");
            sb.append("   조용히 굳는 경로. 설정을 되돌리기 전에 'prod 프로파일이 실제로 적용되는가' 를 먼저 자문하십시오.\n");
            sb.append("   참조: docker-compose.prod.yml 머리주석 · application-prod.yml 의 datasource 주석.\n");
            fail(sb.toString());
        }

        log.info("✅ 배포 형상 안전성 OK — prod 오버레이 존재(프로파일 prod + SAJ 재정의), actuator 노출면 {}종 배제, "
                        + "datasource url 양쪽 선언, hikari.connection-timeout ≤ {}ms.",
                FORBIDDEN_ACTUATOR_ENDPOINTS.size(), MAX_CONNECTION_TIMEOUT_MS);
    }

    // ---- 개별 검사 -------------------------------------------------------------------

    /** base compose 의 db 서비스가 커밋해 둔 개발 비밀번호. 이 값이 운영까지 새는지를 본다. */
    private static final Pattern COMPOSE_DB_SERVICE = Pattern.compile("(?m)^\\s+db\\s*:\\s*$");

    /** 모든 인터페이스(0.0.0.0)에 5432 를 공개하는 형태. 호스트 IP 접두가 없으면 여기 걸린다. */
    private static final Pattern DB_PORT_PUBLISHED_ON_ALL_INTERFACES =
            Pattern.compile("(?m)^\\s*-\\s*\"?\\d+:5432\"?\\s*$");

    /** 루프백 한정 공개. `127.0.0.1:5432:5432` 형태. */
    private static final Pattern DB_PORT_PUBLISHED_ON_LOOPBACK =
            Pattern.compile("(?m)^\\s*-\\s*\"?(127\\.0\\.0\\.1|localhost):\\d+:5432\"?\\s*$");

    /** prod 오버레이가 번들 DB 자격을 환경변수로 덮어쓰는가. */
    private static final Pattern PROD_DB_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*POSTGRES_PASSWORD\\s*:\\s*\\$\\{[A-Z_]+:\\?");

    /** DB healthcheck가 prod 오버레이 이후의 실효 사용자·DB명을 컨테이너 환경에서 읽는가. */
    private static final Pattern DB_HEALTHCHECK_USES_CONTAINER_ENV = Pattern.compile(
            "(?m)^\\s*test\\s*:.*pg_isready.*\\$\\$\\{POSTGRES_USER\\}.*\\$\\$\\{POSTGRES_DB\\}.*$");

    /** Oracle 생성물의 같은 판정. 앱 비밀번호와 SYS 비밀번호를 따로 필수로 받는다. */
    private static final Pattern ORACLE_PORT_PUBLISHED_ON_ALL_INTERFACES =
            Pattern.compile("(?m)^\\s*-\\s*\"?\\d+:1521\"?\\s*$");
    private static final Pattern ORACLE_PORT_PUBLISHED_ON_LOOPBACK =
            Pattern.compile("(?m)^\\s*-\\s*\"?(127\\.0\\.0\\.1|localhost):\\d+:1521\"?\\s*$");
    private static final Pattern PROD_ORACLE_APP_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*APP_USER_PASSWORD\\s*:\\s*\\$\\{DB_PASSWORD:\\?");
    private static final Pattern PROD_ORACLE_ADMIN_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*ORACLE_PASSWORD\\s*:\\s*\\$\\{DB_ADMIN_PASSWORD:\\?");
    private static final Pattern ORACLE_HEALTHCHECK = Pattern.compile("(?m)^\\s*test\\s*:.*healthcheck\\.sh.*$");

    /** MySQL·MariaDB 생성물의 같은 판정. 두 이미지 모두 3306 이고, 앱 비밀번호와 root 비밀번호를 따로 필수로 받는다. */
    private static final Pattern INNODB_PORT_PUBLISHED_ON_ALL_INTERFACES =
            Pattern.compile("(?m)^\\s*-\\s*\"?\\d+:3306\"?\\s*$");
    private static final Pattern INNODB_PORT_PUBLISHED_ON_LOOPBACK =
            Pattern.compile("(?m)^\\s*-\\s*\"?(127\\.0\\.0\\.1|localhost):\\d+:3306\"?\\s*$");
    private static final Pattern PROD_MARIADB_APP_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*MARIADB_PASSWORD\\s*:\\s*\\$\\{DB_PASSWORD:\\?");
    private static final Pattern PROD_MARIADB_ADMIN_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*MARIADB_ROOT_PASSWORD\\s*:\\s*\\$\\{DB_ADMIN_PASSWORD:\\?");
    private static final Pattern PROD_MYSQL_APP_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*MYSQL_PASSWORD\\s*:\\s*\\$\\{DB_PASSWORD:\\?");
    private static final Pattern PROD_MYSQL_ADMIN_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*MYSQL_ROOT_PASSWORD\\s*:\\s*\\$\\{DB_ADMIN_PASSWORD:\\?");
    /** 이미지의 점검 스크립트가 접속까지 본다. 계정은 이미지가 초기화 때 만든 점검용이라 운영 자격을 바꿔도 동작한다. */
    private static final Pattern MARIADB_HEALTHCHECK = Pattern.compile("(?m)^\\s*test\\s*:.*healthcheck\\.sh.*--connect.*$");
    /** TCP 로 묻는다 — 초기화 중의 임시 서버는 TCP 를 열지 않는다. ping 은 자격 없이도 서버가 답하면 성공이다. */
    private static final Pattern MYSQL_HEALTHCHECK = Pattern.compile("(?m)^\\s*test\\s*:.*mysqladmin ping -h 127\\.0\\.0\\.1.*$");

    /**
     * SQL Server 생성물의 같은 판정. 앱·sa 비밀번호를 따로 필수로 받고, 운영에 쓸 수 없는 Developer 에디션을 넘기지 않게 에디션도 필수로 받는다.
     * 이미지가 앱 DB·계정을 만들지 않아 healthcheck 가 sa 로 만들므로 컨테이너의 실효 sa 비밀번호를 따라야 운영 자격에서도 동작한다.
     */
    private static final Pattern MSSQL_PORT_PUBLISHED_ON_ALL_INTERFACES =
            Pattern.compile("(?m)^\\s*-\\s*\"?\\d+:1433\"?\\s*$");
    private static final Pattern MSSQL_PORT_PUBLISHED_ON_LOOPBACK =
            Pattern.compile("(?m)^\\s*-\\s*\"?(127\\.0\\.0\\.1|localhost):\\d+:1433\"?\\s*$");
    private static final Pattern PROD_MSSQL_APP_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*APP_DB_PASSWORD\\s*:\\s*\\$\\{DB_PASSWORD:\\?");
    private static final Pattern PROD_MSSQL_ADMIN_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*MSSQL_SA_PASSWORD\\s*:\\s*\\$\\{DB_ADMIN_PASSWORD:\\?");
    private static final Pattern PROD_MSSQL_EDITION_OVERRIDE =
            Pattern.compile("(?m)^\\s*MSSQL_PID\\s*:\\s*\\$\\{MSSQL_PID:\\?");
    private static final Pattern MSSQL_HEALTHCHECK = Pattern.compile("(?m)^\\s*test\\s*:.*SQLCMDPASSWORD=\\\\\"\\$\\$\\{MSSQL_SA_PASSWORD\\}\\\\\".*sqlcmd.*$");

    /**
     * CUBRID 생성물의 같은 판정. 브로커 포트는 33000 이다. 이미지가 앱 계정을 만들지 않고 dba 를 비밀번호 없이 두어 healthcheck 가 앱 계정을 만들고
     * dba 에 관리자 비밀번호를 건다 — 앱·dba 비밀번호를 따로 필수로 받고, 준비 판정은 컨테이너의 실효 앱 자격으로 한 접속이라 운영 자격에서도 동작한다.
     */
    private static final Pattern CUBRID_PORT_PUBLISHED_ON_ALL_INTERFACES =
            Pattern.compile("(?m)^\\s*-\\s*\"?\\d+:33000\"?\\s*$");
    private static final Pattern CUBRID_PORT_PUBLISHED_ON_LOOPBACK =
            Pattern.compile("(?m)^\\s*-\\s*\"?(127\\.0\\.0\\.1|localhost):\\d+:33000\"?\\s*$");
    private static final Pattern PROD_CUBRID_APP_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*APP_DB_PASSWORD\\s*:\\s*\\$\\{DB_PASSWORD:\\?");
    private static final Pattern PROD_CUBRID_DBA_PASSWORD_OVERRIDE =
            Pattern.compile("(?m)^\\s*DBA_PASSWORD\\s*:\\s*\\$\\{DB_ADMIN_PASSWORD:\\?");
    private static final Pattern CUBRID_HEALTHCHECK = Pattern.compile("(?m)^\\s*test\\s*:.*\\$\\$\\{DBA_PASSWORD\\}"
            + ".*csql -u \\\\\"\\$\\$\\{APP_DB_USER\\}\\\\\" -p \\\\\"\\$\\$\\{APP_DB_PASSWORD\\}\\\\\" .*$");

    /** 투영한 생성물의 벤더. 벤더 값은 잠금이 정하고 생성물 거버넌스가 결속한다. 원본은 PostgreSQL 이다. */
    private static final String BUNDLED_DB_VENDOR = ReusableHarnessProfile.vendorProjectionValue("vendor", "postgresql");

    /*
     * 번들 DB 의 벤더별 판정. 지키는 것은 같다: 포트는 루프백만, 운영 비밀번호는 필수 환경변수, healthcheck 는 운영 자격에서도 동작한다.
     * 기준선이 이 상수들의 우변을 해시하므로 record 로 묶지 않는다. 묶으면 매핑을 비워도 기준선이 그대로다.
     * 표에 없는 벤더로 투영하면 판정을 고르지 못한 것 자체가 위반이다 — 새 벤더는 여기에 판정을 더해야 생성물 하네스가 통과한다.
     */
    private static final Map<String, String> BUNDLED_DB_PORT = Map.of(
            "postgresql", "5432", "oracle", "1521", "mariadb", "3306", "mysql", "3306", "mssql", "1433", "cubrid", "33000");
    private static final Map<String, Pattern> BUNDLED_DB_ALL_INTERFACES = Map.of(
            "postgresql", DB_PORT_PUBLISHED_ON_ALL_INTERFACES, "oracle", ORACLE_PORT_PUBLISHED_ON_ALL_INTERFACES,
            "mariadb", INNODB_PORT_PUBLISHED_ON_ALL_INTERFACES, "mysql", INNODB_PORT_PUBLISHED_ON_ALL_INTERFACES,
            "mssql", MSSQL_PORT_PUBLISHED_ON_ALL_INTERFACES, "cubrid", CUBRID_PORT_PUBLISHED_ON_ALL_INTERFACES);
    private static final Map<String, Pattern> BUNDLED_DB_LOOPBACK = Map.of(
            "postgresql", DB_PORT_PUBLISHED_ON_LOOPBACK, "oracle", ORACLE_PORT_PUBLISHED_ON_LOOPBACK,
            "mariadb", INNODB_PORT_PUBLISHED_ON_LOOPBACK, "mysql", INNODB_PORT_PUBLISHED_ON_LOOPBACK,
            "mssql", MSSQL_PORT_PUBLISHED_ON_LOOPBACK, "cubrid", CUBRID_PORT_PUBLISHED_ON_LOOPBACK);
    private static final Map<String, Map<String, Pattern>> BUNDLED_DB_PASSWORD_OVERRIDES = Map.of(
            "postgresql", Map.of("POSTGRES_PASSWORD", PROD_DB_PASSWORD_OVERRIDE),
            "oracle", Map.of("APP_USER_PASSWORD", PROD_ORACLE_APP_PASSWORD_OVERRIDE, "ORACLE_PASSWORD", PROD_ORACLE_ADMIN_PASSWORD_OVERRIDE),
            "mariadb", Map.of("MARIADB_PASSWORD", PROD_MARIADB_APP_PASSWORD_OVERRIDE, "MARIADB_ROOT_PASSWORD", PROD_MARIADB_ADMIN_PASSWORD_OVERRIDE),
            "mysql", Map.of("MYSQL_PASSWORD", PROD_MYSQL_APP_PASSWORD_OVERRIDE, "MYSQL_ROOT_PASSWORD", PROD_MYSQL_ADMIN_PASSWORD_OVERRIDE),
            "mssql", Map.of("APP_DB_PASSWORD", PROD_MSSQL_APP_PASSWORD_OVERRIDE, "MSSQL_SA_PASSWORD", PROD_MSSQL_ADMIN_PASSWORD_OVERRIDE,
                    "MSSQL_PID", PROD_MSSQL_EDITION_OVERRIDE),
            "cubrid", Map.of("APP_DB_PASSWORD", PROD_CUBRID_APP_PASSWORD_OVERRIDE, "DBA_PASSWORD", PROD_CUBRID_DBA_PASSWORD_OVERRIDE));
    private static final Map<String, Pattern> BUNDLED_DB_HEALTHCHECK = Map.of(
            "postgresql", DB_HEALTHCHECK_USES_CONTAINER_ENV, "oracle", ORACLE_HEALTHCHECK,
            "mariadb", MARIADB_HEALTHCHECK, "mysql", MYSQL_HEALTHCHECK, "mssql", MSSQL_HEALTHCHECK, "cubrid", CUBRID_HEALTHCHECK);
    /** 배포 스크립트가 받는 번들 DB 주소. MySQL 계열은 접속 인자(세션 시간대·연결 콜레이션)까지 같은 주소만 받고, 셸 문법이 되지 않게 큰따옴표로 감싼다. */
    private static final Map<String, String> BUNDLED_DB_DEPLOY_URL_CASE = Map.of(
            "postgresql", "jdbc:postgresql://db:5432/egovdb|jdbc:postgresql://db:5432/egovdb\\?*)",
            "oracle", "jdbc:oracle:thin:@//db:1521/FREEPDB1)",
            "mariadb", "\"jdbc:mariadb://db:3306/egovdb?sessionVariables=time_zone='+09:00'&connectionCollation=utf8mb4_nopad_bin\")",
            "mysql", "\"jdbc:mysql://db:3306/egovdb?sessionVariables=time_zone='%2B09:00',innodb_lock_wait_timeout=5&connectionCollation=utf8mb4_0900_bin\")",
            "mssql", "\"jdbc:sqlserver://db:1433;databaseName=egovdb;encrypt=false;lockTimeout=5000\")",
            "cubrid", "\"jdbc:cubrid:db:33000:egovdb:::?charset=utf-8\")");

    /** 첨부 실물이 컨테이너 쓰기 계층으로 되돌아가지 않도록 고정하는 api mount. */
    private static final Pattern ATTACHMENT_STORAGE_MOUNT = Pattern.compile(
            "(?m)^\\s*-\\s*attachment_storage:/app/storage\\s*$");

    /**
     * 번들 PostgreSQL 이 운영 배포에서 <b>개발 형상 그대로</b> 뜨는 경로를 막는다.
     *
     * <p>[왜 필요한가 — 2026-09-02 실측] {@code scripts/deploy.sh} 는
     * {@code -f docker-compose.yml -f docker-compose.prod.yml} 로 올린다. 즉 <b>base 의 db 서비스가
     * 운영에서도 뜬다</b>. 그런데 종전 오버레이에는 db 블록이 아예 없어서 두 가지가 그대로 새고 있었다.
     * <ul>
     *   <li>{@code POSTGRES_PASSWORD: egov123} — 저장소에 커밋된 값이 운영 DB 비밀번호가 된다.
     *       api 쪽만 {@code DB_PASSWORD} 를 fail-fast 로 요구해 "주입했다"는 착각이 들기 쉬웠다.</li>
     *   <li>{@code ports: "5432:5432"} — 0.0.0.0 바인딩이라 운영 호스트의 모든 인터페이스에 열린다.</li>
     * </ul>
     *
     * <p><b>포트는 오버레이로 닫을 수 없다.</b> compose 는 {@code ports} 를 리스트로 보고 병합 시
     * <b>이어붙이므로</b>, 오버레이에서 비워도 base 의 공개가 남는다. 그래서 base 자체가 루프백
     * 한정이어야 하고, 이 검사도 base 를 본다. 반대로 {@code environment} 는 맵이라 오버레이가 이긴다.
     *
     * <p>판정 불가는 통과가 아니라 위반이다 — db 서비스 정의를 찾지 못하면 이 검사 전체가
     * vacuous 해지므로 그 사실 자체를 실패로 올린다.
     */
    private void auditBundledDatabaseExposure(String composeBaseSrc, String composeProdSrc,
                                              List<String> violations) {
        auditBundledDatabaseExposure(BUNDLED_DB_VENDOR, composeBaseSrc, composeProdSrc, violations);
    }

    /** 벤더를 받아 판정한다. 원본은 PostgreSQL 만 보므로 다른 벤더의 판정은 투영 모양의 fixture 로 따로 증명한다. */
    static void auditBundledDatabaseExposure(String vendor, String composeBaseSrc, String composeProdSrc,
                                             List<String> violations) {
        if (!COMPOSE_DB_SERVICE.matcher(composeBaseSrc).find()) {
            violations.add("docker-compose.yml: 'db' 서비스 정의를 찾지 못했습니다 — 번들 DB 노출면 검사가"
                    + " vacuous 해집니다. 서비스명을 바꿨다면 이 린터를 함께 갱신하십시오.");
            return;
        }
        if (!BUNDLED_DB_PORT.containsKey(vendor)) {
            violations.add("번들 DB 판정이 없는 벤더(" + vendor + ")로 투영했습니다 — 포트·운영 비밀번호·healthcheck 를 판정하지 못하면"
                    + " 이 게이트가 무의미해집니다. ConfigSafetyLinterTest 의 BUNDLED_DB_* 표에 그 벤더의 판정을 더하십시오.");
            return;
        }

        String port = BUNDLED_DB_PORT.get(vendor);
        if (BUNDLED_DB_ALL_INTERFACES.get(vendor).matcher(composeBaseSrc).find()) {
            violations.add("docker-compose.yml: db 의 " + port + " 가 모든 인터페이스(0.0.0.0)에 공개돼 있습니다."
                    + " deploy.sh 가 base 를 함께 올리므로 이 공개는 운영 호스트에 그대로 적용됩니다."
                    + " '127.0.0.1:" + port + ":" + port + "' 로 좁히십시오 — 컨테이너 간 통신은 egov-net 을 쓰므로 영향이 없습니다."
                    + " (오버레이로는 닫을 수 없습니다: compose 는 ports 리스트를 이어붙입니다.)");
        } else if (!BUNDLED_DB_LOOPBACK.get(vendor).matcher(composeBaseSrc).find()) {
            violations.add("docker-compose.yml: db 의 " + port + " 공개 형태를 판정할 수 없습니다 —"
                    + " 루프백 한정('127.0.0.1:" + port + ":" + port + "')이거나 공개가 아예 없어야 합니다."
                    + " 판정 불가를 통과로 넘기면 이 게이트가 무의미해집니다.");
        }

        BUNDLED_DB_PASSWORD_OVERRIDES.get(vendor).forEach((variable, override) -> {
            if (!override.matcher(composeProdSrc).find()) {
                violations.add("docker-compose.prod.yml: 번들 db 의 " + variable + " 를 필수 환경변수로"
                        + " 재정의하지 않았습니다 — base 에 커밋된 개발 비밀번호가 운영 DB 자격이 됩니다."
                        + " db 블록에 필수 환경변수로 두십시오(deploy.sh 가 필수로 검증하는 변수입니다).");
            }
        });

        if (!BUNDLED_DB_HEALTHCHECK.get(vendor).matcher(composeBaseSrc).find()) {
            violations.add("docker-compose.yml: db healthcheck가 운영 자격을 따르지 않습니다 — prod 오버레이가"
                    + " 사용자를 바꾸면 존재하지 않는 개발 역할을 검사해 DB가 영구 unhealthy가 됩니다."
                    + " Compose 이스케이프 '$${...}'로 실효 값을 전달하십시오.");
        }
    }

    /**
     * 첨부 저장소가 재배포 때 소실되지 않고, writable layer에서 named volume으로 처음 넘어갈 때
     * 기존 컨테이너를 검증 없이 제거하지 않는지 확인한다.
     */
    private void auditAttachmentStorageTransition(Path root, String composeBaseSrc,
                                                   List<String> violations) throws IOException {
        if (!ATTACHMENT_STORAGE_MOUNT.matcher(composeBaseSrc).find()) {
            violations.add("docker-compose.yml: api의 attachment_storage:/app/storage mount가 없습니다 —"
                    + " 첨부 실물이 컨테이너 쓰기 계층에 쌓여 평범한 재배포에도 소실됩니다.");
        }

        Path script = root.resolve(DEPLOY_SCRIPT);
        if (!Files.isRegularFile(script)) {
            return; // 부재 위반은 auditDeployScriptUsesProdOverlay가 이미 보고한다.
        }
        String src = stripComments(HarnessSourceIndex.read(script));
        auditReleaseManifestConsumption(src, violations);
        List<String> requiredSignals = List.of(
                "ATTACHMENT_MIGRATION_MARKER=\".egov-attachment-migration-v1\"",
                "CURRENT_ATTACHMENT_VOLUME=$(docker inspect egov-api",
                "[ \"$CURRENT_ATTACHMENT_VOLUME\" != \"$ATTACHMENT_VOLUME\" ]",
                "docker volume inspect \"$ATTACHMENT_VOLUME\"",
                "test -f /migration/${ATTACHMENT_MIGRATION_MARKER}",
                "for v in API_IMAGE_REF FRONTEND_IMAGE_REF",
                "docker pull \"$ref\"",
                "case \"$DB_URL\" in",
                BUNDLED_DB_DEPLOY_URL_CASE.getOrDefault(BUNDLED_DB_VENDOR, "번들 DB 판정이 없는 벤더: " + BUNDLED_DB_VENDOR),
                "up --no-build -d --wait",
                "docker image inspect \"$API_IMAGE_REF\"",
                "docker image inspect \"$FRONTEND_IMAGE_REF\"");
        List<String> missing = requiredSignals.stream().filter(signal -> !src.contains(signal)).toList();
        int guardIndex = src.indexOf("CURRENT_ATTACHMENT_VOLUME=$(docker inspect egov-api");
        int deployIndex = src.indexOf("up --no-build -d --wait");
        if (!missing.isEmpty() || guardIndex < 0 || deployIndex < 0 || guardIndex > deployIndex) {
            violations.add(DEPLOY_SCRIPT + ": 첨부 최초 전환 가드가 없거나 실제 배포보다 뒤에 있습니다 —"
                    + " 기존 egov-api의 /app/storage가 목표 named volume과 다르면, 무결성 검증 marker 없는"
                    + " 재생성을 fail-closed로 중단하고, 검증한 digest release를 --no-build/--wait로"
                    + " 기동해야 합니다. 누락 신호=" + missing);
        }
    }

    private void auditReleaseManifestConsumption(String source, List<String> violations) {
        for (String signal : List.of(
                "[ \"$#\" -ne 1 ]", "command -v jq", "RELEASE_MANIFEST=\"$1\"", "if ! MANIFEST_VALUES=$(jq -ers '",
                "if length != 1 then error(\"Invalid complete release manifest.\") else .[0] end",
                "keys == [\"apiImage\", \"frontendImage\", \"revision\", \"schemaVersion\"]",
                ".schemaVersion == 1", ".apiImage | type == \"string\" and test(",
                ".frontendImage | type == \"string\" and test(",
                "then [.apiImage, .frontendImage, .revision] | @tsv",
                "IFS=$'\\t' read -r MANIFEST_API_IMAGE MANIFEST_FRONTEND_IMAGE MANIFEST_REVISION <<< \"$MANIFEST_VALUES\"",
                "[ \"$API_IMAGE_REF\" != \"$MANIFEST_API_IMAGE\" ]",
                "[ \"$FRONTEND_IMAGE_REF\" != \"$MANIFEST_FRONTEND_IMAGE\" ]",
                "export API_IMAGE_REF=\"$MANIFEST_API_IMAGE\" FRONTEND_IMAGE_REF=\"$MANIFEST_FRONTEND_IMAGE\"",
                "[ \"$API_RELEASE_REVISION\" != \"$MANIFEST_REVISION\" ]")) {
            if (!source.contains(signal)) violations.add("완성 release manifest 소비 경계 누락: " + signal);
        }
        long reads = Pattern.compile("\\$\\(jq\\b").matcher(source).results().count();
        int pathReads = source.split(Pattern.quote("\"$RELEASE_MANIFEST\""), -1).length - 1;
        if (reads != 1 || pathReads != 1) {
            violations.add("release manifest는 검증/추출을 한 번의 jq 파일 읽기로 수행해야 함");
        }
        int manifest = source.indexOf("RELEASE_MANIFEST=\"$1\"");
        int pull = source.indexOf("docker pull \"$ref\"");
        int revision = source.indexOf("[ \"$API_RELEASE_REVISION\" != \"$MANIFEST_REVISION\" ]");
        int deploy = source.indexOf("up --no-build -d --wait");
        if (manifest < 0 || pull <= manifest || revision <= pull || deploy <= revision) {
            violations.add("manifest → pull → revision 대조 → 배포 순서 불일치");
        }
    }

    @Test
    @DisplayName("완성 release manifest 없이 배포하는 fixture는 red")
    void deploymentRejectsMissingManifestConsumptionFixtures() throws IOException {
        String source = stripComments(HarnessSourceIndex.read(resolveRepoRoot().resolve(DEPLOY_SCRIPT)));
        List<String> valid = new ArrayList<>();
        auditReleaseManifestConsumption(source, valid);
        assertTrue(valid.isEmpty(), valid.toString());
        for (String signal : List.of("if ! MANIFEST_VALUES=$(jq -ers '", ".schemaVersion == 1",
                "if length != 1 then error(\"Invalid complete release manifest.\") else .[0] end",
                "then [.apiImage, .frontendImage, .revision] | @tsv",
                "IFS=$'\\t' read -r MANIFEST_API_IMAGE MANIFEST_FRONTEND_IMAGE MANIFEST_REVISION <<< \"$MANIFEST_VALUES\"",
                "[ \"$API_IMAGE_REF\" != \"$MANIFEST_API_IMAGE\" ]",
                "[ \"$FRONTEND_IMAGE_REF\" != \"$MANIFEST_FRONTEND_IMAGE\" ]",
                "[ \"$API_RELEASE_REVISION\" != \"$MANIFEST_REVISION\" ]")) {
            List<String> violations = new ArrayList<>();
            auditReleaseManifestConsumption(source.replace(signal, "removed-fixture"), violations);
            assertFalse(violations.isEmpty(), signal);
        }
        List<String> repeatedRead = new ArrayList<>();
        auditReleaseManifestConsumption(source
                + "\nMANIFEST_API_IMAGE=$(jq -r '.apiImage' -- \"$RELEASE_MANIFEST\")\n", repeatedRead);
        assertTrue(repeatedRead.stream().anyMatch(message -> message.contains("한 번의 jq 파일 읽기")),
                repeatedRead.toString());
    }

    private static final String KEY_PROD_MFA_REQUIRE_PROTECTED = "nuri.security.mfa.require-protected";

    static List<String> prodMfaProtectionViolations(
            String composeProdSrc, String deployScriptSrc, Map<String, String> prodYaml) {
        List<String> violations = new ArrayList<>();
        Matcher apiBlock = COMPOSE_API_BLOCK.matcher(composeProdSrc);
        if (!apiBlock.find()) {
            violations.add(COMPOSE_PROD + ": api 서비스 블록을 분리할 수 없어 MFA_REQUIRE_PROTECTED 기본값을 판정할 수 없습니다.");
        } else if (!COMPOSE_PROD_MFA_REQUIRE_PROTECTED.matcher(apiBlock.group(1)).find()) {
            violations.add(COMPOSE_PROD + ": api.environment 의 MFA_REQUIRE_PROTECTED 가"
                    + " '${MFA_REQUIRE_PROTECTED:-true}' 가 아닙니다 — 운영 배포에서 보호계정 MFA 가"
                    + " 조용히 꺼진 채 기동하지 않도록 기본값을 true 로 두고 전환 유예만 명시적으로 false 를 주십시오.");
        }

        String prodMfaDefault = prodYaml.get(KEY_PROD_MFA_REQUIRE_PROTECTED);
        if (!"${MFA_REQUIRE_PROTECTED:true}".equals(prodMfaDefault)) {
            violations.add(APP_PROD_YML + ": " + KEY_PROD_MFA_REQUIRE_PROTECTED + " 가"
                    + " '${MFA_REQUIRE_PROTECTED:true}' 가 아닙니다(현재: " + prodMfaDefault
                    + ") — JAR/WAR 직접 실행에서도 운영 보호계정 MFA 기본 강제가 유지돼야 합니다(ADR-0054).");
        }

        List<String> requiredSignals = List.of(
                "MFA_REQUIRE_PROTECTED_EFFECTIVE=$(printf '%s' \"${MFA_REQUIRE_PROTECTED:-true}\" | tr '[:upper:]' '[:lower:]')",
                "for v in MFA_ACTIVE_KEY_ID MFA_KEYS_JSON; do",
                "false) ;;",
                "MFA_REQUIRE_PROTECTED 는 true 또는 false 여야 합니다");
        List<String> missing = requiredSignals.stream().filter(signal -> !deployScriptSrc.contains(signal)).toList();
        int mfaGuardIndex = deployScriptSrc.indexOf("MFA_REQUIRE_PROTECTED_EFFECTIVE=");
        int pullIndex = deployScriptSrc.indexOf("docker pull \"$ref\"");
        if (!missing.isEmpty() || mfaGuardIndex < 0 || pullIndex < 0 || mfaGuardIndex > pullIndex) {
            violations.add(DEPLOY_SCRIPT + ": MFA_REQUIRE_PROTECTED 기본 강제 사전 키링 검증이 없거나 이미지 pull 뒤에 있습니다 —"
                    + " 누락 신호=" + missing);
        }
        return violations;
    }

    @Test
    @DisplayName("[DEC-OPS-415] 운영 오버레이 MFA_REQUIRE_PROTECTED 기본 true 및 deploy.sh 사전 키링 검증이 빠지면 red")
    void prodMfaProtectionRejectsDisabledDefaultAndMissingDeployPreflight() throws IOException {
        Path root = resolveRepoRoot();
        String prodSrc = stripComments(HarnessSourceIndex.read(root.resolve(COMPOSE_PROD)));
        String deploySrc = stripComments(HarnessSourceIndex.read(root.resolve(DEPLOY_SCRIPT)));
        Map<String, String> appProdYaml = flattenYaml(root.resolve(APP_PROD_YML));
        assertTrue(prodMfaProtectionViolations(prodSrc, deploySrc, appProdYaml).isEmpty(),
                () -> prodMfaProtectionViolations(prodSrc, deploySrc, appProdYaml).toString());

        Map<String, String> missingAppProdMfa = new LinkedHashMap<>(appProdYaml);
        missingAppProdMfa.remove(KEY_PROD_MFA_REQUIRE_PROTECTED);
        Map<String, String> falseAppProdMfa = new LinkedHashMap<>(appProdYaml);
        falseAppProdMfa.put(KEY_PROD_MFA_REQUIRE_PROTECTED, "${MFA_REQUIRE_PROTECTED:false}");
        Map<String, String> fixedTrueAppProdMfa = new LinkedHashMap<>(appProdYaml);
        fixedTrueAppProdMfa.put(KEY_PROD_MFA_REQUIRE_PROTECTED, "true");

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("application-prod.yml MFA 기본 강제 누락", prodMfaProtectionViolations(prodSrc, deploySrc, missingAppProdMfa));
        broken.put("application-prod.yml MFA 기본 false 로 약화", prodMfaProtectionViolations(prodSrc, deploySrc, falseAppProdMfa));
        broken.put("application-prod.yml MFA 고정 true 로 전환 유예 차단", prodMfaProtectionViolations(prodSrc, deploySrc, fixedTrueAppProdMfa));
        broken.put("무기본값 전달 원복", prodMfaProtectionViolations(
                prodSrc.replace("MFA_REQUIRE_PROTECTED: ${MFA_REQUIRE_PROTECTED:-true}", "MFA_REQUIRE_PROTECTED:"),
                deploySrc, appProdYaml));
        broken.put("기본 false 로 약화", prodMfaProtectionViolations(
                prodSrc.replace("MFA_REQUIRE_PROTECTED: ${MFA_REQUIRE_PROTECTED:-true}",
                        "MFA_REQUIRE_PROTECTED: ${MFA_REQUIRE_PROTECTED:-false}"),
                deploySrc, appProdYaml));
        broken.put("고정 true 로 전환 유예 차단", prodMfaProtectionViolations(
                prodSrc.replace("MFA_REQUIRE_PROTECTED: ${MFA_REQUIRE_PROTECTED:-true}", "MFA_REQUIRE_PROTECTED: true"),
                deploySrc, appProdYaml));
        broken.put("deploy 키링 검증 누락", prodMfaProtectionViolations(
                prodSrc,
                deploySrc.replace("for v in MFA_ACTIVE_KEY_ID MFA_KEYS_JSON; do", "for v in MFA_ACTIVE_KEY_ID; do"),
                appProdYaml));
        broken.put("deploy 오타 값 차단 누락", prodMfaProtectionViolations(
                prodSrc,
                deploySrc.replace("MFA_REQUIRE_PROTECTED 는 true 또는 false 여야 합니다", "removed"),
                appProdYaml));
        broken.put("deploy false 분기 누락", prodMfaProtectionViolations(
                prodSrc,
                deploySrc.replace("false) ;;", "disabled) ;;"),
                appProdYaml));
        broken.put("deploy MFA 검증이 docker pull 뒤로 이동", prodMfaProtectionViolations(
                prodSrc,
                deploySrc.replace("MFA_REQUIRE_PROTECTED_EFFECTIVE=", "MOVED_MFA_GUARD=")
                        .replace("docker pull \"$ref\"",
                                "docker pull \"$ref\"\nMFA_REQUIRE_PROTECTED_EFFECTIVE=$(printf '%s'"
                                        + " \"${MFA_REQUIRE_PROTECTED:-true}\" | tr '[:upper:]' '[:lower:]')"),
                appProdYaml));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    static List<String> rrnoKeyringDeployPreflightViolations(String deployScriptSrc) {
        List<String> violations = new ArrayList<>();
        List<String> requiredSignals = List.of(
                "for v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do",
                "has($active)",
                "length == 44",
                "\\\\A[A-Za-z0-9_-]{1,32}\\\\z",
                "\\\\A[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=\\\\z");
        List<String> missing = requiredSignals.stream()
                .filter(signal -> !deployScriptSrc.contains(signal))
                .toList();
        // [2026-11-17] 운영 배포는 키링이 필수다 — 쌍 검사가 조건 없이 돌아야 하고, 둘 다 비면 건너뛰던 선택 분기로 되돌리면 red.
        int rrnoGuardIndex = deployScriptSrc.indexOf("for v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do");
        boolean optionalAgain = deployScriptSrc.contains("if [ -n \"${RRNO_ACTIVE_KEY_ID:-}\" ]")
                || deployScriptSrc.contains("if [ -n \"${RRNO_KEYS_JSON:-}\" ]");
        int pullIndex = deployScriptSrc.indexOf("docker pull \"$ref\"");
        if (!missing.isEmpty() || optionalAgain || rrnoGuardIndex < 0 || pullIndex < 0 || rrnoGuardIndex > pullIndex) {
            violations.add(DEPLOY_SCRIPT + ": RRNO 키링 사전 검증이 누락·선택 사항이거나 docker pull 뒤에 있습니다 — 누락 신호="
                    + missing);
        }
        return violations;
    }

    @Test
    @DisplayName("[Top 7 · H5] deploy.sh RRNO 키링 사전 검증이 약화·선택 사항화되거나 docker pull 뒤로 밀리면 red")
    void rrnoKeyringDeployPreflightRejectsMissingOrLateValidation() throws IOException {
        Path root = resolveRepoRoot();
        String deploySrc = stripComments(HarnessSourceIndex.read(root.resolve(DEPLOY_SCRIPT)));
        assertTrue(rrnoKeyringDeployPreflightViolations(deploySrc).isEmpty(),
                () -> rrnoKeyringDeployPreflightViolations(deploySrc).toString());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("한쪽 누락 쌍 검사 제거", rrnoKeyringDeployPreflightViolations(
                deploySrc.replace("for v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do",
                        "for v in RRNO_ACTIVE_KEY_ID; do")));
        broken.put("활성 키 포함 검증 제거", rrnoKeyringDeployPreflightViolations(
                deploySrc.replace("has($active)", "true")));
        broken.put("32바이트 Base64 형식·개행 차단 검증 제거", rrnoKeyringDeployPreflightViolations(
                deploySrc.replace("\\\\A[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=\\\\z", ".+")));
        broken.put("44자 길이 검증 제거", rrnoKeyringDeployPreflightViolations(
                deploySrc.replace("length == 44", "length >= 1")));
        broken.put("RRNO 검증이 docker pull 뒤로 이동", rrnoKeyringDeployPreflightViolations(
                deploySrc.replace("for v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do", "for v in MOVED_RRNO_GUARD; do")
                        .replace("docker pull \"$ref\"",
                                "docker pull \"$ref\"\nfor v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do")));
        broken.put("키링이 없으면 건너뛰는 선택 사항으로 되돌림", rrnoKeyringDeployPreflightViolations(
                deploySrc.replace("for v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do",
                        "if [ -n \"${RRNO_ACTIVE_KEY_ID:-}\" ] || [ -n \"${RRNO_KEYS_JSON:-}\" ]; then\n"
                                + "for v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do")));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    /**
     * [2026-11-25 사용자 결정] api 8080 은 호스트 루프백에만 연다. 개발 스택(base)은 키링 없이 저장소의 개발용 서명키로 토큰을 만들므로
     * 모든 주소에 열면 이 기계에 닿는 누구나 토큰을 만들 수 있었고, 운영 오버레이는 base 목록을 바꿔 쓰지 않아 edge(로그인 한도·TLS)를
     * 우회하는 공개 경로가 남았다. 운영은 {@code API_HOST_BIND} 로만 다시 연다.
     */
    static List<String> apiPortExposureViolations(String composeBaseSrc, String composeProdSrc) {
        List<String> violations = new ArrayList<>();
        // 항목 하나를 찾는 것으로는 부족하다 — 기대 줄을 둔 채 두 번째 매핑을 더하면 그 매핑이 공개된다(2026-11-25 Codex 검토).
        // 그래서 ports 목록 전체가 정확히 기대 항목 하나인지 본다.
        ComposePorts baseApi = composePorts(composeServiceBlock(composeBaseSrc, "api"));
        // base 에 태그(!reset·!override)가 붙으면 목록이 같아 보여도 렌더 결과가 달라진다 — !reset 이면 호스트 포트가 사라져
        // CI 헬스체크가 닿지 않는다(2026-11-25 Codex 2차). 그래서 태그가 없는지도 본다.
        if (baseApi == null || !baseApi.tag().isEmpty() || !baseApi.entries().equals(List.of("\"127.0.0.1:8080:8080\""))) {
            violations.add("docker-compose.yml: api.ports 는 태그 없이 \"127.0.0.1:8080:8080\" 하나여야 합니다 — 개발용 서명키를 쓰는 스택입니다. 실제: "
                    + (baseApi == null ? "없음" : baseApi));
        }
        // base 프런트는 그 개발키 api 로 요청을 넘기므로 프런트를 모든 주소에 열면 api 포트를 닫은 효과가 없다.
        ComposePorts baseFrontend = composePorts(composeServiceBlock(composeBaseSrc, "frontend"));
        if (baseFrontend == null || !baseFrontend.tag().isEmpty()
                || !baseFrontend.entries().equals(List.of("\"${FRONTEND_HOST_BIND:-127.0.0.1}:3000:3000\""))) {
            violations.add("docker-compose.yml: frontend.ports 는 태그 없이 \"${FRONTEND_HOST_BIND:-127.0.0.1}:3000:3000\" 하나여야 합니다 —"
                    + " 개발키 api 앞의 Next 입니다. 실제: " + (baseFrontend == null ? "없음" : baseFrontend));
        }
        ComposePorts prodApi = composePorts(composeServiceBlock(composeProdSrc, "api"));
        if (prodApi == null || !"!override".equals(prodApi.tag())
                || !prodApi.entries().equals(List.of("\"${API_HOST_BIND:-127.0.0.1}:8080:8080\""))) {
            violations.add(COMPOSE_PROD + ": api.ports 는 `!override` 로 \"${API_HOST_BIND:-127.0.0.1}:8080:8080\" 하나여야 합니다 —"
                    + " base 목록이 이어 붙거나 매핑이 더해지면 공개가 남습니다. 실제: " + (prodApi == null ? "없음" : prodApi));
        }
        return violations;
    }

    /**
     * 서비스 블록의 {@code ports:} 키 — 태그(!override·!reset, 없으면 빈 문자열)와 목록 항목(따옴표 포함 원문, 흐름 목록이면 그 원문 한 개).
     * 서비스의 직속 키(들여쓰기 4칸)만 본다 — 확장 블록(x-…) 안에 중첩된 ports 가 실제 매핑을 가리지 않게 한다(2026-11-25 Codex 2차).
     */
    record ComposePorts(String tag, List<String> entries) {
    }

    static ComposePorts composePorts(String serviceBlock) {
        if (serviceBlock == null) {
            return null;
        }
        String[] lines = serviceBlock.split("\n", -1);
        // 서비스 직속 키의 들여쓰기는 블록의 첫 키 줄에서 정한다 — 고정 칸 수로 두면 정상 재정렬(6칸)이 거짓 red 가 된다(Codex 3차).
        int childIndent = -1;
        for (String line : lines) {
            if (!line.isBlank()) {
                childIndent = line.length() - line.stripLeading().length();
                break;
            }
        }
        for (int i = 0; i < lines.length; i++) {
            java.util.regex.Matcher key = Pattern.compile("^( *)ports\\s*:\\s*(!\\w+)?\\s*(.*?)\\s*$").matcher(lines[i]);
            if (!key.matches() || key.group(1).length() != childIndent) {
                continue;
            }
            int indent = key.group(1).length();
            String tag = key.group(2) == null ? "" : key.group(2);
            List<String> entries = new ArrayList<>();
            if (!key.group(3).isEmpty()) {
                entries.add(key.group(3));
                return new ComposePorts(tag, entries);
            }
            for (int j = i + 1; j < lines.length; j++) {
                String line = lines[j];
                if (line.isBlank()) {
                    continue;
                }
                int lineIndent = line.length() - line.stripLeading().length();
                if (lineIndent <= indent) {
                    break;
                }
                String item = line.strip();
                entries.add(item.startsWith("-") ? item.substring(1).strip() : item);
            }
            return new ComposePorts(tag, entries);
        }
        return null;
    }

    @Test
    @DisplayName("[2026-11-25 · H5] api 8080 의 모든 주소 공개(base)·운영 오버레이의 루프백 기본값 제거는 red")
    void apiPortIsLoopbackByDefault() throws IOException {
        Path root = resolveRepoRoot();
        String baseSrc = stripComments(HarnessSourceIndex.read(root.resolve("docker-compose.yml")));
        String prodSrc = stripComments(HarnessSourceIndex.read(root.resolve(COMPOSE_PROD)));
        if (ReusableHarnessProfile.current().projected() && composeServiceBlock(baseSrc, "api") == null) {
            return;
        }
        assertTrue(apiPortExposureViolations(baseSrc, prodSrc).isEmpty(), () -> apiPortExposureViolations(baseSrc, prodSrc).toString());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("base 가 모든 주소에 공개", apiPortExposureViolations(
                baseSrc.replace("\"127.0.0.1:8080:8080\"", "\"8080:8080\""), prodSrc));
        broken.put("운영 오버레이가 base 목록을 이어 붙임", apiPortExposureViolations(
                baseSrc, prodSrc.replace("ports: !override", "ports:")));
        broken.put("운영 기본 바인딩을 모든 주소로", apiPortExposureViolations(
                baseSrc, prodSrc.replace("${API_HOST_BIND:-127.0.0.1}", "${API_HOST_BIND:-0.0.0.0}")));
        broken.put("운영 오버레이가 기대 줄을 둔 채 두 번째 매핑을 더함", apiPortExposureViolations(
                baseSrc, prodSrc.replace("\"${API_HOST_BIND:-127.0.0.1}:8080:8080\"",
                        "\"${API_HOST_BIND:-127.0.0.1}:8080:8080\"\n      - \"18080:8080\"")));
        broken.put("base 가 루프백 줄을 둔 채 두 번째 매핑을 더함", apiPortExposureViolations(
                baseSrc.replace("\"127.0.0.1:8080:8080\"", "\"127.0.0.1:8080:8080\"\n      - \"0.0.0.0:18080:8080\""), prodSrc));
        broken.put("base 프런트를 모든 주소에 공개", apiPortExposureViolations(
                baseSrc.replace("\"${FRONTEND_HOST_BIND:-127.0.0.1}:3000:3000\"", "\"3000:3000\""), prodSrc));
        broken.put("base api 에 !reset 을 붙여 렌더 결과에서 포트가 사라짐", apiPortExposureViolations(
                baseSrc.replace("    ports:\n      - \"127.0.0.1:8080:8080\"", "    ports: !reset\n      - \"127.0.0.1:8080:8080\""), prodSrc));
        broken.put("base 프런트에 !override 를 붙임", apiPortExposureViolations(
                baseSrc.replace("    ports:\n      - \"${FRONTEND_HOST_BIND:-127.0.0.1}:3000:3000\"",
                        "    ports: !override\n      - \"${FRONTEND_HOST_BIND:-127.0.0.1}:3000:3000\""), prodSrc));
        broken.put("확장 블록에 중첩된 ports 가 실제 공개 매핑을 가림", apiPortExposureViolations(
                baseSrc.replace("    ports:\n      - \"127.0.0.1:8080:8080\"",
                        "    x-example:\n      ports:\n        - \"127.0.0.1:8080:8080\"\n    ports:\n      - \"8080:8080\""), prodSrc));
        // 정상 재정렬(서비스 직속 키를 6칸으로)은 같은 렌더 결과이므로 위반이 아니다 — 고정 칸 수의 거짓 red 회귀 방지.
        String reindentedApi = composeServiceBlock(baseSrc, "api").replaceAll("(?m)^    ", "      ");
        org.junit.jupiter.api.Assertions.assertEquals(List.of("\"127.0.0.1:8080:8080\""), composePorts(reindentedApi).entries());
        broken.put("운영 api.ports 를 흐름 목록으로 둘 공개", apiPortExposureViolations(
                baseSrc, prodSrc.replace("ports: !override\n      - \"${API_HOST_BIND:-127.0.0.1}:8080:8080\"",
                        "ports: !override [\"${API_HOST_BIND:-127.0.0.1}:8080:8080\", \"8081:8080\"]")));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
        // 부정 사례가 실제로 원문을 바꿨는지(치환이 헛돌면 거짓 red 가 아니라 거짓 green 이다) 확인한다.
        assertTrue(prodSrc.contains("ports: !override\n      - \"${API_HOST_BIND:-127.0.0.1}:8080:8080\""),
                "운영 api.ports 원문 꼴이 바뀌었다 — 위 흐름 목록 부정 사례의 치환 원문을 맞춘다.");
        assertTrue(baseSrc.contains("    ports:\n      - \"127.0.0.1:8080:8080\"")
                        && baseSrc.contains("    ports:\n      - \"${FRONTEND_HOST_BIND:-127.0.0.1}:3000:3000\""),
                "base ports 원문 꼴이 바뀌었다 — 위 태그·중첩 부정 사례의 치환 원문을 맞춘다.");
    }

    static List<String> prodJwtAsymmetricBoundaryViolations(String composeProdSrc, String deployScriptSrc) {
        List<String> violations = new ArrayList<>();
        String apiBlock = composeServiceBlock(composeProdSrc, "api");
        if (apiBlock == null
                || !Pattern.compile("(?m)^\\s*JWT_SIGNING_ACTIVE_KID\\s*:\\s*\\$\\{JWT_SIGNING_ACTIVE_KID:\\?").matcher(apiBlock).find()
                || !Pattern.compile("(?m)^\\s*JWT_SIGNING_KEYS_JSON\\s*:\\s*\\$\\{JWT_SIGNING_KEYS_JSON:\\?").matcher(apiBlock).find()) {
            violations.add(COMPOSE_PROD + ": api.environment 는 JWT_SIGNING_ACTIVE_KID·JWT_SIGNING_KEYS_JSON 을 무기본값(:?) 필수로 받아야 합니다.");
        }
        String frontendBlock = composeServiceBlock(composeProdSrc, "frontend");
        if (frontendBlock == null
                || !Pattern.compile("(?m)^\\s*JWT_VERIFY_KEYS_JSON\\s*:\\s*\\$\\{JWT_VERIFY_KEYS_JSON:\\?").matcher(frontendBlock).find()
                || !Pattern.compile("(?m)^\\s*ALLOW_DEV_JWT_VERIFY_KEYS\\s*:\\s*\"false\"\\s*$").matcher(frontendBlock).find()) {
            violations.add(COMPOSE_PROD + ": frontend.environment 는 JWT_VERIFY_KEYS_JSON(:?) 와 ALLOW_DEV_JWT_VERIFY_KEYS: \"false\" 를 선언해야 합니다.");
        }
        if (frontendBlock != null && (frontendBlock.contains("JWT_SIGNING_ACTIVE_KID") || frontendBlock.contains("JWT_SIGNING_KEYS_JSON"))) {
            violations.add(COMPOSE_PROD + ": frontend.environment 에 JWT 서명 개인키 키링을 둘 수 없습니다(ADR-0060).");
        }
        // [ADR-0060 2차 · 2026-11-25] 어느 쪽에도 HMAC 서명 비밀과 그 수용 플래그를 다시 넘기지 않는다 — Next 가 서명 비밀을
        //   가지면 Next 침해가 임의 사용자 토큰 위조로 이어졌다(1차 배포의 전환 기간 위험).
        for (var entry : java.util.Map.of("api", apiBlock == null ? "" : apiBlock,
                "frontend", frontendBlock == null ? "" : frontendBlock).entrySet()) {
            for (String legacy : List.of("JWT_SECRET", "JWT_ACCEPT_LEGACY_HMAC")) {
                if (Pattern.compile("(?m)^\\s*" + legacy + "\\s*:").matcher(entry.getValue()).find()) {
                    violations.add(COMPOSE_PROD + ": " + entry.getKey() + ".environment 에 " + legacy
                            + " 를 둘 수 없습니다 — ADR-0060 2차로 HMAC 서명과 그 비밀을 걷었습니다.");
                }
            }
        }
        if (deployScriptSrc.matches("(?s).*\\bJWT_SECRET\\b.*")) {
            violations.add(DEPLOY_SCRIPT + ": JWT_SECRET 을 요구·전달하지 않습니다 — ADR-0060 2차로 HMAC 서명 비밀을 걷었습니다.");
        }
        List<String> requiredSignals = List.of(
                "JWT_SIGNING_ACTIVE_KID JWT_SIGNING_KEYS_JSON JWT_VERIFY_KEYS_JSON",
                "printf '%s' \"$JWT_SIGNING_KEYS_JSON\"",
                "printf '%s' \"$JWT_VERIFY_KEYS_JSON\"",
                "openssl pkey -inform DER -pubout -outform DER",
                "DEV_JWT_VERIFY_SPKI_B64");
        List<String> missing = requiredSignals.stream().filter(s -> !deployScriptSrc.contains(s)).toList();
        int jwtGuardIndex = deployScriptSrc.indexOf("printf '%s' \"$JWT_SIGNING_KEYS_JSON\"");
        int verifyGuardIndex = deployScriptSrc.indexOf("printf '%s' \"$JWT_VERIFY_KEYS_JSON\"");
        int pairGuardIndex = deployScriptSrc.indexOf("openssl pkey -inform DER -pubout -outform DER");
        int pullIndex = deployScriptSrc.indexOf("docker pull \"$ref\"");
        if (!missing.isEmpty() || jwtGuardIndex < 0 || verifyGuardIndex < 0 || pairGuardIndex < 0 || pullIndex < 0
                || jwtGuardIndex > pullIndex || verifyGuardIndex > pullIndex || pairGuardIndex > pullIndex) {
            violations.add(DEPLOY_SCRIPT + ": JWT 비대칭 키링·키쌍 일치 사전 검증이 누락되었거나 docker pull 뒤에 있습니다 — 누락 신호="
                    + missing);
        }
        return violations;
    }

    @Test
    @DisplayName("[ADR-0060 · H5] 운영 JWT 비대칭 키링 경계·프런트 개인키 차단·deploy 사전 검증 약화는 red")
    void prodJwtAsymmetricBoundaryRejectsMissingKeyringOrFrontendPrivateKey() throws IOException {
        Path root = resolveRepoRoot();
        String prodSrc = stripComments(HarnessSourceIndex.read(root.resolve(COMPOSE_PROD)));
        String deploySrc = stripComments(HarnessSourceIndex.read(root.resolve(DEPLOY_SCRIPT)));
        assertTrue(prodJwtAsymmetricBoundaryViolations(prodSrc, deploySrc).isEmpty(),
                () -> prodJwtAsymmetricBoundaryViolations(prodSrc, deploySrc).toString());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("api 서명 키링 필수 제거", prodJwtAsymmetricBoundaryViolations(
                prodSrc.replace("${JWT_SIGNING_KEYS_JSON:?JWT_SIGNING_KEYS_JSON 이 필요합니다}", "${JWT_SIGNING_KEYS_JSON:-}"),
                deploySrc));
        broken.put("frontend 공개키 필수 제거", prodJwtAsymmetricBoundaryViolations(
                prodSrc.replace("${JWT_VERIFY_KEYS_JSON:?JWT_VERIFY_KEYS_JSON 이 필요합니다}", ""),
                deploySrc));
        broken.put("frontend ALLOW_DEV_JWT_VERIFY_KEYS 완화", prodJwtAsymmetricBoundaryViolations(
                prodSrc.replace("ALLOW_DEV_JWT_VERIFY_KEYS: \"false\"", "ALLOW_DEV_JWT_VERIFY_KEYS: \"true\""),
                deploySrc));
        broken.put("frontend 에 서명 개인키 노출", prodJwtAsymmetricBoundaryViolations(
                prodSrc.replace("ALLOW_DEV_JWT_VERIFY_KEYS: \"false\"",
                        "ALLOW_DEV_JWT_VERIFY_KEYS: \"false\"\n      JWT_SIGNING_KEYS_JSON: ${JWT_SIGNING_KEYS_JSON}"),
                deploySrc));
        broken.put("frontend 에 HMAC 서명 비밀 재유입", prodJwtAsymmetricBoundaryViolations(
                prodSrc.replace("ALLOW_DEV_JWT_VERIFY_KEYS: \"false\"",
                        "ALLOW_DEV_JWT_VERIFY_KEYS: \"false\"\n      JWT_SECRET: ${JWT_SECRET:?JWT_SECRET 이 필요합니다}"),
                deploySrc));
        broken.put("api 에 HMAC 수용 플래그 재유입", prodJwtAsymmetricBoundaryViolations(
                prodSrc.replace("      JWT_SIGNING_ACTIVE_KID: ${JWT_SIGNING_ACTIVE_KID:?",
                        "      JWT_ACCEPT_LEGACY_HMAC:\n      JWT_SIGNING_ACTIVE_KID: ${JWT_SIGNING_ACTIVE_KID:?"),
                deploySrc));
        broken.put("deploy 가 JWT_SECRET 을 다시 요구", prodJwtAsymmetricBoundaryViolations(
                prodSrc,
                deploySrc.replace("JWT_SIGNING_ACTIVE_KID JWT_SIGNING_KEYS_JSON JWT_VERIFY_KEYS_JSON",
                        "JWT_SECRET JWT_SIGNING_ACTIVE_KID JWT_SIGNING_KEYS_JSON JWT_VERIFY_KEYS_JSON")));
        broken.put("deploy JWT 키쌍 유도 비교 제거", prodJwtAsymmetricBoundaryViolations(
                prodSrc,
                deploySrc.replace("openssl pkey -inform DER -pubout -outform DER", "cat")));
        broken.put("deploy JWT 검증이 docker pull 뒤로 이동", prodJwtAsymmetricBoundaryViolations(
                prodSrc,
                deploySrc.replace("printf '%s' \"$JWT_VERIFY_KEYS_JSON\"", "MOVED_VERIFY_GUARD")
                        .replace("docker pull \"$ref\"",
                                "docker pull \"$ref\"\nprintf '%s' \"$JWT_VERIFY_KEYS_JSON\"")));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    static List<String> beanDefinitionOverridingViolations(
            Map<String, String> mainBaseYaml,
            Map<String, String> testBaseYaml,
            Map<String, Map<String, String>> profileYamls) {
        List<String> violations = new ArrayList<>();
        for (String strictKey : List.of(KEY_ALLOW_BEAN_OVERRIDING, KEY_ALLOW_CIRCULAR_REFERENCES)) {
            auditRequiredFalseFlag(APP_YML, mainBaseYaml, strictKey, violations);
            auditRequiredFalseFlag(APP_TEST_BASE_YML, testBaseYaml, strictKey, violations);
            for (Map.Entry<String, Map<String, String>> entry : profileYamls.entrySet()) {
                String raw = entry.getValue().get(strictKey);
                if (raw != null && !"false".equalsIgnoreCase(unquote(raw))) {
                    violations.add(entry.getKey() + ": " + strictKey + " = '" + unquote(raw)
                            + "' 입니다 — 프로파일 오버레이가 중복 빈 덮어쓰기·순환 참조를 다시 허용하면 운영/검증 경로에서 빈 그래프 결함이 은폐됩니다.");
                }
            }
        }
        return violations;
    }

    private static void auditRequiredFalseFlag(
            String label,
            Map<String, String> yaml,
            String key,
            List<String> violations) {
        String raw = yaml.get(key);
        if (raw == null || unquote(raw).isEmpty()) {
            violations.add(label + ": " + key + " 키가 없습니다 — 명시적으로 false 를 선언해 빈 그래프 제약을 고정하십시오.");
            return;
        }
        if (!"false".equalsIgnoreCase(unquote(raw))) {
            violations.add(label + ": " + key + " = '" + unquote(raw)
                    + "' 입니다 — 고정 false 여야 합니다(placeholder·true 금지).");
        }
    }

    @Test
    @DisplayName("[H5 · Wave 2] 중복 빈 덮어쓰기·순환 참조(allow-bean-definition-overriding / allow-circular-references)가 true·누락·placeholder·프로파일 재허용이면 red")
    void beanDefinitionOverridingRejectsEnabledMissingOrProfileReenable() {
        Map<String, String> okBase = Map.of(
                KEY_ALLOW_BEAN_OVERRIDING, "false",
                KEY_ALLOW_CIRCULAR_REFERENCES, "false");
        Map<String, String> okTestBase = Map.of(
                KEY_ALLOW_BEAN_OVERRIDING, "false",
                KEY_ALLOW_CIRCULAR_REFERENCES, "false");
        assertTrue(beanDefinitionOverridingViolations(okBase, okTestBase, Map.of("application-prod.yml", Map.of())).isEmpty());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("main application.yml overriding true 회귀", beanDefinitionOverridingViolations(
                Map.of(KEY_ALLOW_BEAN_OVERRIDING, "true", KEY_ALLOW_CIRCULAR_REFERENCES, "false"), okTestBase, Map.of()));
        broken.put("main application.yml circular true 회귀", beanDefinitionOverridingViolations(
                Map.of(KEY_ALLOW_BEAN_OVERRIDING, "false", KEY_ALLOW_CIRCULAR_REFERENCES, "true"), okTestBase, Map.of()));
        broken.put("main application.yml 키 누락", beanDefinitionOverridingViolations(
                Map.of(KEY_ALLOW_BEAN_OVERRIDING, "false"), okTestBase, Map.of()));
        broken.put("main application.yml placeholder 우회", beanDefinitionOverridingViolations(
                Map.of(KEY_ALLOW_BEAN_OVERRIDING, "${ALLOW_BEAN_OVERRIDING:false}", KEY_ALLOW_CIRCULAR_REFERENCES, "false"), okTestBase, Map.of()));
        broken.put("test base application.yml true 불일치", beanDefinitionOverridingViolations(
                okBase, Map.of(KEY_ALLOW_BEAN_OVERRIDING, "true", KEY_ALLOW_CIRCULAR_REFERENCES, "false"), Map.of()));
        broken.put("application-prod.yml true 재허용", beanDefinitionOverridingViolations(
                okBase, okTestBase, Map.of("application-prod.yml", Map.of(KEY_ALLOW_BEAN_OVERRIDING, "true"))));
        broken.put("application-e2e.yml circular true 재허용", beanDefinitionOverridingViolations(
                okBase, okTestBase, Map.of("application-e2e.yml", Map.of(KEY_ALLOW_CIRCULAR_REFERENCES, "true"))));
        broken.put("application-swagger.yml overriding true 재허용", beanDefinitionOverridingViolations(
                okBase, okTestBase, Map.of("application-swagger.yml", Map.of(KEY_ALLOW_BEAN_OVERRIDING, "true"))));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"mariadb", "mysql"})
    @DisplayName("MySQL·MariaDB 로 투영한 번들 DB 는 3306 루프백·운영 비밀번호 둘·healthcheck 로 통과하고, 하나라도 어긋나면 red")
    void innoDbBundlesAreJudgedByTheirOwnRules(String vendor) {
        // 생성기의 소스 투영(project-composer-vendor-source.mjs)이 만드는 db 블록의 모양이다.
        String prefix = vendor.toUpperCase(Locale.ROOT);
        String healthcheck = "mariadb".equals(vendor)
                ? "      test: [\"CMD\", \"healthcheck.sh\", \"--connect\", \"--innodb_initialized\"]"
                : "      test: [\"CMD-SHELL\", \"mysqladmin ping -h 127.0.0.1 --silent\"]";
        String base = String.join("\n", "services:", "  db:", "    ports:", "      - \"127.0.0.1:3306:3306\"",
                "    environment:", "      " + prefix + "_ROOT_PASSWORD: egov123", "      " + prefix + "_PASSWORD: egov123",
                "    healthcheck:", healthcheck, "  api:", "");
        String prod = String.join("\n", "services:", "  db:", "    environment:",
                "      " + prefix + "_USER: ${DB_USERNAME:?번들 DB의 DB_USERNAME 이 필요합니다}",
                "      " + prefix + "_PASSWORD: ${DB_PASSWORD:?번들 DB의 DB_PASSWORD 가 필요합니다}",
                "      " + prefix + "_ROOT_PASSWORD: ${DB_ADMIN_PASSWORD:?번들 DB의 DB_ADMIN_PASSWORD 가 필요합니다}", "");
        assertTrue(bundledDatabaseViolations(vendor, base, prod).isEmpty(), () -> bundledDatabaseViolations(vendor, base, prod).toString());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("모든 인터페이스 공개", bundledDatabaseViolations(vendor, base.replace("127.0.0.1:3306:3306", "3306:3306"), prod));
        broken.put("다른 벤더의 포트", bundledDatabaseViolations(vendor, base.replace("127.0.0.1:3306:3306", "127.0.0.1:5432:5432"), prod));
        broken.put("앱 비밀번호 미재정의", bundledDatabaseViolations(vendor, base,
                prod.replace(prefix + "_PASSWORD: ${DB_PASSWORD:?", prefix + "_PASSWORD: egov123 # ")));
        broken.put("root 비밀번호 미재정의", bundledDatabaseViolations(vendor, base,
                prod.replace(prefix + "_ROOT_PASSWORD: ${DB_ADMIN_PASSWORD:?", prefix + "_ROOT_PASSWORD: egov123 # ")));
        broken.put("healthcheck 없음", bundledDatabaseViolations(vendor, base.replace(healthcheck, "      test: [\"CMD\", \"true\"]"), prod));
        broken.put("PostgreSQL 판정", bundledDatabaseViolations("postgresql", base, prod));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    @Test
    @DisplayName("SQL Server 로 투영한 번들 DB 는 1433 루프백·운영 비밀번호 둘·에디션·healthcheck 로 통과하고, 하나라도 어긋나면 red")
    void sqlServerBundleIsJudgedByItsOwnRules() {
        // 생성기의 소스 투영(project-composer-vendor-source.mjs)이 만드는 db 블록의 모양이다.
        String healthcheck = "      test: [\"CMD-SHELL\", \"SQLCMDPASSWORD=\\\"$${MSSQL_SA_PASSWORD}\\\" /opt/mssql-tools18/bin/sqlcmd -C -b -S localhost -U sa -Q \\\"SELECT 1\\\"\"]";
        String base = String.join("\n", "services:", "  db:", "    ports:", "      - \"127.0.0.1:1433:1433\"",
                "    environment:", "      MSSQL_PID: Developer", "      MSSQL_SA_PASSWORD: Egov_sa123", "      APP_DB_PASSWORD: egov123",
                "    healthcheck:", healthcheck, "  api:", "");
        String prod = String.join("\n", "services:", "  db:", "    environment:",
                "      APP_DB_USER: ${DB_USERNAME:?번들 DB의 DB_USERNAME 이 필요합니다}",
                "      APP_DB_PASSWORD: ${DB_PASSWORD:?번들 DB의 DB_PASSWORD 가 필요합니다}",
                "      MSSQL_SA_PASSWORD: ${DB_ADMIN_PASSWORD:?번들 DB의 DB_ADMIN_PASSWORD 가 필요합니다}",
                "      MSSQL_PID: ${MSSQL_PID:?운영 SQL Server 에디션(MSSQL_PID: Standard·Enterprise 또는 제품 키)이 필요합니다}", "");
        assertTrue(bundledDatabaseViolations("mssql", base, prod).isEmpty(), () -> bundledDatabaseViolations("mssql", base, prod).toString());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("모든 인터페이스 공개", bundledDatabaseViolations("mssql", base.replace("127.0.0.1:1433:1433", "1433:1433"), prod));
        broken.put("다른 벤더의 포트", bundledDatabaseViolations("mssql", base.replace("127.0.0.1:1433:1433", "127.0.0.1:3306:3306"), prod));
        broken.put("앱 비밀번호 미재정의", bundledDatabaseViolations("mssql", base,
                prod.replace("APP_DB_PASSWORD: ${DB_PASSWORD:?", "APP_DB_PASSWORD: egov123 # ")));
        broken.put("sa 비밀번호 미재정의", bundledDatabaseViolations("mssql", base,
                prod.replace("MSSQL_SA_PASSWORD: ${DB_ADMIN_PASSWORD:?", "MSSQL_SA_PASSWORD: Egov_sa123 # ")));
        broken.put("Developer 에디션 그대로", bundledDatabaseViolations("mssql", base, prod.replace("MSSQL_PID: ${MSSQL_PID:?", "MSSQL_PID: Developer # ")));
        broken.put("개발 sa 비밀번호 고정 healthcheck", bundledDatabaseViolations("mssql", base.replace("$${MSSQL_SA_PASSWORD}", "Egov_sa123"), prod));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    @Test
    @DisplayName("CUBRID 로 투영한 번들 DB 는 33000 루프백·운영 비밀번호 둘·dba 를 잠그는 healthcheck 로 통과하고, 하나라도 어긋나면 red")
    void cubridBundleIsJudgedByItsOwnRules() {
        // 생성기의 소스 투영(project-composer-vendor-source.mjs 의 cubridHealthcheckCommand)이 만드는 db 블록의 모양을 줄였다.
        String healthcheck = "      test: [\"CMD-SHELL\", \"if gosu cubrid csql -u dba -c \\\"select 1 from db_root\\\" egovdb@localhost </dev/null >/dev/null 2>&1;"
                + " then gosu cubrid csql -u dba -c \\\"ALTER USER dba PASSWORD '$${DBA_PASSWORD}'\\\" egovdb@localhost; exit 1; fi;"
                + " gosu cubrid csql -u \\\"$${APP_DB_USER}\\\" -p \\\"$${APP_DB_PASSWORD}\\\" -c \\\"select 1 from db_root\\\" egovdb@localhost </dev/null\"]";
        String base = String.join("\n", "services:", "  db:", "    ports:", "      - \"127.0.0.1:33000:33000\"",
                "    environment:", "      CUBRID_DB: egovdb", "      DBA_PASSWORD: egov123", "      APP_DB_USER: egov", "      APP_DB_PASSWORD: egov123",
                "    healthcheck:", healthcheck, "  api:", "");
        String prod = String.join("\n", "services:", "  db:", "    environment:",
                "      APP_DB_USER: ${DB_USERNAME:?번들 DB의 DB_USERNAME 이 필요합니다}",
                "      APP_DB_PASSWORD: ${DB_PASSWORD:?번들 DB의 DB_PASSWORD 가 필요합니다}",
                "      DBA_PASSWORD: ${DB_ADMIN_PASSWORD:?번들 DB의 DB_ADMIN_PASSWORD 가 필요합니다}", "");
        assertTrue(bundledDatabaseViolations("cubrid", base, prod).isEmpty(), () -> bundledDatabaseViolations("cubrid", base, prod).toString());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("모든 인터페이스 공개", bundledDatabaseViolations("cubrid", base.replace("127.0.0.1:33000:33000", "33000:33000"), prod));
        broken.put("다른 벤더의 포트", bundledDatabaseViolations("cubrid", base.replace("127.0.0.1:33000:33000", "127.0.0.1:3306:3306"), prod));
        broken.put("앱 비밀번호 미재정의", bundledDatabaseViolations("cubrid", base,
                prod.replace("APP_DB_PASSWORD: ${DB_PASSWORD:?", "APP_DB_PASSWORD: egov123 # ")));
        broken.put("dba 비밀번호 미재정의", bundledDatabaseViolations("cubrid", base,
                prod.replace("DBA_PASSWORD: ${DB_ADMIN_PASSWORD:?", "DBA_PASSWORD: egov123 # ")));
        broken.put("개발 앱 비밀번호 고정 healthcheck", bundledDatabaseViolations("cubrid",
                base.replace("-p \\\"$${APP_DB_PASSWORD}\\\"", "-p \\\"egov123\\\""), prod));
        broken.put("dba 를 잠그지 않는 healthcheck", bundledDatabaseViolations("cubrid",
                base.replace(" then gosu cubrid csql -u dba -c \\\"ALTER USER dba PASSWORD '$${DBA_PASSWORD}'\\\" egovdb@localhost; exit 1;", " then exit 1;"), prod));
        broken.put("PostgreSQL 판정", bundledDatabaseViolations("postgresql", base, prod));
        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    @Test
    @DisplayName("번들 DB 판정 표는 모두 같은 벤더를 갖고, 표에 없는 벤더로 투영하면 red")
    void bundledDatabaseRulesCoverTheSameVendors() {
        for (Map<String, ?> rules : List.<Map<String, ?>>of(BUNDLED_DB_ALL_INTERFACES, BUNDLED_DB_LOOPBACK,
                BUNDLED_DB_PASSWORD_OVERRIDES, BUNDLED_DB_HEALTHCHECK, BUNDLED_DB_DEPLOY_URL_CASE)) {
            assertTrue(rules.keySet().equals(BUNDLED_DB_PORT.keySet()), () -> rules.keySet() + " != " + BUNDLED_DB_PORT.keySet());
        }
        List<String> unknown = bundledDatabaseViolations("sqlserver", "services:\n  db:\n", "");
        assertTrue(unknown.stream().anyMatch(message -> message.contains("판정이 없는 벤더")), unknown::toString);
    }

    private static List<String> bundledDatabaseViolations(String vendor, String base, String prod) {
        List<String> violations = new ArrayList<>();
        auditBundledDatabaseExposure(vendor, stripComments(base), stripComments(prod), violations);
        return violations;
    }

    /** JVM에 SIGTERM을 직접 전달하고 세 executor의 60초 drain 예산을 모두 보장한다. */
    private void auditApiShutdownDrain(String composeBaseSrc, String apiDockerfileSrc,
                                       String asyncConfigSrc,
                                       List<String> violations) {
        if (!apiDockerfileSrc.contains(API_EXEC_ENTRYPOINT)) {
            violations.add(API_DOCKERFILE + ": runtime ENTRYPOINT가 shell을 exec로 교체하지 않습니다 —"
                    + " JVM이 PID 1이어야 SIGTERM을 직접 받아 Spring graceful shutdown을 시작합니다.");
        }

        int logExecutorStart = asyncConfigSrc.indexOf("public Executor logExecutor()");
        int nextBean = logExecutorStart < 0 ? -1 : asyncConfigSrc.indexOf("@Bean", logExecutorStart + 1);
        String logExecutorMethod = logExecutorStart < 0
                ? ""
                : asyncConfigSrc.substring(logExecutorStart,
                        nextBean < 0 ? asyncConfigSrc.length() : nextBean);
        if (!logExecutorMethod.contains(LOG_EXECUTOR_DRAIN_SIGNAL)) {
            violations.add(ASYNC_CONFIG + ": logExecutor가 수락한 작업의 종료 대기 60초를 보장하지 않습니다 —"
                    + " SimpleAsyncTaskExecutor 기본값 0은 Spring context 종료 시 진행 중 로그 작업을 기다리지 않습니다.");
        }

        Matcher apiBlock = COMPOSE_API_BLOCK.matcher(composeBaseSrc);
        if (!apiBlock.find()) {
            violations.add(COMPOSE_BASE + ": api 서비스 블록을 분리할 수 없어 stop_grace_period를 판정할 수 없습니다.");
        } else {
            Matcher grace = COMPOSE_STOP_GRACE_SECONDS.matcher(apiBlock.group(1));
            if (!grace.find()) {
                violations.add(COMPOSE_BASE + ": api.stop_grace_period가 초 단위로 선언되지 않았습니다 —"
                        + " Compose 기본 10초는 직렬 종료 예산보다 짧습니다.");
            } else {
                long seconds = Long.parseLong(grace.group(1));
                if (seconds < MIN_API_STOP_GRACE_SECONDS) {
                    violations.add(COMPOSE_BASE + ": api.stop_grace_period=" + seconds + "s가 최소 종료 예산 "
                            + MIN_API_STOP_GRACE_SECONDS + "s보다 짧습니다 — accepted 비동기·HTTP 종료 작업이 유실될 수 있습니다.");
                }
            }
        }

        Matcher dbBlock = COMPOSE_DB_BLOCK.matcher(composeBaseSrc);
        if (!dbBlock.find()) {
            violations.add(COMPOSE_BASE + ": db 서비스 블록을 분리할 수 없어 stop_grace_period를 판정할 수 없습니다.");
        } else {
            Matcher dbGrace = COMPOSE_STOP_GRACE_SECONDS.matcher(dbBlock.group(1));
            if (!dbGrace.find()) {
                violations.add(COMPOSE_BASE + ": db.stop_grace_period가 초 단위로 선언되지 않았습니다 —"
                        + " Compose 기본 10초는 PostgreSQL checkpoint flush 대기에 짧습니다.");
            } else {
                long dbSeconds = Long.parseLong(dbGrace.group(1));
                if (dbSeconds < MIN_DB_STOP_GRACE_SECONDS) {
                    violations.add(COMPOSE_BASE + ": db.stop_grace_period=" + dbSeconds + "s가 최소 종료 예산 "
                            + MIN_DB_STOP_GRACE_SECONDS + "s보다 짧습니다 — PostgreSQL 정상 종료 전에 SIGKILL 될 수 있습니다.");
                }
            }
        }
    }

    @Test
    @DisplayName("[H5] docker-compose api·db stop_grace_period 가 직렬 종료·DB flush 예산보다 짧거나 누락되면 red")
    void composeStopGracePeriodRejectsUnderProvisionedFixtures() throws IOException {
        Path root = resolveRepoRoot();
        String composeBaseSrc = stripComments(HarnessSourceIndex.read(requireFile(root, COMPOSE_BASE)));
        String apiDockerfileSrc = stripComments(HarnessSourceIndex.read(requireFile(root, API_DOCKERFILE)));
        String asyncConfigSrc = stripComments(HarnessSourceIndex.read(requireFile(root, ASYNC_CONFIG)));

        List<String> valid = new ArrayList<>();
        auditApiShutdownDrain(composeBaseSrc, apiDockerfileSrc, asyncConfigSrc, valid);
        assertTrue(valid.isEmpty(), valid.toString());

        Map<String, String> broken = new LinkedHashMap<>();
        broken.put("api 200s", composeBaseSrc.replace("stop_grace_period: 320s", "stop_grace_period: 200s"));
        broken.put("db missing", composeBaseSrc.replace("    stop_grace_period: 60s\n", "")
                .replace("    stop_grace_period: 60s\r\n", ""));
        broken.put("db 10s", composeBaseSrc.replace("stop_grace_period: 60s", "stop_grace_period: 10s"));
        for (Map.Entry<String, String> entry : broken.entrySet()) {
            assertFalse(entry.getValue().equals(composeBaseSrc), entry.getKey() + " fixture did not mutate composeBaseSrc");
            List<String> violations = new ArrayList<>();
            auditApiShutdownDrain(entry.getValue(), apiDockerfileSrc, asyncConfigSrc, violations);
            assertFalse(violations.isEmpty(), entry.getKey() + " should produce a violation");
        }
    }

    /**
     * actuator 노출면. include 는 CSV 인라인 형식만 판정 가능하므로, 블록/리스트 형식으로 바뀌면
     * "판정 불가" 를 통과가 아니라 <b>위반</b>으로 처리한다(판정 불가를 그린으로 넘기면 게이트가 무의미해진다).
     */
    private void auditActuatorExposure(String label, Map<String, String> yaml, boolean required,
                                       List<String> violations) {
        String include = yaml.get(KEY_EXPOSURE_INCLUDE);
        if (include == null) {
            if (required) {
                violations.add(label + ": " + KEY_EXPOSURE_INCLUDE + " 키가 사라졌습니다 — 명시적 노출 허용목록이"
                        + " 없으면 노출면이 프레임워크 기본값에 맡겨집니다. 'health,info,metrics,prometheus' 형태로 복구하십시오.");
            }
        } else if (unquote(include).isEmpty()) {
            violations.add(label + ": " + KEY_EXPOSURE_INCLUDE + " 가 인라인 CSV 가 아닙니다(블록/리스트 형식)."
                    + " 이 게이트는 CSV 만 판정할 수 있으므로 판정 불가를 위반으로 처리합니다 — CSV 로 유지하십시오.");
        } else {
            for (String token : unquote(include).split(",")) {
                String t = token.trim().toLowerCase();
                if (!t.isEmpty() && FORBIDDEN_ACTUATOR_ENDPOINTS.contains(t)) {
                    violations.add(label + ": " + KEY_EXPOSURE_INCLUDE + " 에 '" + t + "' 가 포함되어 있습니다 —"
                            + " /actuator/env 는 DB 자격증명·ALGORITHM_KEY(PII 마스터키)를 그대로 덤프합니다."
                            + " 인가 실수 한 겹이면 전면 노출이므로 기본 노출면에서 제외하십시오.");
                }
            }
        }

        String showDetails = yaml.get(KEY_SHOW_DETAILS);
        if (showDetails == null) {
            if (required) {
                violations.add(label + ": " + KEY_SHOW_DETAILS + " 키가 사라졌습니다 —"
                        + " 'when_authorized' 로 명시하십시오(부재 시 의도가 소실됩니다).");
            }
        } else if ("always".equalsIgnoreCase(unquote(showDetails))) {
            violations.add(label + ": " + KEY_SHOW_DETAILS + " = always 입니다 — /actuator/health 는"
                    + " operation binding이 PUBLIC이어서 **미인증 접근이 허용**되므로 익명 사용자가 DB·디스크 컴포넌트"
                    + " 상세를 읽게 됩니다. 'when_authorized' 를 쓰십시오(컨테이너 healthcheck·CI 대기는 상태코드만 봅니다).");
        }
    }

    /**
     * base compose 는 <b>주입 지점만</b> 있어야 한다. 여기에 특정 프로파일을 하드코딩하면
     * CI e2e·ZAP 스캔·로컬 개발이 같은 스택을 쓰므로 전부 깨진다(prod 하드코딩 시 ALGORITHM_KEY
     * 무기본값 fail-fast 로 기동 불가, cookie.secure=true 로 http localhost 로그인 전멸).
     */
    /**
     * [J-1 · GAP-SEC-004] 신뢰 프록시 경계가 두 파일에서 정합한지 본다.
     *
     * <p>판정: ① Next 컨테이너가 egov-net 에서 고정 주소를 가지며, 그 주소는 서브넷 안이고 게이트웨이가 아니며
     * 동적 할당 구간 밖이다 ② 운영 {@code TRUSTED_PROXIES} 기본값은 그 주소 하나뿐이다
     * (서브넷·광역 대역·다른 주소를 넣으면 위조 표면, 빼면 전역 단일 버킷).
     */
    private void auditTrustedProxyBoundary(String composeBaseSrc, String composeProdSrc, List<String> violations) {
        violations.addAll(trustedProxyBoundaryViolations(composeBaseSrc, composeProdSrc));
    }

    static List<String> trustedProxyBoundaryViolations(String composeBaseSrc, String composeProdSrc) {
        List<String> violations = new ArrayList<>();
        Matcher subnet = COMPOSE_NET_SUBNET.matcher(composeBaseSrc);
        Matcher trusted = COMPOSE_TRUSTED_PROXIES.matcher(composeProdSrc);
        if (!subnet.find()) {
            violations.add(COMPOSE_BASE + ": egov-net 에 명시 subnet 이 없습니다 — 서브넷이 동적으로 배정되면"
                    + " 프록시 고정 주소를 둘 수 없어 신뢰 목록을 넓히는 것 외에 방법이 없어집니다(J-1).");
            return violations;
        }
        if (!trusted.find()) {
            violations.add(COMPOSE_PROD + ": TRUSTED_PROXIES 기본값 선언을 찾을 수 없습니다 —"
                    + " 이 한 줄이 레이트리밋 키·로그인 IP 제한·감사 IP 를 동시에 결정합니다.");
            return violations;
        }
        long[] net = cidr(subnet.group(1).trim());
        if (net == null) {
            violations.add(COMPOSE_BASE + ": egov-net subnet '" + subnet.group(1).trim() + "' 을 해석할 수 없습니다.");
            return violations;
        }
        Matcher gatewayMatch = COMPOSE_NET_GATEWAY.matcher(composeBaseSrc);
        Long gatewayValue = gatewayMatch.find() ? ipv4(gatewayMatch.group(1).trim()) : null;
        if (gatewayValue == null || !inRange(gatewayValue, net)) {
            violations.add(COMPOSE_BASE + ": egov-net 에 서브넷 안의 gateway 명시가 없습니다 — ip_range 를 주면 도커가"
                    + " 게이트웨이를 그 구간 첫 주소로 잡아, 어느 주소가 게이트웨이인지 설정만으로 알 수 없습니다.");
            return violations;
        }
        long gateway = gatewayValue;

        String frontendBlock = composeServiceBlock(composeBaseSrc, "frontend");
        Matcher address = frontendBlock == null ? null : COMPOSE_IPV4_ADDRESS.matcher(frontendBlock);
        if (address == null || !address.find()) {
            violations.add(COMPOSE_BASE + ": frontend 가 egov-net 에서 ipv4_address 고정 주소를 갖지 않습니다 —"
                    + " 프록시를 주소 하나로 특정할 수 없으면 서브넷 전체(게이트웨이 포함)를 신뢰하게 되고,"
                    + " 공개 포트 직접 요청이 게이트웨이 주소로 들어오는 환경에서 XFF 위조·IP 제한 우회가 열립니다(GAP-SEC-004).");
            return violations;
        }
        String proxy = address.group(1).trim();
        Long proxyValue = ipv4(proxy);
        if (proxyValue == null || !inRange(proxyValue, net)) {
            violations.add(COMPOSE_BASE + ": frontend 고정 주소 " + proxy + " 가 egov-net 서브넷 안에 있지 않습니다.");
        } else if (proxyValue == gateway || proxyValue == net[0] || proxyValue == net[1]) {
            violations.add(COMPOSE_BASE + ": frontend 고정 주소 " + proxy + " 가 네트워크·게이트웨이·브로드캐스트 주소입니다.");
        }
        Matcher ipRange = COMPOSE_NET_IP_RANGE.matcher(composeBaseSrc);
        if (!ipRange.find()) {
            violations.add(COMPOSE_BASE + ": egov-net 에 ip_range 가 없습니다 — 동적 할당이 고정 주소를 먼저 가져가면"
                    + " 프록시 컨테이너가 기동하지 못합니다. 고정 주소를 뺀 구간으로 동적 할당을 한정하십시오.");
        } else {
            long[] range = cidr(ipRange.group(1).trim());
            if (range == null || (proxyValue != null && inRange(proxyValue, range))) {
                violations.add(COMPOSE_BASE + ": ip_range(" + ipRange.group(1).trim() + ") 가 frontend 고정 주소 "
                        + proxy + " 를 포함하거나 해석되지 않습니다 — 다른 컨테이너가 같은 주소를 받을 수 있습니다.");
            }
        }

        String trustedValue = trusted.group(1).trim();
        List<String> entries = new ArrayList<>();
        for (String entry : trustedValue.split(",")) {
            if (!entry.isBlank()) {
                entries.add(entry.trim());
            }
        }
        String expected = proxy + "/32";
        if (!(entries.size() == 1 && (entries.get(0).equals(expected) || entries.get(0).equals(proxy)))) {
            violations.add(COMPOSE_PROD + ": TRUSTED_PROXIES 기본값(" + trustedValue + ") 은 frontend 고정 주소 하나("
                    + expected + ")여야 합니다 — 서브넷이나 다른 대역을 넣으면 도커 게이트웨이(" + longToIp(gateway)
                    + ") 같은 주소가 신뢰되어, 공개 포트 직접 요청의 X-Forwarded-For 위조로 로그인 기록 IP 와"
                    + " IP 제한이 우회됩니다(2026-09-14 리허설 실측). 프록시를 빼면 모든 클라이언트가 Next 주소 하나로 수렴합니다.");
        }
        return violations;
    }

    /** compose 최상위 services 아래 한 서비스 블록(두 칸 들여쓰기 키)의 원문. 주석 줄은 비운다. */
    private static String composeServiceBlock(String source, String service) {
        String[] lines = source.replace("\r\n", "\n").split("\n", -1);
        int start = -1;
        for (int i = 0; i < lines.length; i++) {
            if (lines[i].equals("  " + service + ":")) {
                start = i;
                break;
            }
        }
        if (start < 0) {
            return null;
        }
        StringBuilder block = new StringBuilder();
        for (int i = start + 1; i < lines.length; i++) {
            String line = lines[i];
            boolean comment = line.trim().startsWith("#");
            if (!line.isBlank() && !comment && !line.startsWith("   ")) {
                break;
            }
            block.append(comment ? "" : line).append('\n');
        }
        return block.toString();
    }

    /**
     * 운영 오버레이의 api·frontend·edge 는 비루트로 돌고 1024 미만 포트도 쓰지 않아 리눅스 권한이 필요 없다. 권한을
     * 모두 빼고(cap_drop ALL) setuid 로 권한을 얻지 못하게 하며(no-new-privileges), 메모리 상한을 둬 한 컨테이너의 누수가
     * 호스트 전체를 잠식하지 않게 한다. db 는 공식 이미지가 root 로 시작해 postgres 사용자로 바꾸므로 대상이 아니다.
     *
     * <p>api 힙은 상한에 비례하는 오버레이 고정 JVM 옵션이다. 이미지 기본값(-Xms512m -Xmx512m)은 상한을 따르지 않는다.
     * 호스트 환경에서 JVM 옵션을 받으면(${...}) -D·-javaagent 로 운영 설정의 fail-fast·datasource 경계를 우회하는 통로가
     * 된다 — 격리 릴리스 스모크가 JAVA_TOOL_OPTIONS 등을 대체 기동 설정으로 거부하는 것과 같은 이유다.
     */
    static List<String> prodContainerHardeningViolations(String composeProdSrc) {
        List<String> violations = new ArrayList<>();
        for (String service : List.of("api", "frontend", "edge")) {
            String block = composeServiceBlock(composeProdSrc, service);
            if (block == null) {
                violations.add(COMPOSE_PROD + ": " + service + " 서비스 블록이 없습니다 — 컨테이너 격리를 판정할 수 없습니다.");
                continue;
            }
            List<String> capDrop = composeListValue(block, "cap_drop");
            if (capDrop == null || !capDrop.contains("ALL")) {
                violations.add(COMPOSE_PROD + " " + service + ": cap_drop 에 ALL 이 없습니다 — 비루트 컨테이너에 쓰지 않는 리눅스 권한이 남습니다.");
            }
            List<String> securityOpt = composeListValue(block, "security_opt");
            if (securityOpt == null || !securityOpt.contains("no-new-privileges:true")) {
                violations.add(COMPOSE_PROD + " " + service + ": security_opt 에 no-new-privileges:true 가 없습니다 — setuid 실행 파일로 권한을 얻을 수 있습니다.");
            }
            if (!Pattern.compile("(?m)^    mem_limit:[ \\t]*\\S").matcher(block).find()) {
                violations.add(COMPOSE_PROD + " " + service + ": mem_limit 가 없습니다 — 한 컨테이너의 누수가 호스트 메모리 전체를 잠식합니다.");
            }
        }
        String api = composeServiceBlock(composeProdSrc, "api");
        if (api != null) {
            Matcher javaOpts = Pattern.compile("(?m)^      JAVA_OPTS:[ \\t]*(.*)$").matcher(api);
            if (!javaOpts.find()) {
                violations.add(COMPOSE_PROD + " api: JAVA_OPTS 가 없습니다 — 이미지 기본 고정 힙(512m)이 메모리 상한을 따르지 않습니다.");
            } else {
                String value = unquote(javaOpts.group(1).trim());
                if (value.contains("$")) {
                    violations.add(COMPOSE_PROD + " api: JAVA_OPTS 가 호스트 환경을 치환합니다('" + value + "') — JVM 옵션 주입 통로가 됩니다."
                            + " 오버레이 고정값으로 두고 메모리는 mem_limit 로 조정하십시오.");
                }
                if (!value.contains("-XX:MaxRAMPercentage=") || value.matches(".*-Xm[sx]\\S*.*")) {
                    violations.add(COMPOSE_PROD + " api: JAVA_OPTS('" + value + "')가 메모리 상한 비율 힙(-XX:MaxRAMPercentage)이 아닙니다.");
                }
            }
        }
        return violations;
    }

    /** 서비스 블록에서 키 하나의 목록 값. 인라인 {@code [a, b]} 와 다음 줄의 {@code - a} 를 모두 읽는다. 키가 없으면 null. */
    private static List<String> composeListValue(String block, String key) {
        String[] lines = block.split("\n", -1);
        String prefix = "    " + key + ":";
        for (int i = 0; i < lines.length; i++) {
            if (!lines[i].startsWith(prefix)) {
                continue;
            }
            String rest = lines[i].substring(prefix.length()).trim();
            List<String> values = new ArrayList<>();
            if (rest.startsWith("[") && rest.endsWith("]")) {
                for (String part : rest.substring(1, rest.length() - 1).split(",")) {
                    if (!part.isBlank()) {
                        values.add(unquote(part.trim()));
                    }
                }
                return values;
            }
            for (int j = i + 1; j < lines.length && lines[j].startsWith("      - "); j++) {
                values.add(unquote(lines[j].substring("      - ".length()).trim()));
            }
            return values;
        }
        return null;
    }

    private static Long ipv4(String value) {
        String[] parts = value.split("\\.");
        if (parts.length != 4) {
            return null;
        }
        long result = 0;
        for (String part : parts) {
            if (!part.matches("\\d{1,3}") || Integer.parseInt(part) > 255) {
                return null;
            }
            result = (result << 8) | Integer.parseInt(part);
        }
        return result;
    }

    /** CIDR → {네트워크 주소, 브로드캐스트 주소}. 해석할 수 없으면 null. */
    private static long[] cidr(String value) {
        String[] parts = value.split("/");
        Long base = parts.length == 2 ? ipv4(parts[0]) : null;
        if (base == null || !parts[1].matches("\\d{1,2}") || Integer.parseInt(parts[1]) > 32) {
            return null;
        }
        int prefix = Integer.parseInt(parts[1]);
        long mask = prefix == 0 ? 0 : (0xFFFFFFFFL << (32 - prefix)) & 0xFFFFFFFFL;
        long network = base & mask;
        return new long[] {network, network | (~mask & 0xFFFFFFFFL)};
    }

    private static boolean inRange(long value, long[] range) {
        return value >= range[0] && value <= range[1];
    }

    private static String longToIp(long value) {
        return ((value >> 24) & 255) + "." + ((value >> 16) & 255) + "." + ((value >> 8) & 255) + "." + (value & 255);
    }

    private void auditBaseProfileInjection(String composeBaseSrc, List<String> violations) {
        Matcher m = COMPOSE_PROFILES_ACTIVE.matcher(composeBaseSrc);
        if (!m.find()) {
            violations.add(COMPOSE_BASE + ": SPRING_PROFILES_ACTIVE 주입 지점이 없습니다 — 이것이 없으면"
                    + " 컨테이너는 무슨 짓을 해도 base 프로파일로만 기동하고 application-prod.yml 은 사문(死文)이 됩니다."
                    + " `SPRING_PROFILES_ACTIVE: ${SPRING_PROFILES_ACTIVE:-}` 를 api 서비스 environment 에 복구하십시오.");
            return;
        }
        String value = unquote(m.group(1).trim());
        if (!value.contains("${")) {
            violations.add(COMPOSE_BASE + ": SPRING_PROFILES_ACTIVE 가 '" + value + "' 로 하드코딩되었습니다 —"
                    + " 이 compose 는 CI e2e·주간 ZAP 스캔·로컬 개발이 공유하는 개발 스택입니다."
                    + " 기본값은 파라미터화(${SPRING_PROFILES_ACTIVE:-})로 두고 운영 형상은 " + COMPOSE_PROD + " 오버레이로 주입하십시오.");
        }
    }

    /** 운영 오버레이의 두 필수 조건: 프로파일 prod 고정 + base 의 datasource 고정 JSON 무력화. */
    private void auditProdOverlay(String composeProdSrc, List<String> violations) {
        Matcher profile = COMPOSE_PROFILES_ACTIVE.matcher(composeProdSrc);
        if (!profile.find()) {
            violations.add(COMPOSE_PROD + ": SPRING_PROFILES_ACTIVE 선언이 없습니다 — 오버레이의 존재 이유"
                    + "(prod 프로파일 활성화) 자체가 소멸했습니다.");
        } else {
            boolean hasProd = false;
            for (String token : unquote(profile.group(1).trim()).split(",")) {
                if ("prod".equals(token.trim())) {
                    hasProd = true;
                }
            }
            if (!hasProd) {
                violations.add(COMPOSE_PROD + ": SPRING_PROFILES_ACTIVE = '" + unquote(profile.group(1).trim())
                        + "' — 'prod' 가 활성 프로파일 목록에 없습니다. 이 오버레이로 배포해도"
                        + " application-prod.yml(무기본값 fail-fast·actuator 축소·쿠키 secure·swagger off)이 적용되지 않습니다.");
            }
        }

        Matcher saj = COMPOSE_APPLICATION_JSON.matcher(composeProdSrc);
        if (!saj.find()) {
            violations.add(COMPOSE_PROD + ": SPRING_APPLICATION_JSON 재정의가 없습니다 —"
                    + " Spring 외부화 설정 우선순위상 SPRING_APPLICATION_JSON 은 OS 환경변수와 application-prod.yml"
                    + " 보다 **상위**입니다. base compose 의 JSON 이 datasource 를 db:5432/egov/egov123 으로 못 박고"
                    + " 있으므로, 이 키를 통째로 교체하지 않으면 DB_URL 을 주입해도 조용히 무시된 채 개발 DB 에 붙습니다.");
        } else if (unquote(saj.group(1).trim()).isEmpty()) {
            violations.add(COMPOSE_PROD + ": SPRING_APPLICATION_JSON 의 값이 비어 있습니다 —"
                    + " compose 에서 값 없는 환경변수 키는 '호스트 환경변수 통과'를 의미하므로 base 의 datasource"
                    + " 고정 JSON 을 확실히 무력화하지 못합니다. 명시적 JSON 문자열로 교체하십시오.");
        }
    }

    /**
     * {@code spring.datasource.url} 부재는 기동 차단 결함이다. DataSource 는 Spring Boot 자동 설정이 {@code spring.datasource.url} 과
     * {@code spring.datasource.hikari.*} 로 만들며, 평평한 {@code jdbc-url} 은 읽히지 않는다.
     */
    private void auditDatasourceUrl(String label, Map<String, String> yaml, List<String> violations) {
        String url = yaml.get(KEY_DATASOURCE_URL);
        if (url == null || unquote(url).isEmpty()) {
            violations.add(label + ": " + KEY_DATASOURCE_URL + " 키가 없습니다 — Boot DataSourceAutoConfiguration 이"
                    + " 접속 주소를 못 받아 기동할 수 없습니다.");
        }
    }

    /** 수동 {@code @Bean DataSource} 는 hikari.* 바인딩을 조용히 무력화하므로 main 소스에서 금지한다. */
    private void auditNoManualDataSourceBean(Path root, List<String> violations) throws IOException {
        Path multiModule = root.resolve("api-server/src/main/java/nuri/api/config");
        Path configDir = Files.isDirectory(multiModule) ? multiModule : root.resolve("src/main/java/nuri/api/config");
        if (!Files.isDirectory(configDir)) {
            return;
        }
        for (Path file : HarnessSourceIndex.filesUnder(configDir, p -> p.toString().endsWith(".java"))) {
            String src = stripComments(HarnessSourceIndex.read(file));
            if ((src.contains("@Bean") && Pattern.compile("\\bDataSource\\s+\\w+\\s*\\(").matcher(src).find())
                    || src.contains("DataSourceBuilder.create()")) {
                violations.add(root.relativize(file).toString().replace('\\', '/')
                        + ": 수동 DataSource @Bean 이 있습니다 — Boot 표준 spring.datasource.hikari.* 바인딩을 덮어쓰면 풀 설정이 조용히 무시됩니다.");
            }
        }
    }

    /**
     * 관리 포트 분리 형상의 두 전제를 기계로 고정한다. [W1-12 보완]
     *
     * <p>{@code management.server.port} 분리는 두 가지를 <b>동시에</b> 요구한다. 하나라도 어긋나면
     * 분리 자체가 결함이 된다 — 실제로 2026-08-02 이행에서 둘 다 어긋났다.
     * <ol>
     *   <li><b>헬스체크 대상 이전</b>: 포트를 분리하면 {@code /actuator/**} 는 애플리케이션 포트에서
     *       <b>사라진다</b>. base compose 의 헬스체크({@code localhost:8080/actuator/health})를 그대로 두면
     *       운영 배포에서만 404 → retries 소진 → 컨테이너 영구 unhealthy → {@code service_healthy} 를
     *       기다리는 frontend 가 <b>기동하지 않는다</b>. 개발 스택은 포트를 안 나누므로 무증상이라
     *       로컬에서 절대 재현되지 않는다.</li>
     *   <li><b>호스트 미노출</b>: {@code ApiSecurityConfig} 가 분리 형상에서 {@code /actuator/prometheus} 를
     *       permitAll 로 여는 근거가 "이 포트는 컨테이너 네트워크 안에서만 보인다" 이다.
     *       compose 가 이 포트를 호스트에 매핑하는 순간 그 근거가 무너지고 <b>미인증 메트릭 공개</b>가 된다.</li>
     * </ol>
     * 두 전제는 서로 다른 파일(yml ↔ compose)에 흩어져 있어 사람 눈으로는 어긋나도 조용하다. 그래서 게이트로 묶는다.
     */
    private void auditManagementPortSeparation(Map<String, String> prod, String composeProdSrc,
                                               String composeBaseSrc, List<String> violations) {
        String raw = prod.get(KEY_MANAGEMENT_PORT);
        if (raw == null || unquote(raw).isEmpty()) {
            // 분리하지 않은 형상은 이 검사의 대상이 아니다(종전 동작). 단, 분리를 되돌렸다면
            // ApiSecurityConfig 의 permitAll 조건도 거짓이 되므로 인가가 자동으로 원복된다.
            return;
        }
        String port = resolvePlaceholderDefault(unquote(raw));
        if (port == null || !port.matches("\\d+")) {
            violations.add("application-prod.yml: " + KEY_MANAGEMENT_PORT + " 값 '" + unquote(raw)
                    + "' 에서 포트 숫자를 해석할 수 없습니다 — 판정 불가를 통과로 넘기면 아래 두 전제(헬스체크 이전·호스트 미노출)가"
                    + " vacuous 하게 통과합니다. 숫자 또는 ${VAR:숫자} 형태로 두십시오.");
            return;
        }

        // ── 전제 ①: prod 오버레이가 헬스체크를 관리 포트로 재정의했는가.
        Matcher hc = COMPOSE_HEALTHCHECK_ACTUATOR.matcher(composeProdSrc);
        boolean found = false;
        while (hc.find()) {
            found = true;
            if (!port.equals(hc.group(1))) {
                violations.add(COMPOSE_PROD + ": 헬스체크가 포트 " + hc.group(1) + " 의 /actuator/health 를 찌릅니다."
                        + " 그러나 " + KEY_MANAGEMENT_PORT + " = " + port + " 로 관리 엔드포인트가 분리되어 그 경로는"
                        + " 애플리케이션 포트에 존재하지 않습니다 → 영구 unhealthy → service_healthy 를 기다리는 서비스가"
                        + " 기동하지 않습니다. 헬스체크 URL 의 포트를 " + port + " 로 맞추십시오.");
            }
        }
        if (!found) {
            violations.add(COMPOSE_PROD + ": " + KEY_MANAGEMENT_PORT + " = " + port + " 로 관리 포트를 분리했는데"
                    + " 이 오버레이에 /actuator/health 헬스체크 재정의가 없습니다 — base compose 의 애플리케이션 포트"
                    + " 헬스체크를 그대로 상속하면 운영 배포에서만 404 로 영구 unhealthy 가 됩니다(개발 스택은 무증상).");
        }

        // ── 전제 ②: 어느 compose 도 이 포트를 호스트에 매핑하지 않았는가.
        for (Map.Entry<String, String> f : Map.of(COMPOSE_PROD, composeProdSrc, COMPOSE_BASE, composeBaseSrc).entrySet()) {
            Matcher pm = COMPOSE_HOST_PORT_MAPPING.matcher(f.getValue());
            while (pm.find()) {
                if (port.equals(pm.group(1)) || port.equals(pm.group(2))) {
                    violations.add(f.getKey() + ": 관리 포트 " + port + " 가 호스트로 매핑돼 있습니다('" + pm.group(0).trim()
                            + "') — ApiSecurityConfig 가 분리 형상에서 /actuator/prometheus 를 permitAll 로 여는 근거는"
                            + " **이 포트가 컨테이너 네트워크 안에서만 보인다**는 것입니다. 호스트에 노출하면 그 근거가 무너져"
                            + " 미인증 메트릭 공개가 됩니다. 스크레이퍼는 같은 네트워크 안에서 접근하게 하십시오.");
                }
            }
        }
    }

    private static final Pattern COMPOSE_OBSERVABILITY_MGMT_ADDRESS = Pattern.compile(
            "(?m)^\\s*MANAGEMENT_ADDRESS\\s*:\\s*\"?\\$\\{OBSERVABILITY_API_IP:-([0-9.]+)}\"?\\s*$");
    private static final Pattern COMPOSE_OBSERVABILITY_API_IP = Pattern.compile(
            "(?m)^\\s*ipv4_address\\s*:\\s*\"?\\$\\{OBSERVABILITY_API_IP:-([0-9.]+)}\"?\\s*$");
    private static final Pattern COMPOSE_ANY_MGMT_ADDRESS = Pattern.compile(
            "(?m)^\\s*MANAGEMENT_ADDRESS\\s*:(.*)$");

    /**
     * [2026-12-05] 관측 오버레이(docker-compose.observability.yml)가 api 의 관리 포트(9090)를
     * 0.0.0.0 으로 열어 egov-net 의 다른 컨테이너(frontend·edge·db)에 무인증 /actuator/prometheus 를
     * 노출하지 않는지 검증한다. api 는 obs-net 에만 부여한 고정 IP 에 바인딩되고, 그 서브넷은 egov-net 과
     * 겹치지 않으며, api healthcheck 도 같은 obs-net 고정 주소를 찔러야 한다.
     */
    static List<String> observabilityManagementIsolationViolations(String composeBaseSrc, String composeObsSrc) {
        List<String> violations = new ArrayList<>();
        String apiBlock = composeServiceBlock(composeObsSrc, "api");
        if (apiBlock == null) {
            violations.add(COMPOSE_OBSERVABILITY + ": 'api' 서비스 블록이 없습니다.");
            return violations;
        }
        Matcher anyMgmt = COMPOSE_ANY_MGMT_ADDRESS.matcher(apiBlock);
        if (anyMgmt.find()) {
            String rawValue = anyMgmt.group(1);
            if (rawValue.contains("0.0.0.0") || rawValue.contains("::")) {
                violations.add(COMPOSE_OBSERVABILITY + ": api.environment.MANAGEMENT_ADDRESS 가 모든 인터페이스("
                        + rawValue.trim() + ")를 열어 egov-net 컨테이너에 무인증 9090 을 노출합니다.");
            }
        }
        Matcher mgmtMatch = COMPOSE_OBSERVABILITY_MGMT_ADDRESS.matcher(apiBlock);
        String mgmtIp = mgmtMatch.find() ? mgmtMatch.group(1).trim() : null;
        if (mgmtIp == null) {
            violations.add(COMPOSE_OBSERVABILITY + ": api.environment.MANAGEMENT_ADDRESS 는 ${OBSERVABILITY_API_IP:-<ipv4>} 형식의 obs-net 고정 주소여야 합니다.");
        }

        Matcher staticIpMatch = COMPOSE_OBSERVABILITY_API_IP.matcher(apiBlock);
        String apiObsIp = staticIpMatch.find() ? staticIpMatch.group(1).trim() : null;
        if (apiObsIp == null) {
            violations.add(COMPOSE_OBSERVABILITY + ": api.networks.obs-net.ipv4_address 가 ${OBSERVABILITY_API_IP:-<ipv4>} 고정 주소를 갖지 않습니다.");
        } else if (mgmtIp != null && !mgmtIp.equals(apiObsIp)) {
            violations.add(COMPOSE_OBSERVABILITY + ": api MANAGEMENT_ADDRESS 기본값(" + mgmtIp
                    + ")과 obs-net ipv4_address(" + apiObsIp + ")가 일치하지 않습니다.");
        }

        Matcher hc = Pattern.compile("http://\\$\\{OBSERVABILITY_API_IP:-([0-9.]+)}:[^/]+/actuator/health").matcher(apiBlock);
        if (!hc.find()) {
            violations.add(COMPOSE_OBSERVABILITY + ": api.healthcheck 가 ${OBSERVABILITY_API_IP:-<ipv4>} 를 찌르지 않습니다(127.0.0.1 프로브는 실패합니다).");
        } else if (apiObsIp != null && !apiObsIp.equals(hc.group(1).trim())) {
            violations.add(COMPOSE_OBSERVABILITY + ": api.healthcheck 대상 IP(" + hc.group(1).trim()
                    + ")가 obs-net 고정 주소(" + apiObsIp + ")와 다릅니다.");
        }

        String networksSection = composeTopLevelSection(composeObsSrc, "networks");
        if (networksSection == null) {
            violations.add(COMPOSE_OBSERVABILITY + ": 최상위 networks 선언이 없습니다.");
            return violations;
        }
        Matcher obsSubnetMatch = Pattern.compile("(?m)^\\s*-\\s*subnet\\s*:\\s*(?:\\$\\{OBSERVABILITY_SUBNET:-)?([0-9./]+)}?\\s*$").matcher(networksSection);
        Matcher obsGatewayMatch = Pattern.compile("(?m)^\\s*gateway\\s*:\\s*(?:\\$\\{OBSERVABILITY_GATEWAY:-)?([0-9.]+)}?\\s*$").matcher(networksSection);
        Matcher obsRangeMatch = Pattern.compile("(?m)^\\s*ip_range\\s*:\\s*(?:\\$\\{OBSERVABILITY_IP_RANGE:-)?([0-9./]+)}?\\s*$").matcher(networksSection);

        long[] obsNet = obsSubnetMatch.find() ? cidr(obsSubnetMatch.group(1).trim()) : null;
        Long obsGateway = obsGatewayMatch.find() ? ipv4(obsGatewayMatch.group(1).trim()) : null;
        long[] obsRange = obsRangeMatch.find() ? cidr(obsRangeMatch.group(1).trim()) : null;
        if (obsNet == null || obsGateway == null || !inRange(obsGateway, obsNet) || obsRange == null) {
            violations.add(COMPOSE_OBSERVABILITY + ": obs-net networks IPAM(subnet·gateway·ip_range) 선언이 불완전합니다.");
            return violations;
        }
        Long apiIpValue = apiObsIp == null ? null : ipv4(apiObsIp);
        if (apiIpValue == null || !inRange(apiIpValue, obsNet) || apiIpValue.equals(obsGateway)
                || apiIpValue == obsNet[0] || apiIpValue == obsNet[1] || inRange(apiIpValue, obsRange)) {
            violations.add(COMPOSE_OBSERVABILITY + ": api obs-net 고정 주소(" + apiObsIp
                    + ")가 obs-net 서브넷 밖이거나 게이트웨이·동적 할당 구간과 겹칩니다.");
        }
        Matcher egovSubnetMatch = COMPOSE_NET_SUBNET.matcher(composeBaseSrc);
        if (egovSubnetMatch.find()) {
            long[] egovNet = cidr(egovSubnetMatch.group(1).trim());
            if (egovNet != null && !(obsNet[1] < egovNet[0] || obsNet[0] > egovNet[1])) {
                violations.add(COMPOSE_OBSERVABILITY + ": obs-net 서브넷(" + obsSubnetMatch.group(1).trim()
                        + ")이 egov-net(" + egovSubnetMatch.group(1).trim() + ")과 겹칩니다.");
            }
        }

        String blackboxBlock = composeServiceBlock(composeObsSrc, "blackbox-exporter");
        if (blackboxBlock == null) {
            violations.add(COMPOSE_OBSERVABILITY + ": 'blackbox-exporter' 서비스 블록이 없습니다.");
            return violations;
        }
        Matcher bbListen = Pattern.compile("--web\\.listen-address=\\$\\{OBSERVABILITY_BLACKBOX_IP:-([0-9.]+)}:9115").matcher(blackboxBlock);
        String bbIp = bbListen.find() ? bbListen.group(1).trim() : null;
        if (bbIp == null || blackboxBlock.contains("0.0.0.0") || blackboxBlock.contains("::")) {
            violations.add(COMPOSE_OBSERVABILITY + ": blackbox-exporter 는 ${OBSERVABILITY_BLACKBOX_IP:-<ipv4>}:9115 에만 바인딩해야 합니다.");
        }
        Matcher bbNetIp = Pattern.compile("(?m)^\\s*ipv4_address\\s*:\\s*\"?\\$\\{OBSERVABILITY_BLACKBOX_IP:-([0-9.]+)}\"?\\s*$").matcher(blackboxBlock);
        String bbObsIp = bbNetIp.find() ? bbNetIp.group(1).trim() : null;
        if (bbObsIp == null || (bbIp != null && !bbIp.equals(bbObsIp))) {
            violations.add(COMPOSE_OBSERVABILITY + ": blackbox-exporter listen 주소와 obs-net 고정 주소가 일치하지 않습니다.");
        } else {
            Long bbVal = ipv4(bbObsIp);
            if (bbVal == null || !inRange(bbVal, obsNet) || bbVal.equals(obsGateway) || bbVal == obsNet[0] || bbVal == obsNet[1]
                    || inRange(bbVal, obsRange) || (apiIpValue != null && bbVal.equals(apiIpValue))) {
                violations.add(COMPOSE_OBSERVABILITY + ": blackbox-exporter obs-net 고정 주소(" + bbObsIp + ")가 유효 구간 밖이거나 api/게이트웨이/동적 구간과 겹칩니다.");
            }
        }
        Matcher bbHc = Pattern.compile("http://\\$\\{OBSERVABILITY_BLACKBOX_IP:-([0-9.]+)}:9115/-/healthy").matcher(blackboxBlock);
        if (!bbHc.find() || (bbObsIp != null && !bbObsIp.equals(bbHc.group(1).trim()))) {
            violations.add(COMPOSE_OBSERVABILITY + ": blackbox-exporter healthcheck 대상 IP가 obs-net 고정 주소와 다릅니다.");
        }
        return violations;
    }

    private static String composeTopLevelSection(String source, String sectionName) {
        String[] lines = source.replace("\r\n", "\n").split("\n", -1);
        int start = -1;
        for (int i = 0; i < lines.length; i++) {
            if (lines[i].equals(sectionName + ":")) {
                start = i;
                break;
            }
        }
        if (start < 0) {
            return null;
        }
        StringBuilder section = new StringBuilder();
        for (int i = start + 1; i < lines.length; i++) {
            String line = lines[i];
            if (!line.isBlank() && !line.trim().startsWith("#") && !Character.isWhitespace(line.charAt(0))) {
                break;
            }
            section.append(line).append('\n');
        }
        return section.toString();
    }

    @Test
    @DisplayName("[2026-12-05 · H5] datasource 풀 설정은 Boot 표준 hikari.* 만 인정 — 평평한 키·hikari 키 누락은 red")
    void datasourcePoolKeysFollowBootStandardBinding() {
        Map<String, String> ok = new LinkedHashMap<>();
        ok.put(KEY_DATASOURCE_URL, "${DB_URL}");
        ok.put(KEY_CONNECTION_TIMEOUT, "3000");
        ok.put(KEY_MAX_POOL_SIZE, "20");
        ok.put(KEY_MIN_IDLE, "2");
        ok.put(KEY_POOL_NAME, "egov-hikaricp");
        List<String> clean = new ArrayList<>();
        auditDatasourceUrl("ok", ok, clean);
        auditConnectionTimeout(ok, clean);
        auditEffectiveHikariKeys(ok, ok, clean);
        assertTrue(clean.isEmpty(), clean::toString);

        for (String ignored : IGNORED_FLAT_DATASOURCE_KEYS) {
            Map<String, String> flat = new LinkedHashMap<>(ok);
            flat.put(ignored, "1");
            List<String> violations = new ArrayList<>();
            auditEffectiveHikariKeys(flat, ok, violations);
            assertFalse(violations.isEmpty(), ignored);
        }
        for (String required : List.of(KEY_DATASOURCE_URL, KEY_CONNECTION_TIMEOUT, KEY_MAX_POOL_SIZE, KEY_POOL_NAME)) {
            Map<String, String> missing = new LinkedHashMap<>(ok);
            missing.remove(required);
            List<String> violations = new ArrayList<>();
            auditDatasourceUrl("missing", missing, violations);
            auditConnectionTimeout(missing, violations);
            auditEffectiveHikariKeys(missing, ok, violations);
            assertFalse(violations.isEmpty(), required);
        }
    }

    @Test
    @DisplayName("[2026-12-05 · H5] observability 오버레이는 api 9090 을 obs-net 고정 IP 에만 바인딩한다")
    void observabilityOverlayRejectsBroadBindingAndSubnetDrift() throws IOException {
        Path root = resolveRepoRoot();
        Path obsPath = root.resolve(COMPOSE_OBSERVABILITY);
        if (ReusableHarnessProfile.current().projected() && !Files.isRegularFile(obsPath)) {
            return;
        }
        String baseSrc = stripComments(HarnessSourceIndex.read(requireFile(root, COMPOSE_BASE)));
        String obsSrc = stripComments(HarnessSourceIndex.read(requireFile(root, COMPOSE_OBSERVABILITY)));
        assertTrue(observabilityManagementIsolationViolations(baseSrc, obsSrc).isEmpty(),
                () -> observabilityManagementIsolationViolations(baseSrc, obsSrc).toString());

        Map<String, List<String>> broken = new LinkedHashMap<>();
        broken.put("0.0.0.0 바인딩", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replace("${OBSERVABILITY_API_IP:-172.29.0.10}", "${OBSERVABILITY_MANAGEMENT_ADDRESS:-0.0.0.0}")));
        broken.put("api 고정 IP 불일치", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replace("ipv4_address: \"${OBSERVABILITY_API_IP:-172.29.0.10}\"",
                        "ipv4_address: \"${OBSERVABILITY_API_IP:-172.29.0.11}\"")));
        broken.put("healthcheck 127.0.0.1 복귀", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replace("http://${OBSERVABILITY_API_IP:-172.29.0.10}:${MANAGEMENT_PORT:-9090}/actuator/health",
                        "http://127.0.0.1:9090/actuator/health")));
        broken.put("obs-net 서브넷과 egov-net 충돌", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replace("172.29.0.0/24", "172.28.0.0/24")
                        .replace("172.29.0.128/25", "172.28.0.128/25")
                        .replace("172.29.0.1", "172.28.0.1")
                        .replace("172.29.0.10", "172.28.0.11")));
        broken.put("obs-net ip_range 누락", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replaceFirst("(?m)^\\s*ip_range\\s*:.*\n", "")));
        broken.put("blackbox 0.0.0.0 바인딩", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replace("--web.listen-address=${OBSERVABILITY_BLACKBOX_IP:-172.29.0.11}:9115",
                        "--web.listen-address=0.0.0.0:9115")));
        broken.put("blackbox·api IP 충돌", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replace("172.29.0.11", "172.29.0.10")));
        broken.put("blackbox·게이트웨이 IP 충돌", observabilityManagementIsolationViolations(
                baseSrc, obsSrc.replace("172.29.0.11", "172.29.0.1")));

        broken.forEach((name, violations) -> assertFalse(violations.isEmpty(), name));
    }

    /**
     * 배포 스크립트가 prod 오버레이를 실제로 물고 있는지. [W0-04 보완 — 2026-08-03]
     *
     * <p>W0-04 가 만든 봉합 전체가 <b>"deploy.sh 가 오버레이를 계속 물고 있다"는 관행</b> 하나에 매달려 있다.
     * 그 한 줄이 지워지면 운영 배포가 조용히 base 프로파일로 되돌아간다 —
     * 쿠키 non-secure, swagger 노출, graceful shutdown 없음, dev 시드 로케이션, 그리고
     * 무기본값 fail-fast 가 통째로 무력화된다. 그런데 이 린터의 다른 모든 검사는 여전히 그린이다.
     *
     * <p>그것은 W0-04 가 원래 고치려던 결함(<b>잘 쓴 prod 설정을 배포 경로가 쓰지 않는다</b>)과
     * 정확히 같은 형태다. 관행을 게이트로 바꾼다.
     */
    private void auditDeployScriptUsesProdOverlay(Path root, List<String> violations) throws IOException {
        Path script = root.resolve(DEPLOY_SCRIPT);
        if (!Files.isRegularFile(script)) {
            violations.add(DEPLOY_SCRIPT + " 이 없습니다 — 이 검사가 조용히 사라지지 않도록 부재도 위반으로 다룹니다."
                    + " 배포 진입점을 옮겼다면 이 린터의 DEPLOY_SCRIPT 도 함께 갱신하십시오.");
            return;
        }
        String src = stripComments(HarnessSourceIndex.read(script));
        if (!src.contains(COMPOSE_PROD)) {
            violations.add(DEPLOY_SCRIPT + " 이 '" + COMPOSE_PROD + "' 를 참조하지 않습니다 —"
                    + " 오버레이 없이 배포하면 application-prod.yml(무기본값 fail-fast·actuator 축소·쿠키 secure·"
                    + "swagger off·graceful shutdown)이 **한 번도 적용되지 않습니다**. 잘 작성된 prod 설정을"
                    + " 배포 경로가 쓰지 않는 것이 이 저장소에서 가장 위험한 단일 지점이었습니다(W0-04).");
        }
    }

    /** {@code ${VAR:default}} 면 default 를, 아니면 값 자체를 돌려준다. */
    private String resolvePlaceholderDefault(String value) {
        Matcher m = PLACEHOLDER_DEFAULT.matcher(value);
        return m.matches() ? m.group(1).trim() : value;
    }

    /** Boot 표준 바인딩에서는 spring.datasource.hikari.connection-timeout 만 실효를 가진다. */
    private void auditConnectionTimeout(Map<String, String> base, List<String> violations) {
        String raw = base.get(KEY_CONNECTION_TIMEOUT);
        if (raw == null || unquote(raw).isEmpty()) {
            violations.add("application.yml: " + KEY_CONNECTION_TIMEOUT + " 키가 사라졌습니다 —"
                    + " 이 키가 없으면 실효값이 Hikari 기본 30초로 되돌아가고 커넥션 고갈이 대량 500 으로 표출됩니다.");
            return;
        }
        Long ms = parseMillis(unquote(raw));
        if (ms == null) {
            violations.add("application.yml: " + KEY_CONNECTION_TIMEOUT + " 값 '" + unquote(raw)
                    + "' 을 밀리초 정수로 해석할 수 없습니다 — HikariConfig.setConnectionTimeout(long) 은 ms 정수만"
                    + " 바인딩합니다. 숫자 또는 ${VAR:숫자} 형태로 두십시오(판정 불가는 통과가 아니라 위반입니다).");
        } else if (ms > MAX_CONNECTION_TIMEOUT_MS) {
            violations.add("application.yml: " + KEY_CONNECTION_TIMEOUT + " = " + ms + "ms 로 상한("
                    + MAX_CONNECTION_TIMEOUT_MS + "ms)을 초과합니다 — 커넥션 획득을 오래 붙들면 요청 스레드가 함께"
                    + " 묶여 장애가 전파됩니다. 상한을 늘려야 한다면 그 근거를 기록하고 값이 아니라 이 게이트를 함께 논의하십시오.");
        }
    }

    /** Boot 표준 바인딩에서 실제로 먹는 hikari.* 키와 보수적 풀 예산을 검증하고, 조용히 무시되는 평평한 키는 금지한다. */
    private void auditEffectiveHikariKeys(
            Map<String, String> base,
            Map<String, String> prod,
            List<String> violations) {
        for (Map.Entry<String, Map<String, String>> profile : Map.of(
                "application.yml", base,
                "application-prod.yml", prod).entrySet()) {
            profile.getValue().keySet().stream()
                    .filter(IGNORED_FLAT_DATASOURCE_KEYS::contains)
                    .forEach(key -> violations.add(profile.getKey() + ": 실효 없는 키 '" + key
                            + "' 가 있습니다 — Boot 자동 설정은 spring.datasource 바로 아래의 풀 키를"
                            + " 조용히 무시합니다. spring.datasource.hikari.* 로 옮기십시오."));
        }

        Long maxPool = parsePositiveConfig(base.get(KEY_MAX_POOL_SIZE), KEY_MAX_POOL_SIZE, violations);
        Long minIdle = parsePositiveConfig(base.get(KEY_MIN_IDLE), KEY_MIN_IDLE, violations);
        String poolName = base.get(KEY_POOL_NAME);
        if (poolName == null || unquote(poolName).isEmpty()) {
            violations.add("application.yml: " + KEY_POOL_NAME + " 키가 없습니다 — Prometheus 경보의 pool=\"egov-hikaricp\" 레이블이 사라집니다.");
        }
        if (maxPool != null && maxPool > MAX_POOL_SIZE) {
            violations.add("application.yml: " + KEY_MAX_POOL_SIZE + "=" + maxPool + "가 안전 상한("
                    + MAX_POOL_SIZE + ")을 넘습니다 — DB max_connections 예산 확인 없이 풀을 확장하지 마십시오.");
        }
        if (maxPool != null && minIdle != null && minIdle > maxPool) {
            violations.add("application.yml: minimum-idle(" + minIdle + ")가 maximum-pool-size("
                    + maxPool + ")보다 큽니다.");
        }
    }

    /** HTTP 파서 단계의 업로드 상한이 서비스 계층 제한보다 느슨해지거나 제거되는 회귀를 차단한다. */
    private void auditMultipartLimits(
            Map<String, String> base,
            Map<String, String> prod,
            List<String> violations) {
        for (Map.Entry<String, Map<String, String>> profile : Map.of(
                "application.yml", base,
                "application-prod.yml (effective)", effectiveConfig(base, prod)).entrySet()) {
            Long maxFile = parseDataSizeConfig(
                    profile.getKey(), KEY_MULTIPART_MAX_FILE_SIZE,
                    profile.getValue().get(KEY_MULTIPART_MAX_FILE_SIZE), violations);
            Long maxRequest = parseDataSizeConfig(
                    profile.getKey(), KEY_MULTIPART_MAX_REQUEST_SIZE,
                    profile.getValue().get(KEY_MULTIPART_MAX_REQUEST_SIZE), violations);

            if (maxFile != null && maxFile > MAX_MULTIPART_FILE_BYTES) {
                violations.add(profile.getKey() + ": " + KEY_MULTIPART_MAX_FILE_SIZE
                        + "가 10MiB 안전 상한을 초과합니다.");
            }
            if (maxRequest != null && maxRequest > MAX_MULTIPART_REQUEST_BYTES) {
                violations.add(profile.getKey() + ": " + KEY_MULTIPART_MAX_REQUEST_SIZE
                        + "가 50MiB 안전 상한을 초과합니다.");
            }
            if (maxFile != null && maxRequest != null && maxRequest < maxFile) {
                violations.add(profile.getKey() + ": 요청 업로드 상한이 단일 파일 상한보다 작아"
                        + " 정상적인 단일 파일 업로드도 파서 단계에서 거부됩니다.");
            }
        }
    }

    private Map<String, String> effectiveConfig(Map<String, String> base, Map<String, String> override) {
        Map<String, String> effective = new LinkedHashMap<>(base);
        effective.putAll(override);
        return effective;
    }

    private Long parseDataSizeConfig(
            String profile,
            String key,
            String raw,
            List<String> violations) {
        if (raw == null || unquote(raw).isEmpty()) {
            violations.add(profile + ": " + key + " 키가 없습니다 — 대용량 multipart 본문이"
                    + " 서비스 선검증 전에 메모리·임시 디스크를 소모할 수 있습니다.");
            return null;
        }
        String value = resolvePlaceholderDefault(unquote(raw)).trim().toUpperCase(Locale.ROOT);
        Matcher matcher = Pattern.compile("^(\\d+)(B|KB|MB|GB)?$").matcher(value);
        if (!matcher.matches()) {
            violations.add(profile + ": " + key + " 값 '" + value + "'을 데이터 크기로 해석할 수 없습니다.");
            return null;
        }
        long multiplier = switch (matcher.group(2) == null ? "B" : matcher.group(2)) {
            case "KB" -> 1024L;
            case "MB" -> 1024L * 1024;
            case "GB" -> 1024L * 1024 * 1024;
            default -> 1L;
        };
        try {
            return Math.multiplyExact(Long.parseLong(matcher.group(1)), multiplier);
        } catch (ArithmeticException | NumberFormatException exception) {
            violations.add(profile + ": " + key + " 값이 지원 범위를 초과합니다.");
            return null;
        }
    }

    private Long parsePositiveConfig(String raw, String key, List<String> violations) {
        if (raw == null || unquote(raw).isEmpty()) {
            violations.add("application.yml: " + key + " 키가 없습니다.");
            return null;
        }
        Long value = parseMillis(unquote(raw));
        if (value == null || value <= 0) {
            violations.add("application.yml: " + key + " 값 '" + unquote(raw)
                    + "' 은 양의 정수 또는 환경변수 기본값 형태여야 합니다.");
            return null;
        }
        return value;
    }

    // ---- 파싱 유틸 -------------------------------------------------------------------

    /**
     * YAML 을 {@code a.b.c -> value} 평면 맵으로 접는다. 들여쓰기 스택으로 문맥을 추적하므로
     * {@code spring.datasource.connection-timeout}(flat) 과 {@code spring.datasource.hikari.connection-timeout}
     * (nested) 을 혼동하지 않는다 — 정규식만으로 키를 찾으면 이 둘을 구분하지 못해 오탐이 난다.
     */
    private static Map<String, String> flattenYaml(Path file) throws IOException {
        Map<String, String> result = new LinkedHashMap<>();
        List<String> keyStack = new ArrayList<>();
        List<Integer> indentStack = new ArrayList<>();

        for (String rawLine : Files.readAllLines(file, StandardCharsets.UTF_8)) {
            String line = stripInlineComment(rawLine);
            if (line.isBlank()) {
                continue;
            }
            Matcher m = YAML_KEY.matcher(line);
            if (!m.matches()) {
                continue; // 시퀀스 항목·블록 스칼라 연속행 등 — 키 라인이 아니다
            }
            int indent = m.group(1).length();
            while (!indentStack.isEmpty() && indentStack.get(indentStack.size() - 1) >= indent) {
                indentStack.remove(indentStack.size() - 1);
                keyStack.remove(keyStack.size() - 1);
            }
            indentStack.add(indent);
            keyStack.add(m.group(2));
            result.put(String.join(".", keyStack), m.group(3).trim());
        }
        return result;
    }

    /** 라인 단위 주석 제거(따옴표 안의 '#' 은 보존). 오탐 = 거짓 red = 게이트 신뢰 붕괴이므로 상태 기계로 처리한다. */
    private static String stripComments(String src) {
        StringBuilder out = new StringBuilder(src.length());
        String[] lines = src.split("\r?\n", -1);
        for (int i = 0; i < lines.length; i++) {
            if (i > 0) {
                out.append('\n');
            }
            out.append(stripInlineComment(lines[i]));
        }
        return out.toString();
    }

    /** 따옴표 밖에 있고 줄 시작이거나 공백에 뒤따르는 첫 '#' 이후를 잘라낸다(YAML 주석 규칙). */
    private static String stripInlineComment(String line) {
        char quote = 0;
        for (int i = 0; i < line.length(); i++) {
            char c = line.charAt(i);
            if (quote != 0) {
                if (c == quote) {
                    quote = 0;
                }
                continue;
            }
            if (c == '"' || c == '\'') {
                quote = c;
                continue;
            }
            if (c == '#' && (i == 0 || Character.isWhitespace(line.charAt(i - 1)))) {
                return line.substring(0, i);
            }
        }
        return line;
    }

    /** 감싼 따옴표 1겹 제거 + 트림. */
    private static String unquote(String value) {
        String v = value.trim();
        if (v.length() >= 2
                && ((v.charAt(0) == '"' && v.charAt(v.length() - 1) == '"')
                || (v.charAt(0) == '\'' && v.charAt(v.length() - 1) == '\''))) {
            return v.substring(1, v.length() - 1).trim();
        }
        return v;
    }

    /** 숫자 또는 {@code ${VAR:숫자}} 를 ms 로 해석. 해석 불가면 null(호출부가 위반으로 처리). */
    private static Long parseMillis(String value) {
        String v = value.trim();
        Matcher placeholder = PLACEHOLDER_DEFAULT.matcher(v);
        if (placeholder.matches()) {
            v = placeholder.group(1).trim();
        }
        if (!v.matches("\\d+")) {
            return null;
        }
        try {
            return Long.valueOf(v);
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    List<String> prodErrorAndInfoExposureViolations(Map<String, String> base, Map<String, String> prod) {
        List<String> violations = new ArrayList<>();
        Map<String, String> effectiveProd = effectiveConfig(base, prod);
        checkProdEffectiveSetting(effectiveProd, "server.error.include-message", "never",
                "운영 오류 응답에 내부 예외 메시지가 노출됩니다.", violations);
        checkProdEffectiveSetting(effectiveProd, "server.error.whitelabel.enabled", "false",
                "운영 서버에서 기본 Whitelabel HTML 에러 페이지가 노출될 수 있습니다.", violations);
        checkProdEffectiveSetting(effectiveProd, "management.info.env.enabled", "false",
                "/actuator/info env 노출 설정이 활성화될 수 있습니다.", violations);
        return violations;
    }

    private void checkProdEffectiveSetting(
            Map<String, String> effectiveProd,
            String key,
            String expected,
            String impact,
            List<String> violations) {
        String raw = effectiveProd.get(key);
        String actual = raw == null
                ? ""
                : resolvePlaceholderDefault(unquote(raw)).trim().toLowerCase(Locale.ROOT);
        if (!expected.equals(actual)) {
            violations.add("application-prod.yml: " + key + " 실효값이 '" + expected + "' 가 아닙니다 ("
                    + (raw == null ? "<missing>" : raw) + ") — " + impact);
        }
    }

    @Test
    @DisplayName("운영 error 응답·info env 노출 차단 게이트는 완화 값을 즉시 거부한다")
    void prodErrorAndInfoExposureRejectsPermissiveValues() throws IOException {
        Path root = resolveRepoRoot();
        Map<String, String> base = flattenYaml(requireFile(root, APP_YML));
        Map<String, String> prod = flattenYaml(requireFile(root, APP_PROD_YML));
        assertTrue(prodErrorAndInfoExposureViolations(base, prod).isEmpty(),
                () -> prodErrorAndInfoExposureViolations(base, prod).toString());

        Map<String, String> missingErrorOverride = new LinkedHashMap<>(prod);
        missingErrorOverride.remove("server.error.include-message");
        assertFalse(prodErrorAndInfoExposureViolations(base, missingErrorOverride).isEmpty());

        Map<String, String> permissiveMessage = new LinkedHashMap<>(prod);
        permissiveMessage.put("server.error.include-message", "always");
        assertFalse(prodErrorAndInfoExposureViolations(base, permissiveMessage).isEmpty());

        Map<String, String> whitelabelOn = new LinkedHashMap<>(prod);
        whitelabelOn.put("server.error.whitelabel.enabled", "${WHITELABEL_ENABLED:true}");
        assertFalse(prodErrorAndInfoExposureViolations(base, whitelabelOn).isEmpty());

        Map<String, String> infoEnvOn = new LinkedHashMap<>(prod);
        infoEnvOn.put("management.info.env.enabled", "true");
        assertFalse(prodErrorAndInfoExposureViolations(base, infoEnvOn).isEmpty());
    }

    // ---- 경로 해석 -------------------------------------------------------------------

    /** 감사 대상 파일 존재를 강제한다 — 파일 부재를 조용히 skip 하면 그 자체가 false-green 이다. */
    private static Path requireFile(Path root, String repoRelative) {
        Path p = root.resolve(repoRelative);
        if (!Files.isRegularFile(p)) {
            fail("게이트 무결성 파손: 감사 대상 파일이 없습니다 — " + repoRelative + " (해석경로=" + p.toAbsolutePath()
                    + "). 이 파일의 소멸은 그 자체가 Wave 0 봉합의 원복입니다(특히 " + COMPOSE_PROD
                    + " 가 없으면 운영 배포는 개발 기본값으로 기동합니다).");
        }
        return p;
    }

    /** cwd 또는 상위에서 settings.gradle 을 가진 저장소 루트를 찾는다(IdentityAxisLinterTest 경로해석 관행). */
    private static Path resolveRepoRoot() {
        // [2026-08-31] 공용 인덱스에 위임 — 7개 사본의 로직 드리프트(무음 폴백 포함)를 제거했다.
        return HarnessSourceIndex.repoRoot();
    }
}
