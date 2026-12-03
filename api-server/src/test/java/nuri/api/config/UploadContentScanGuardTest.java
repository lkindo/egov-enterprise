package nuri.api.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.FilterType;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.mock.env.MockEnvironment;

import nuri.business.service.file.UploadContentScanner;

/** 운영 프로필에서 업로드 검사기가 없으면 명시 허용 없이는 기동하지 않는다. */
class UploadContentScanGuardTest {

    /**
     * 운영 앱처럼 컴포넌트 탐색으로 가드를 찾는다 — 가드 클래스를 직접 등록하면 {@code @Component} 가 빠져 운영에서 가드가 사라져도
     * 시험은 통과한다. 같은 패키지의 다른 구성은 뺀다.
     */
    @Configuration(proxyBeanMethods = false)
    @ComponentScan(basePackageClasses = UploadContentScanGuard.class, excludeFilters = @ComponentScan.Filter(
            type = FilterType.REGEX, pattern = "nuri\\.api\\.config\\.(?!UploadContentScanGuard$).*"))
    static class ScannedLikeTheApplication {
    }

    private static ApplicationContextRunner prod() {
        return new ApplicationContextRunner()
                .withUserConfiguration(ScannedLikeTheApplication.class)
                .withInitializer(context -> context.getEnvironment().setActiveProfiles("prod"));
    }

    @Test
    void prodWithoutScannerOrExplicitAllowanceFailsAndNamesTheSwitch() {
        prod().run(context -> {
            assertThat(context).hasFailed();
            assertThat(context.getStartupFailure()).rootCause()
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("No UploadContentScanner bean")
                    .hasMessageContaining(UploadContentScanGuard.ALLOW_UNSCANNED_KEY + "=true");
        });
    }

    @Test
    void prodStartsWhenUnscannedUploadsAreExplicitlyAllowed() {
        prod().withPropertyValues(UploadContentScanGuard.ALLOW_UNSCANNED_KEY + "=true")
                .run(context -> assertThat(context).hasNotFailed().hasSingleBean(UploadContentScanGuard.class));
    }

    @Test
    void prodStartsWithARegisteredScannerEvenWithoutTheAllowance() {
        UploadContentScanner scanner = (file, extension) -> true;
        prod().withBean(UploadContentScanner.class, () -> scanner)
                .withPropertyValues(UploadContentScanGuard.ALLOW_UNSCANNED_KEY + "=false")
                .run(context -> assertThat(context).hasNotFailed());
    }

    @Test
    void nonProdProfilesDoNotRequireAChoice() {
        new ApplicationContextRunner()
                .withUserConfiguration(ScannedLikeTheApplication.class)
                .withInitializer(context -> context.getEnvironment().setActiveProfiles("e2e"))
                .run(context -> assertThat(context).hasNotFailed().doesNotHaveBean(UploadContentScanGuard.class));
    }

    /** 운영 compose 와 문서는 환경변수 이름을 쓴다 — application.yml 이 그 이름을 이 키로 잇는지, 비우면 거부(false)인지 본다. */
    @Test
    void applicationYamlBindsTheEnvironmentVariableAndDefaultsToRefusal() throws IOException {
        MockEnvironment environment = new MockEnvironment();
        new YamlPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.yml"))
                .forEach(source -> environment.getPropertySources().addLast(source));
        assertThat(environment.getProperty(UploadContentScanGuard.ALLOW_UNSCANNED_KEY)).isEqualTo("false");

        environment.getPropertySources().addFirst(new MapPropertySource("env", Map.of("FILE_UPLOAD_ALLOW_UNSCANNED", "true")));
        assertThat(environment.getProperty(UploadContentScanGuard.ALLOW_UNSCANNED_KEY)).isEqualTo("true");
    }
}
