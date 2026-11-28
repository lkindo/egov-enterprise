package nuri.api.harness;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.annotation.AnnotationCacheOperationSource;
import org.springframework.cache.annotation.CacheConfig;
import org.springframework.cache.annotation.CacheEvict;
import org.springframework.cache.annotation.CachePut;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.cache.annotation.SpringCacheAnnotationParser;
import org.springframework.cache.interceptor.CacheEvictOperation;
import org.springframework.cache.interceptor.CacheOperation;
import org.springframework.cache.interceptor.CachePutOperation;
import org.springframework.cache.interceptor.CacheableOperation;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.core.type.classreading.SimpleMetadataReaderFactory;
import org.springframework.util.ClassUtils;
import org.springframework.util.ReflectionUtils;
import org.springframework.util.ResourceUtils;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * 🧊 캐시 무효화 매트릭스 린터 — 횡단관심사 §2.C 의 **마지막 무게이트 영역**(캐싱) 봉합.
 *
 * <p>[근거] {@code docs/03-guides/cross-cutting-conventions.md} 요약표에서 6개 횡단관심사 중 <b>캐싱만
 * 집행 게이트가 0</b> 이었다. 그 공백에서 실제 결함이 살고 있었다 — {@code InstitutionCodeService} 에
 * {@code @CacheEvict("institutionCodes")} 가 있는데 그 이름을 <b>채우는 @Cacheable 이 저장소 어디에도
 * 없었다</b>. Caffeine 은 캐시 이름을 동적 생성하므로 이 애노테이션은 조용히 아무것도 하지 않으면서
 * "무효화하고 있다"는 거짓 안전감만 준다.
 *
 * <p>[왜 테스트로 못 잡는가] {@code CacheConfig} 가 {@code @Profile("!test")} 라 <b>테스트에서는 캐싱이
 * 아예 꺼져 있다.</b> 따라서 어떤 단위/통합 테스트도 캐시 배선 오류를 검출할 수 없다. 정적 게이트만이
 * 이 계열을 막는다.
 *
 * <p>[규칙 — 양방향 매트릭스]
 * <ul>
 *   <li><b>NO_EVICT</b>: {@code @Cacheable}/{@code @CachePut} 로 채우는데 {@code @CacheEvict} 가 없다
 *       → 쓰기 후에도 옛 값이 남는 <b>영구 stale</b>. (TTL 만으로 충분한 캐시는 {@link #TTL_ONLY_CACHES} 에 사유와 함께 등재)</li>
 *   <li><b>DEAD_EVICT</b>: {@code @CacheEvict} 하는데 그 이름을 채우는 곳이 없다 → 오타이거나 잔재.
 *       무효화가 <b>조용히 실패</b>하므로 증상은 "가끔 옛 데이터가 보인다" 로만 나타난다.</li>
 * </ul>
 *
 * <p>이 매트릭스는 캐시명 상수화 없이도 오타를 잡는다 — 오타난 이름은 한쪽 집합에만 나타나기 때문이다.
 * (상수화는 44개 애노테이션의 일괄 치환이라 AGENTS.md Evidence guardrails H4상 별도 판단 사항으로 남긴다.)
 *
 * <p>Spring 컨텍스트를 띄우지 않는 순수 정적 테스트(클래스패스 리플렉션).
 * pre-push 의 {@code :api-server:harnessTest} 로 기계강제된다.
 */
@Tag("governance-harness")
class CachingInvalidationMatrixLinterTest {

    private static final Logger log = LoggerFactory.getLogger(CachingInvalidationMatrixLinterTest.class);

    /**
     * [동결 2026-07-28] TTL 만으로 충분해 명시적 무효화를 두지 않는 캐시. **현재 없음.**
     * 추가하려면 "왜 stale 을 허용해도 되는가"를 사유로 남긴다 — 이 목록은 곧 "옛 값을 봐도 된다"는 선언이다(AGENTS.md Evidence guardrails H2).
     */
    private static final Set<String> TTL_ONLY_CACHES = Set.of();

    /** 게이트 무결성 하한 — 스캔이 조용히 비면 vacuous 통과가 되므로 모듈 소스·컴파일 클래스 전수 반사 완료를 확인한다. */
    private static final int MIN_SCANNED_CLASSES = 50;
    private static final String[] PRODUCTION_MODULES = {"foundation", "business-core", "business-app", "api-server"};

    @Test
    @DisplayName("🧊 캐시는 채우는 곳과 지우는 곳이 짝을 이룬다 (횡단관심사 §2.C · 캐싱)")
    void cachePopulationAndEvictionAreSymmetric() throws IOException {
        Path repoRoot = HarnessSourceIndex.repoRoot();
        Set<String> topLevelFromSources = discoverProductionTopLevelClasses(repoRoot);
        Set<String> rootPackages = extractRootPackages(topLevelFromSources);
        ClassLoader loader = getClass().getClassLoader();
        Set<String> compiledFromClasspath = discoverProductionCompiledClasses(repoRoot, rootPackages, loader);

        assertCompiledCoversSources(topLevelFromSources, compiledFromClasspath);

        Set<String> allExpected = new TreeSet<>(topLevelFromSources);
        allExpected.addAll(compiledFromClasspath);

        Map<String, Class<?>> classesByName = new LinkedHashMap<>();
        List<String> loadFailures = new ArrayList<>();

        for (String className : allExpected) {
            try {
                classesByName.put(className, Class.forName(className, false, loader));
            } catch (Throwable failure) {
                loadFailures.add(className + ": " + failure.getClass().getSimpleName());
            }
        }

        if (!loadFailures.isEmpty()) {
            fail("게이트 무결성 파손: 생산 클래스 로딩 실패 — " + loadFailures);
        }

        MatrixResult result = verifyCacheMatrix(classesByName.values());
        assertProductionCoverage(allExpected, result, MIN_SCANNED_CLASSES);

        log.info("✅ 캐시 무효화 매트릭스 정합: 반사 {}클래스(소스 톱레벨 {}, 클래스패스 {}), 캐시 {}종, 애노테이션 메서드 {}건, 불일치 0 (TTL 전용 {}종).",
                result.inspectedClasses(), topLevelFromSources.size(), compiledFromClasspath.size(),
                result.populated().size(), result.annotatedMethods(), TTL_ONLY_CACHES.size());
    }

    @Test
    @DisplayName("합성 불균형·모듈 누락·클래스 누락은 실제 게이트 검증 경로에서 붉게 실패한다 (H5)")
    void syntheticImbalanceAndCoverageGapsFailClosed(
            @TempDir Path tempRepo, @TempDir Path projectedRepo, @TempDir Path crlfProjectedRepo) throws IOException {
        assertThatThrownBy(() -> verifyCacheMatrix(List.of(NoEvictFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("NO_EVICT")
                .hasMessageContaining("orphanPopulate");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(DeadEvictFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("DEAD_EVICT")
                .hasMessageContaining("orphanEvict");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(ClassLevelCacheableFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("NO_EVICT")
                .hasMessageContaining("classOrphan");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(CacheConfigDefaultFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("NO_EVICT")
                .hasMessageContaining("configOrphan");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(MetaCacheableFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("NO_EVICT")
                .hasMessageContaining("metaOrphan");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(UnnamedCacheableFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("명시적 cacheNames");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(ParentCacheConfig.class, ChildCacheConfig.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("NO_EVICT")
                .hasMessageContaining("'old'");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(OverrideStore.class, OverridingStoreImpl.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("NO_EVICT")
                .hasMessageContaining("'old'");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(NonPublicEvictFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("비-public")
                .hasMessageContaining("evictPrivate");

        assertThatThrownBy(() -> verifyCacheMatrix(
                List.of(InheritedStore.class, InheritedBase.class, InheritedChild.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("NO_EVICT")
                .hasMessageContaining("'old'");

        assertThatThrownBy(() -> verifyCacheMatrix(
                List.of(AbstractParentPrivateEvict.class, AbstractParentConcreteChild.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("프록시가 가로채지 못하는")
                .hasMessageContaining("evict");

        assertThatThrownBy(() -> verifyCacheMatrix(
                List.of(InterfacePrivateEvict.class, InterfacePrivateEvictImpl.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("프록시가 가로채지 못하는")
                .hasMessageContaining("evict");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(StaticEvictFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("프록시가 가로채지 못하는")
                .hasMessageContaining("evictStatic");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(FinalMethodEvictFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("프록시가 가로채지 못하는")
                .hasMessageContaining("evictFinal");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(FinalClassEvictFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("final/enum 클래스");

        assertThatThrownBy(() -> verifyCacheMatrix(List.of(ClassLevelEvictWithFinalMethodFixture.class)))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("프록시가 가로채지 못하는")
                .hasMessageContaining("write");

        Files.createDirectories(tempRepo.resolve("foundation/src/main/java"));
        Files.createDirectories(tempRepo.resolve("business-core/src/main/java"));
        // business-app/src/main/java 의도적 누락
        assertThatThrownBy(() -> discoverProductionTopLevelClasses(tempRepo))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("소스 디렉터리가 없습니다")
                .hasMessageContaining("business-app");

        Files.createDirectories(tempRepo.resolve("business-app/src/main/java"));
        Files.createDirectories(tempRepo.resolve("api-server/src/main/java/nuri/sample"));
        Files.writeString(tempRepo.resolve("api-server/src/main/java/nuri/sample/MissingCompiled.java"), "class MissingCompiled {}");
        Set<String> tempTopLevel = discoverProductionTopLevelClasses(tempRepo);
        assertThat(tempTopLevel).contains("nuri.sample.MissingCompiled");
        assertThatThrownBy(() -> assertCompiledCoversSources(tempTopLevel, Set.of()))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("컴파일 클래스패스 스캔에서 누락")
                .hasMessageContaining("nuri.sample.MissingCompiled");

        assertThat(isProductionClassLocation("build/classes/java/main/nuri/Foo.class")).isTrue();
        assertThat(isProductionClassLocation("api-server/build/classes/java/main/nuri/Foo.class")).isTrue();
        assertThat(isProductionClassLocation("business-core/build/libs/business-core-1.0.0.jar")).isTrue();
        assertThat(isProductionClassLocation("api-server/build/classes/java/test/nuri/FooTest.class")).isFalse();
        assertThat(isProductionClassLocation("build/classes/java/fixtures/nuri/Fixture.class")).isFalse();
        assertThat(isProductionClassLocation("business-core/build/libs/business-core-1.0.0-test-fixtures.jar")).isFalse();
        assertThat(isProductionClassLocation("migration-tool/build/classes/java/main/nuri/Mig.class")).isFalse();

        assertThatThrownBy(() -> assertProductionCoverage(
                Set.of(PairedFixture.class.getName()),
                inspect(List.of(PairedFixture.class)),
                MIN_SCANNED_CLASSES))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("예상 하한");

        assertThatThrownBy(() -> assertProductionCoverage(
                Set.of(PairedFixture.class.getName(), "nuri.sample.MissingCompiled"),
                inspect(List.of(PairedFixture.class)),
                1))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("nuri.sample.MissingCompiled");

        MatrixResult paired = verifyCacheMatrix(List.of(PairedFixture.class));
        assertThat(paired.populated()).containsKey("paired");
        assertThat(paired.evicted()).containsKey("paired");

        // 투영 생성물(core 등) 재체크아웃 시 표지·해시·retained 전수 대조를 통과하고, 빈 모듈만 생략되며, 개별 파일/표지 불일치는 실패한다.
        Files.createDirectories(projectedRepo.resolve("config/modules"));
        Files.createDirectories(projectedRepo.resolve("config/governance"));
        String presetsJson = "{\"active\":\"core\",\"presets\":[{\"id\":\"core\",\"domains\":[]}]}";
        Files.writeString(projectedRepo.resolve("config/modules/presets.json"), presetsJson);
        String presetsHash = sha256Hex(presetsJson.getBytes(StandardCharsets.UTF_8));
        String lockJson = "{\"profile\":\"core\",\"sourceCommit\":\"abc123\",\"composition\":{\"resolvedDomains\":[]},\"java\":{\"excludedDomains\":[\"board\"]}}";
        Files.writeString(projectedRepo.resolve("reusable-base-lock.json"), lockJson);
        String keptManifest = "{\"schemaVersion\":2,\"profile\":\"core\",\"domains\":[],\"excludedDomains\":[\"board\"],"
                + "\"sourceCommit\":\"abc123\",\"presetsSha256\":\"" + presetsHash + "\","
                + "\"retained\":[{\"path\":\"api-server/src/main/java/nuri/sample/Kept.java\"}]}";
        Files.writeString(projectedRepo.resolve("config/governance/reusable-harness-profile.json"), keptManifest);
        Files.createDirectories(projectedRepo.resolve("api-server/src/main/java/nuri/sample"));
        Files.writeString(projectedRepo.resolve("api-server/src/main/java/nuri/sample/Kept.java"), "class Kept {}");
        assertThat(discoverProductionTopLevelClasses(projectedRepo)).containsExactly("nuri.sample.Kept");

        // 디렉터리는 존재해도 retained 개별 파일이 하나 누락되면 실패한다.
        String missingFileManifest = "{\"schemaVersion\":2,\"profile\":\"core\",\"domains\":[],\"excludedDomains\":[\"board\"],"
                + "\"sourceCommit\":\"abc123\",\"presetsSha256\":\"" + presetsHash + "\","
                + "\"retained\":[{\"path\":\"api-server/src/main/java/nuri/sample/Kept.java\"},"
                + "{\"path\":\"api-server/src/main/java/nuri/sample/DroppedRetained.java\"}]}";
        Files.writeString(projectedRepo.resolve("config/governance/reusable-harness-profile.json"), missingFileManifest);
        assertThatThrownBy(() -> discoverProductionTopLevelClasses(projectedRepo))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("retained")
                .hasMessageContaining("DroppedRetained.java");

        // 서로 다른 profile 표지가 섞이면 실패한다.
        Files.writeString(projectedRepo.resolve("config/governance/reusable-harness-profile.json"), keptManifest);
        Files.writeString(projectedRepo.resolve("reusable-base-lock.json"),
                "{\"profile\":\"enterprise\",\"sourceCommit\":\"abc123\",\"composition\":{\"resolvedDomains\":[]},\"java\":{\"excludedDomains\":[\"board\"]}}");
        assertThatThrownBy(() -> discoverProductionTopLevelClasses(projectedRepo))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("표지");

        // sourceCommit 이 manifest 와 lock 양쪽 모두에서 누락되면 실패한다.
        Files.writeString(projectedRepo.resolve("reusable-base-lock.json"),
                "{\"profile\":\"core\",\"composition\":{\"resolvedDomains\":[]},\"java\":{\"excludedDomains\":[\"board\"]}}");
        Files.writeString(projectedRepo.resolve("config/governance/reusable-harness-profile.json"),
                "{\"schemaVersion\":2,\"profile\":\"core\",\"domains\":[],\"excludedDomains\":[\"board\"],"
                        + "\"presetsSha256\":\"" + presetsHash + "\","
                        + "\"retained\":[{\"path\":\"api-server/src/main/java/nuri/sample/Kept.java\"}]}");
        assertThatThrownBy(() -> discoverProductionTopLevelClasses(projectedRepo))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("sourceCommit");

        // retained 가 있는 모듈 디렉터리가 통째로 누락되면 실패한다.
        Files.writeString(projectedRepo.resolve("reusable-base-lock.json"), lockJson);
        Files.writeString(projectedRepo.resolve("config/governance/reusable-harness-profile.json"),
                "{\"schemaVersion\":2,\"profile\":\"core\",\"domains\":[],\"excludedDomains\":[\"board\"],"
                        + "\"sourceCommit\":\"abc123\",\"presetsSha256\":\"" + presetsHash + "\","
                        + "\"retained\":[{\"path\":\"business-app/src/main/java/nuri/sample/AppFile.java\"}]}");
        assertThatThrownBy(() -> discoverProductionTopLevelClasses(projectedRepo))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("소스 디렉터리가 없습니다")
                .hasMessageContaining("business-app");

        // presetsSha256 해시 불일치 시 실패한다.
        Files.writeString(projectedRepo.resolve("config/governance/reusable-harness-profile.json"),
                "{\"schemaVersion\":2,\"profile\":\"core\",\"domains\":[],\"excludedDomains\":[\"board\"],"
                        + "\"sourceCommit\":\"abc123\",\"presetsSha256\":\"0000\","
                        + "\"retained\":[{\"path\":\"api-server/src/main/java/nuri/sample/Kept.java\"}]}");
        assertThatThrownBy(() -> discoverProductionTopLevelClasses(projectedRepo))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("해시가 일치하지 않습니다");

        // Windows core.autocrlf=true 체크아웃으로 presets.json 이 CRLF 가 되어도 LF 기준 해시와 일치하면 통과한다.
        String presetsLf = "{\n  \"active\": \"core\",\n  \"presets\": [{\"id\": \"core\", \"domains\": []}]\n}\n";
        String presetsLfHash = sha256Hex(presetsLf.getBytes(StandardCharsets.UTF_8));
        Files.createDirectories(crlfProjectedRepo.resolve("config/modules"));
        Files.createDirectories(crlfProjectedRepo.resolve("config/governance"));
        Files.writeString(crlfProjectedRepo.resolve("config/modules/presets.json"), presetsLf.replace("\n", "\r\n"));
        Files.writeString(crlfProjectedRepo.resolve("reusable-base-lock.json"), lockJson);
        Files.writeString(crlfProjectedRepo.resolve("config/governance/reusable-harness-profile.json"),
                "{\"schemaVersion\":2,\"profile\":\"core\",\"domains\":[],\"excludedDomains\":[\"board\"],"
                        + "\"sourceCommit\":\"abc123\",\"presetsSha256\":\"" + presetsLfHash + "\","
                        + "\"retained\":[{\"path\":\"api-server/src/main/java/nuri/sample/KeptCrlf.java\"}]}");
        Files.createDirectories(crlfProjectedRepo.resolve("api-server/src/main/java/nuri/sample"));
        Files.writeString(crlfProjectedRepo.resolve("api-server/src/main/java/nuri/sample/KeptCrlf.java"), "class KeptCrlf {}");
        assertThat(discoverProductionTopLevelClasses(crlfProjectedRepo)).containsExactly("nuri.sample.KeptCrlf");
    }

    private record ProjectionExpectation(boolean projected, Set<String> requiredModules, Set<String> retainedPaths) {}

    private static Set<String> discoverProductionTopLevelClasses(Path repoRoot) throws IOException {
        ProjectionExpectation expectation = readProjectionExpectation(repoRoot);
        Set<String> topLevelFromSources = new TreeSet<>();
        Set<String> actualSourcePaths = new TreeSet<>();
        for (String module : PRODUCTION_MODULES) {
            Path sourceRoot = repoRoot.resolve(module).resolve("src/main/java").toAbsolutePath().normalize();
            if (!Files.isDirectory(sourceRoot)) {
                if (expectation.requiredModules().contains(module)) {
                    fail("게이트 무결성 파손: 생산 모듈 소스 디렉터리가 없습니다 — " + sourceRoot);
                }
                continue;
            }
            for (Path javaFile : HarnessSourceIndex.javaSources(sourceRoot)) {
                String relUnix = sourceRoot.relativize(javaFile).toString().replace('\\', '/');
                actualSourcePaths.add(module + "/src/main/java/" + relUnix);
                String fileName = javaFile.getFileName().toString();
                if ("package-info.java".equals(fileName) || "module-info.java".equals(fileName)) {
                    continue;
                }
                String relative = relUnix.replace('/', '.');
                if (relative.endsWith(".java")) {
                    topLevelFromSources.add(relative.substring(0, relative.length() - ".java".length()));
                }
            }
        }
        if (expectation.projected() && !expectation.retainedPaths().equals(actualSourcePaths)) {
            Set<String> missing = new TreeSet<>(expectation.retainedPaths());
            missing.removeAll(actualSourcePaths);
            Set<String> unknown = new TreeSet<>(actualSourcePaths);
            unknown.removeAll(expectation.retainedPaths());
            fail("게이트 무결성 파손: 투영 retained 소스와 실제 디스크 소스가 일치하지 않습니다 — missing="
                    + missing + ", unknown=" + unknown);
        }
        return topLevelFromSources;
    }

    private static ProjectionExpectation readProjectionExpectation(Path repoRoot) throws IOException {
        Path presetsPath = repoRoot.resolve("config/modules/presets.json");
        Path lockPath = repoRoot.resolve("reusable-base-lock.json");
        Path profilePath = repoRoot.resolve("config/governance/reusable-harness-profile.json");

        ObjectMapper mapper = JsonMapper.builder().configureForJackson2().build();
        JsonNode presets = Files.isRegularFile(presetsPath) ? mapper.readTree(presetsPath.toFile()) : null;
        boolean presetsMarked = presets != null && !presets.path("active").isMissingNode();
        boolean lockExists = Files.exists(lockPath);
        boolean profileExists = Files.exists(profilePath);

        if (!presetsMarked && !lockExists && !profileExists) {
            return new ProjectionExpectation(false, Set.of(PRODUCTION_MODULES), Set.of());
        }
        if (!presetsMarked || !lockExists || !profileExists) {
            fail("게이트 무결성 파손: 투영 저장소 표지가 불완전합니다 — active=" + presetsMarked
                    + ", lock=" + lockExists + ", profile=" + profileExists);
        }

        JsonNode manifest = mapper.readTree(profilePath.toFile());
        JsonNode lock = mapper.readTree(lockPath.toFile());
        String profile = manifest.path("profile").asString("");
        JsonNode activePresets = presets.path("presets");
        JsonNode activeDomainArray = activePresets.path(0).path("domains");
        JsonNode manifestDomainArray = manifest.path("domains");
        JsonNode lockDomainArray = lock.path("composition").path("resolvedDomains");
        JsonNode manifestExcludedArray = manifest.path("excludedDomains");
        JsonNode lockExcludedArray = lock.path("java").path("excludedDomains");
        JsonNode manifestCommit = manifest.path("sourceCommit");
        JsonNode lockCommit = lock.path("sourceCommit");

        if (!manifestCommit.isString()
                || manifestCommit.asString("").isBlank()
                || !lockCommit.isString()
                || !manifestCommit.asString("").equals(lockCommit.asString(""))) {
            fail("게이트 무결성 파손: 투영 표지·잠금의 sourceCommit 이 누락되었거나 일치하지 않습니다.");
        }
        if (!activeDomainArray.isArray()
                || !manifestDomainArray.isArray()
                || !lockDomainArray.isArray()
                || !manifestExcludedArray.isArray()
                || !lockExcludedArray.isArray()) {
            fail("게이트 무결성 파손: 투영 표지·잠금의 도메인 배열 필드가 누락되었거나 잘못되었습니다.");
        }
        Set<String> activeDomains = new TreeSet<>();
        for (JsonNode domain : activeDomainArray) {
            if (!domain.isString() || domain.asString("").isBlank()) {
                fail("게이트 무결성 파손: 투영 프리셋 도메인 값이 잘못되었습니다.");
            }
            activeDomains.add(domain.asString(""));
        }
        Set<String> recordedDomains = new TreeSet<>();
        for (JsonNode domain : manifestDomainArray) {
            if (!domain.isString() || domain.asString("").isBlank()) {
                fail("게이트 무결성 파손: 투영 프로필 도메인 값이 잘못되었습니다.");
            }
            recordedDomains.add(domain.asString(""));
        }
        if (!manifest.path("schemaVersion").isIntegralNumber()
                || manifest.path("schemaVersion").asInt() != 2
                || !manifest.path("profile").isString()
                || profile.isBlank()
                || !presets.path("active").isString()
                || !profile.equals(presets.path("active").asString(""))
                || !activePresets.isArray()
                || activePresets.size() != 1
                || !activePresets.path(0).path("id").isString()
                || !profile.equals(activePresets.path(0).path("id").asString(""))
                || !lock.path("profile").isString()
                || !profile.equals(lock.path("profile").asString(""))
                || !manifestDomainArray.equals(lockDomainArray)
                || !activeDomains.equals(recordedDomains)
                || !manifestExcludedArray.equals(lockExcludedArray)) {
            fail("게이트 무결성 파손: 투영 표지·잠금·프로필 범위가 서로 일치하지 않습니다.");
        }
        String digest = sha256Hex(HarnessSourceIndex.read(presetsPath)
                .replace("\r\n", "\n")
                .getBytes(StandardCharsets.UTF_8));
        if (!digest.equals(manifest.path("presetsSha256").asString(""))) {
            fail("게이트 무결성 파손: 투영 presets.json 해시가 일치하지 않습니다.");
        }
        JsonNode retained = manifest.path("retained");
        if (!retained.isArray() || retained.isEmpty()) {
            fail("게이트 무결성 파손: 투영 프로필의 retained 목록이 비어 있거나 잘못되었습니다 — " + profilePath);
        }
        Set<String> retainedPaths = new TreeSet<>();
        Set<String> requiredModules = new TreeSet<>();
        Path normalizedRoot = repoRoot.normalize();
        for (JsonNode row : retained) {
            String path = row.path("path").asString("");
            Path resolved = repoRoot.resolve(path).normalize();
            if (path.isBlank() || !resolved.startsWith(normalizedRoot) || !retainedPaths.add(path)) {
                fail("게이트 무결성 파손: 투영 retained 경로가 잘못되었거나 중복되었습니다 — " + path);
            }
            for (String module : PRODUCTION_MODULES) {
                if (path.startsWith(module + "/src/main/java/")) {
                    requiredModules.add(module);
                    break;
                }
            }
        }
        return new ProjectionExpectation(true, requiredModules, retainedPaths);
    }

    private static String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static Set<String> extractRootPackages(Set<String> topLevelClasses) {
        Set<String> rootPackages = new TreeSet<>();
        for (String fqcn : topLevelClasses) {
            int dot = fqcn.indexOf('.');
            if (dot <= 0) {
                fail("게이트 무결성 파손: 패키지 없는 생산 클래스는 지원하지 않습니다 — " + fqcn);
            }
            rootPackages.add(fqcn.substring(0, dot));
        }
        return rootPackages;
    }

    private static Set<String> discoverProductionCompiledClasses(
            Path repoRoot, Set<String> rootPackages, ClassLoader loader) throws IOException {
        Path canonicalRepoRoot = toRealOrNormalized(repoRoot);
        PathMatchingResourcePatternResolver resolver = new PathMatchingResourcePatternResolver(loader);
        SimpleMetadataReaderFactory metadataReaderFactory = new SimpleMetadataReaderFactory(loader);
        Set<String> compiledClasses = new TreeSet<>();

        for (String rootPackage : rootPackages) {
            Resource[] resources = resolver.getResources("classpath*:" + rootPackage + "/**/*.class");
            for (Resource resource : resources) {
                String filename = resource.getFilename();
                if (filename == null || "package-info.class".equals(filename) || "module-info.class".equals(filename)) {
                    continue;
                }
                Path backingPath = toRealOrNormalized(backingPathOf(resource));
                if (!backingPath.startsWith(canonicalRepoRoot)) {
                    continue;
                }
                String relativeUnixPath = canonicalRepoRoot.relativize(backingPath).toString().replace('\\', '/');
                if (!isProductionClassLocation(relativeUnixPath)) {
                    continue;
                }
                compiledClasses.add(metadataReaderFactory.getMetadataReader(resource).getClassMetadata().getClassName());
            }
        }
        return compiledClasses;
    }

    private static Path backingPathOf(Resource resource) throws IOException {
        URL url = resource.getURL();
        try {
            if (ResourceUtils.isJarURL(url)) {
                return Paths.get(ResourceUtils.extractArchiveURL(url).toURI());
            }
            return Paths.get(url.toURI());
        } catch (URISyntaxException e) {
            throw new IOException("클래스패스 리소스 URI 해석 실패: " + url, e);
        }
    }

    private static Path toRealOrNormalized(Path path) throws IOException {
        Path normalized = path.toAbsolutePath().normalize();
        return Files.exists(normalized) ? normalized.toRealPath() : normalized;
    }

    private static boolean isProductionClassLocation(String relativeUnixPath) {
        if (relativeUnixPath.startsWith("build/classes/java/main/")) {
            return true;
        }
        for (String module : PRODUCTION_MODULES) {
            if (relativeUnixPath.startsWith(module + "/build/classes/java/main/")) {
                return true;
            }
            if (relativeUnixPath.startsWith(module + "/build/libs/")
                    && relativeUnixPath.endsWith(".jar")
                    && !relativeUnixPath.contains("test-fixtures")
                    && !relativeUnixPath.contains("testFixtures")
                    && !relativeUnixPath.endsWith("-tests.jar")
                    && !relativeUnixPath.endsWith("-sources.jar")
                    && !relativeUnixPath.endsWith("-javadoc.jar")) {
                return true;
            }
        }
        return false;
    }

    private static void assertCompiledCoversSources(
            Set<String> topLevelFromSources, Set<String> compiledFromClasspath) {
        Set<String> missingFromClasspath = new TreeSet<>(topLevelFromSources);
        missingFromClasspath.removeAll(compiledFromClasspath);
        if (!missingFromClasspath.isEmpty()) {
            fail("게이트 무결성 파손: 생산 소스 클래스가 컴파일 클래스패스 스캔에서 누락되었습니다 — " + missingFromClasspath);
        }
    }

    private static void assertProductionCoverage(
            Set<String> expectedProductionClasses, MatrixResult result, int minExpectedClasses) {
        if (expectedProductionClasses.size() < minExpectedClasses || result.inspectedClasses() < minExpectedClasses) {
            fail("게이트 무결성 파손: 생산 스캔 클래스(예상=" + expectedProductionClasses.size()
                    + ", 반사=" + result.inspectedClasses() + ")가 예상 하한(" + minExpectedClasses + ") 미만입니다.");
        }
        Set<String> missing = new TreeSet<>(expectedProductionClasses);
        missing.removeAll(result.inspectedNames());
        if (!missing.isEmpty()) {
            fail("게이트 무결성 파손: 생산 클래스가 캐시 매트릭스 검사에서 누락되었습니다 — " + missing);
        }
    }

    private static MatrixResult verifyCacheMatrix(Collection<Class<?>> classes) {
        MatrixResult result = inspect(classes);
        if (!result.noEvict().isEmpty() || !result.deadEvict().isEmpty()) {
            StringBuilder sb = new StringBuilder();
            sb.append("🧊 [CACHE MATRIX] 캐시 채움↔무효화 짝이 맞지 않습니다:\n");
            for (String c : result.noEvict()) {
                sb.append("  - NO_EVICT   '").append(c).append("' — 채우는 곳 ")
                  .append(result.populated().get(c)).append(" / 지우는 곳 없음 → 쓰기 후에도 옛 값이 남습니다.\n");
            }
            for (String c : result.deadEvict()) {
                sb.append("  - DEAD_EVICT '").append(c).append("' — 지우는 곳 ")
                  .append(result.evicted().get(c)).append(" / 채우는 곳 없음 → 이 무효화는 아무것도 하지 않습니다.\n");
            }
            sb.append("\n💡 DEAD_EVICT 는 오타이거나 캐싱 제거 후 남은 잔재입니다. Caffeine 은 캐시명을 동적\n");
            sb.append("   생성하므로 예외 없이 조용히 통과하며, 증상은 '가끔 옛 데이터가 보인다' 로만 나타납니다.\n");
            sb.append("   TTL 만으로 충분한 캐시라면 TTL_ONLY_CACHES 에 **사유와 함께** 등재하십시오.\n");
            fail(sb.toString());
        }
        return result;
    }

    private static MatrixResult inspect(Collection<Class<?>> classes) {
        Map<String, Set<String>> populated = new TreeMap<>();
        Map<String, Set<String>> evicted = new TreeMap<>();
        Set<String> inspectedNames = new HashSet<>();
        List<String> reflectionFailures = new ArrayList<>();
        int annotatedMethods = 0;

        Map<Class<?>, Method[]> declaredByClass = new LinkedHashMap<>();
        for (Class<?> clazz : classes) {
            try {
                declaredByClass.put(clazz, clazz.getDeclaredMethods());
            } catch (Throwable failure) {
                reflectionFailures.add(clazz.getName() + ": " + failure.getClass().getSimpleName());
                continue;
            }
            inspectedNames.add(clazz.getName());
        }

        if (!reflectionFailures.isEmpty()) {
            fail("게이트 무결성 파손: 클래스 메서드 반사 실패 — " + reflectionFailures);
        }

        // 모든 클래스·추상 부모·인터페이스 자체의 선언에서 프록시 불가(비-public·static·final 메서드, final/enum 클래스) 캐시 애노테이션을 먼저 차단한다.
        SpringCacheAnnotationParser annotationParser = new SpringCacheAnnotationParser();
        for (Map.Entry<Class<?>, Method[]> entry : declaredByClass.entrySet()) {
            Class<?> clazz = entry.getKey();
            if (clazz.isAnnotation()) {
                continue;
            }
            if (Modifier.isFinal(clazz.getModifiers()) || clazz.isEnum()) {
                assertNoUnproxyableClassCacheDeclaration(annotationParser, clazz);
            }
            for (Method declaredMethod : entry.getValue()) {
                if (declaredMethod.isBridge() || declaredMethod.isSynthetic()) {
                    continue;
                }
                int mod = declaredMethod.getModifiers();
                if (!Modifier.isPublic(mod) || Modifier.isStatic(mod) || Modifier.isFinal(mod)) {
                    assertNoUnproxyableMethodCacheDeclaration(annotationParser, clazz, declaredMethod);
                }
            }
        }

        // Spring 런타임 프록시와 동일한 규칙(public 비-static 비-final 인스턴스 메서드 한정, 단일 @CacheConfig 선택, 구현 override 우선, 인터페이스 계약 fallback)으로 유효 빈 연산을 수집한다.
        AnnotationCacheOperationSource publicOperationSource = new AnnotationCacheOperationSource();
        for (Class<?> clazz : classes) {
            if (clazz.isAnnotation()) {
                continue;
            }
            if ((clazz.isInterface() || Modifier.isAbstract(clazz.getModifiers()))
                    && hasConcreteSubtype(clazz, classes)) {
                continue;
            }
            Set<Method> candidateMethods = collectCandidateMethods(clazz);
            boolean hasProxyableInstanceMethod = false;
            Set<String> countedSignatures = new HashSet<>();
            for (Method m : candidateMethods) {
                int mod = m.getModifiers();
                if (!Modifier.isPublic(mod)) {
                    continue;
                }
                Method specific = org.springframework.aop.support.AopUtils.getMostSpecificMethod(m, clazz);
                int specificMod = specific.getModifiers();
                boolean unproxyableMethod = Modifier.isStatic(mod)
                        || Modifier.isFinal(mod)
                        || !Modifier.isPublic(specificMod)
                        || Modifier.isStatic(specificMod)
                        || Modifier.isFinal(specificMod);
                if (!unproxyableMethod) {
                    hasProxyableInstanceMethod = true;
                }
                Collection<CacheOperation> ops;
                try {
                    ops = publicOperationSource.getCacheOperations(m, clazz);
                } catch (IllegalStateException invalidDecl) {
                    fail("게이트 무결성 파손: 명시적 cacheNames 또는 @CacheConfig.cacheNames 없는 Spring 캐시 선언은 허용되지 않습니다 — "
                            + clazz.getSimpleName() + "." + m.getName() + " (" + invalidDecl.getMessage() + ")");
                    return null;
                }
                if (ops == null || ops.isEmpty()) {
                    continue;
                }
                if (Modifier.isFinal(clazz.getModifiers()) || clazz.isEnum()) {
                    fail("게이트 무결성 파손: CGLIB 프록시가 가로채지 못하는 final/enum 클래스에 유효 캐시 선언이 있습니다 — "
                            + clazz.getSimpleName() + "." + m.getName());
                }
                if (unproxyableMethod) {
                    fail("게이트 무결성 파손: Spring 프록시가 가로채지 못하는 비-public·static·final 메서드에 캐시 선언이 있습니다 — "
                            + clazz.getSimpleName() + "." + specific.getName());
                }
                if (countedSignatures.add(m.getName() + Arrays.toString(m.getParameterTypes()))) {
                    annotatedMethods++;
                }
                for (CacheOperation op : ops) {
                    if (op.getCacheNames().isEmpty()) {
                        fail("게이트 무결성 파손: 명시적 cacheNames 없는 Spring 캐시 선언은 허용되지 않습니다 — "
                                + clazz.getSimpleName() + "." + m.getName());
                    }
                    if (op instanceof CacheableOperation || op instanceof CachePutOperation) {
                        record(populated, op.getCacheNames(), clazz, m.getName());
                    } else if (op instanceof CacheEvictOperation) {
                        record(evicted, op.getCacheNames(), clazz, m.getName());
                    } else {
                        fail("게이트 무결성 파손: 지원하지 않는 Spring CacheOperation 타입 — " + op.getClass().getName());
                    }
                }
            }
            if (!clazz.isInterface() && !Modifier.isAbstract(clazz.getModifiers()) && !hasProxyableInstanceMethod) {
                assertNoUnproxyableClassCacheDeclaration(annotationParser, clazz);
            }
        }

        Set<String> noEvict = new TreeSet<>(populated.keySet());
        noEvict.removeAll(evicted.keySet());
        noEvict.removeAll(TTL_ONLY_CACHES);

        Set<String> deadEvict = new TreeSet<>(evicted.keySet());
        deadEvict.removeAll(populated.keySet());
        return new MatrixResult(populated, evicted, inspectedNames.size(), inspectedNames, annotatedMethods, noEvict, deadEvict);
    }

    private record MatrixResult(
            Map<String, Set<String>> populated,
            Map<String, Set<String>> evicted,
            int inspectedClasses,
            Set<String> inspectedNames,
            int annotatedMethods,
            Set<String> noEvict,
            Set<String> deadEvict) {}

    private static class NoEvictFixture {
        @Cacheable("orphanPopulate")
        public void read() {}
    }

    private static class DeadEvictFixture {
        @CacheEvict("orphanEvict")
        public void write() {}
    }

    @Cacheable("classOrphan")
    private static class ClassLevelCacheableFixture {
        public void read() {}
    }

    @CacheConfig(cacheNames = "configOrphan")
    private static class CacheConfigDefaultFixture {
        @Cacheable
        public void read() {}
    }

    @Retention(RetentionPolicy.RUNTIME)
    @Cacheable("metaOrphan")
    private @interface MetaCacheable {}

    private static class MetaCacheableFixture {
        @MetaCacheable
        public void read() {}
    }

    private static class UnnamedCacheableFixture {
        @Cacheable
        public void read() {}
    }

    @CacheConfig(cacheNames = "old")
    private static class ParentCacheConfig {
        @Cacheable("old")
        public void readOld() {}
    }

    @CacheConfig(cacheNames = "new")
    private static class ChildCacheConfig extends ParentCacheConfig {
        @Cacheable("new")
        public void readNew() {}

        @CacheEvict
        public void writeDefault() {}
    }

    private interface OverrideStore {
        @Cacheable("old")
        void readOld();

        @Cacheable("new")
        void readNew();

        @CacheEvict("old")
        void write();
    }

    private static class OverridingStoreImpl implements OverrideStore {
        @Override
        public void readOld() {}

        @Override
        public void readNew() {}

        @Override
        @CacheEvict("new")
        public void write() {}
    }

    private static class NonPublicEvictFixture {
        @Cacheable("privateEvictOrphan")
        public void read() {}

        @CacheEvict("privateEvictOrphan")
        private void evictPrivate() {}
    }

    private interface InheritedStore {
        @Cacheable("old")
        void read();

        @Cacheable("new")
        void readNew();

        @CacheEvict("old")
        void write();
    }

    private static class InheritedBase {
        public void read() {}

        public void readNew() {}
    }

    private static class InheritedChild extends InheritedBase implements InheritedStore {
        @Override
        @CacheEvict("new")
        public void write() {}
    }

    private static abstract class AbstractParentPrivateEvict {
        @CacheEvict("absOrphan")
        private void evict() {}
    }

    private static class AbstractParentConcreteChild extends AbstractParentPrivateEvict {
        @Cacheable("absOrphan")
        public void read() {}

        public void evict() {}
    }

    private interface InterfacePrivateEvict {
        @CacheEvict("ifaceOrphan")
        private void evict() {}

        @Cacheable("ifaceOrphan")
        void read();
    }

    private static class InterfacePrivateEvictImpl implements InterfacePrivateEvict {
        @Override
        public void read() {}
    }

    private static class StaticEvictFixture {
        @Cacheable("staticOrphan")
        public void read() {}

        @CacheEvict("staticOrphan")
        public static void evictStatic() {}
    }

    private static class FinalMethodEvictFixture {
        @Cacheable("finalOrphan")
        public void read() {}

        @CacheEvict("finalOrphan")
        public final void evictFinal() {}
    }

    @Cacheable("finalClassOrphan")
    private static final class FinalClassEvictFixture {
        public void read() {}
    }

    @CacheEvict("classFinalMethodOrphan")
    private static class ClassLevelEvictWithFinalMethodFixture {
        public void other() {}

        public final void write() {}
    }

    private static class PairedFixture {
        @Cacheable("paired")
        public void read() {}

        @CacheEvict("paired")
        public void write() {}
    }

    // ---- 수집 유틸 ---------------------------------------------------------------------

    private static Set<Method> collectCandidateMethods(Class<?> clazz) {
        Set<Method> candidates = new LinkedHashSet<>();
        try {
            Method[] unique = ReflectionUtils.getUniqueDeclaredMethods(clazz, m ->
                    m.getDeclaringClass() != Object.class && !m.isBridge() && !m.isSynthetic());
            candidates.addAll(Arrays.asList(unique));
            for (Class<?> iface : ClassUtils.getAllInterfacesForClassAsSet(clazz)) {
                for (Method m : iface.getMethods()) {
                    if (m.getDeclaringClass() != Object.class && !m.isBridge() && !m.isSynthetic()) {
                        candidates.add(m);
                    }
                }
            }
        } catch (Throwable failure) {
            fail("게이트 무결성 파손: 계층 메서드 반사 실패 — " + clazz.getName() + ": " + failure.getClass().getSimpleName());
        }
        return candidates;
    }

    private static void assertNoUnproxyableClassCacheDeclaration(
            SpringCacheAnnotationParser annotationParser, Class<?> clazz) {
        try {
            Collection<CacheOperation> classOps = annotationParser.parseCacheAnnotations(clazz);
            if (classOps != null && !classOps.isEmpty()) {
                fail("게이트 무결성 파손: CGLIB 프록시가 가로채지 못하는 final/enum 클래스 또는 프록시 가능 메서드가 없는 클래스에 캐시 선언이 있습니다 — "
                        + clazz.getSimpleName());
            }
        } catch (IllegalStateException invalidDecl) {
            fail("게이트 무결성 파손: CGLIB 프록시가 가로채지 못하는 final/enum 클래스 또는 프록시 가능 메서드가 없는 클래스에 캐시 선언이 있습니다 — "
                    + clazz.getSimpleName() + " (" + invalidDecl.getMessage() + ")");
        }
    }

    private static void assertNoUnproxyableMethodCacheDeclaration(
            SpringCacheAnnotationParser annotationParser, Class<?> clazz, Method m) {
        try {
            Collection<CacheOperation> methodOwnOps = annotationParser.parseCacheAnnotations(m);
            if (methodOwnOps != null && !methodOwnOps.isEmpty()) {
                fail("게이트 무결성 파손: Spring 프록시가 가로채지 못하는 비-public·static·final 메서드에 캐시 선언이 있습니다 — "
                        + clazz.getSimpleName() + "." + m.getName());
            }
        } catch (IllegalStateException invalidDecl) {
            fail("게이트 무결성 파손: Spring 프록시가 가로채지 못하는 비-public·static·final 메서드에 캐시 선언이 있습니다 — "
                    + clazz.getSimpleName() + "." + m.getName() + " (" + invalidDecl.getMessage() + ")");
        }
    }

    private static boolean hasConcreteSubtype(Class<?> candidate, Collection<Class<?>> universe) {
        for (Class<?> other : universe) {
            if (other != candidate
                    && !other.isInterface()
                    && !Modifier.isAbstract(other.getModifiers())
                    && candidate.isAssignableFrom(other)) {
                return true;
            }
        }
        return false;
    }

    private static void record(Map<String, Set<String>> sink, Set<String> cacheNames, Class<?> clazz, String targetName) {
        for (String n : cacheNames) {
            sink.computeIfAbsent(n, k -> new TreeSet<>()).add(clazz.getSimpleName() + "." + targetName);
        }
    }
}
