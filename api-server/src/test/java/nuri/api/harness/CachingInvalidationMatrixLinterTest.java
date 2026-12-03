package nuri.api.harness;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.cache.annotation.CacheConfig;
import org.springframework.cache.annotation.CacheEvict;
import org.springframework.cache.annotation.CachePut;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.cache.annotation.Caching;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.core.annotation.AnnotatedElementUtils;

import java.io.IOException;
import java.lang.annotation.Annotation;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.reflect.AnnotatedElement;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * Spring 로컬 캐시(@EnableCaching·@Cacheable·@CacheEvict·@CachePut·@Caching·@CacheConfig) 금지 게이트.
 *
 * <p>운영 코드의 로컬 캐시는 다중 인스턴스 간 무효화 불일치와 DEAD_EVICT/NO_EVICT 위험을 남기므로
 * 모든 프로덕션 모듈에서 Spring Cache 선언이 0건임을 강제한다. (모듈·투영 retained 완전성 검증 포함)
 */
@Tag("governance-harness")
class CachingInvalidationMatrixLinterTest {

    private static final int MIN_SCANNED_CLASSES = 50;
    private static final String[] PRODUCTION_MODULES = {"foundation", "business-core", "business-app", "api-server"};

    private static final List<Class<? extends Annotation>> FORBIDDEN_CACHE_ANNOTATIONS = List.of(
            EnableCaching.class,
            Cacheable.class,
            CachePut.class,
            CacheEvict.class,
            Caching.class,
            CacheConfig.class);

    @Test
    @DisplayName("프로덕션 4개 모듈에 Spring Cache 선언(@EnableCaching/@Cacheable 등)이 0건이다 (GH-CACHING-INVALIDATION-MATRIX)")
    void productionModulesContainZeroSpringCacheDeclarations() throws IOException {
        Path repoRoot = HarnessSourceIndex.repoRoot();
        Set<Class<?>> productionClasses = loadProductionClasses(repoRoot, getClass().getClassLoader());
        assertThat(productionClasses.size())
                .as("스캔된 프로덕션 클래스 수가 최소 하한(%s) 이상이어야 합니다", MIN_SCANNED_CLASSES)
                .isGreaterThanOrEqualTo(MIN_SCANNED_CLASSES);

        assertNoSpringCacheAnnotations(productionClasses);
    }

    @Test
    @DisplayName("합성 Spring Cache 애노테이션·메타 애노테이션·모듈 누락은 red 로 차단된다 (H2/H5)")
    void syntheticSpringCacheDeclarationsAndMissingModulesFailClosed(@TempDir Path tempRepo) throws IOException {
        for (Class<?> fixture : List.of(
                EnableCachingFixture.class,
                ClassCacheableFixture.class,
                MethodCacheableFixture.class,
                CacheEvictFixture.class,
                CachePutFixture.class,
                CachingFixture.class,
                CacheConfigFixture.class,
                MetaCacheableFixture.class)) {
            assertThatThrownBy(() -> assertNoSpringCacheAnnotations(List.of(fixture)))
                    .as("위반 fixture: %s", fixture.getSimpleName())
                    .isInstanceOf(AssertionError.class)
                    .hasMessageContaining("Spring Cache");
        }

        Files.createDirectories(tempRepo.resolve("config/modules"));
        Files.writeString(tempRepo.resolve("config/modules/presets.json"), "{\"presets\":[]}");
        Files.createDirectories(tempRepo.resolve("foundation/src/main/java"));
        Files.createDirectories(tempRepo.resolve("business-core/src/main/java"));
        // business-app/src/main/java 의도적 누락 — 조용히 건너뛰지 않고 실패해야 한다.
        assertThatThrownBy(() -> loadProductionClasses(tempRepo, getClass().getClassLoader()))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("모듈 소스 디렉터리가 없습니다")
                .hasMessageContaining("business-app");
    }

    private static Set<Class<?>> loadProductionClasses(Path repoRoot, ClassLoader loader) throws IOException {
        // 투영 저장소이면 presets/lock/manifest/retained 전수 일치까지 ReusableHarnessProfile 로 검증한다.
        ReusableHarnessProfile.load(repoRoot);

        Set<Class<?>> classes = new LinkedHashSet<>();
        Deque<Class<?>> queue = new ArrayDeque<>();
        for (String module : PRODUCTION_MODULES) {
            Path srcRoot = repoRoot.resolve(module).resolve("src/main/java").toAbsolutePath().normalize();
            if (!Files.isDirectory(srcRoot)) {
                fail("게이트 무결성 파손: 프로덕션 모듈 소스 디렉터리가 없습니다 — " + srcRoot);
            }
            for (Path javaFile : HarnessSourceIndex.javaSources(srcRoot)) {
                String rel = srcRoot.relativize(javaFile).toString().replace('\\', '/');
                if (!rel.endsWith(".java") || rel.endsWith("package-info.java") || rel.endsWith("module-info.java")) {
                    continue;
                }
                String className = rel.substring(0, rel.length() - ".java".length()).replace('/', '.');
                try {
                    Class<?> loaded = Class.forName(className, false, loader);
                    if (classes.add(loaded)) {
                        queue.add(loaded);
                    }
                } catch (Throwable failure) {
                    fail("게이트 무결성 파손: 프로덕션 클래스 로딩 실패 — " + className + " (" + failure.getClass().getSimpleName() + ")");
                }
            }
        }
        while (!queue.isEmpty()) {
            Class<?> current = queue.poll();
            for (Class<?> nested : current.getDeclaredClasses()) {
                if (classes.add(nested)) {
                    queue.add(nested);
                }
            }
        }
        return classes;
    }

    private static void assertNoSpringCacheAnnotations(Collection<Class<?>> classes) {
        List<String> violations = new ArrayList<>();
        for (Class<?> clazz : classes) {
            checkElement(clazz.getName(), clazz, violations);
            for (Method method : clazz.getDeclaredMethods()) {
                checkElement(clazz.getName() + "#" + method.getName(), method, violations);
            }
        }
        if (!violations.isEmpty()) {
            fail("금지된 Spring Cache 선언이 발견되었습니다:\n - " + String.join("\n - ", violations));
        }
    }

    private static void checkElement(String target, AnnotatedElement element, List<String> violations) {
        for (Class<? extends Annotation> forbidden : FORBIDDEN_CACHE_ANNOTATIONS) {
            if (AnnotatedElementUtils.hasAnnotation(element, forbidden)) {
                violations.add(target + " -> @" + forbidden.getSimpleName());
            }
        }
    }

    @EnableCaching
    private static class EnableCachingFixture {}

    @Cacheable("classCache")
    private static class ClassCacheableFixture {}

    private static class MethodCacheableFixture {
        @Cacheable("methodCache")
        void read() {}
    }

    private static class CacheEvictFixture {
        @CacheEvict("evictCache")
        void write() {}
    }

    private static class CachePutFixture {
        @CachePut("putCache")
        String update() { return ""; }
    }

    private static class CachingFixture {
        @Caching(evict = @CacheEvict("groupCache"))
        void composite() {}
    }

    @CacheConfig(cacheNames = "configCache")
    private static class CacheConfigFixture {}

    @Retention(RetentionPolicy.RUNTIME)
    @Cacheable("metaCache")
    private @interface MetaCacheable {}

    private static class MetaCacheableFixture {
        @MetaCacheable
        void meta() {}
    }
}
