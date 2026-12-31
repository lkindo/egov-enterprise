package nuri.api.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.zaxxer.hikari.HikariDataSource;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.observation.DefaultMeterObservationHandler;
import io.micrometer.observation.ObservationRegistry;
import io.micrometer.prometheusmetrics.PrometheusConfig;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.List;
import java.util.concurrent.ThreadPoolExecutor;
import nuri.foundation.core.config.AsyncConfig;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration;
import org.springframework.boot.jdbc.autoconfigure.metrics.DataSourcePoolMetricsAutoConfiguration;
import org.springframework.boot.micrometer.metrics.autoconfigure.MetricsAutoConfiguration;
import org.springframework.boot.micrometer.metrics.autoconfigure.export.prometheus.PrometheusMetricsExportAutoConfiguration;
import org.springframework.boot.micrometer.metrics.autoconfigure.system.SystemMetricsAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.filter.ServerHttpObservationFilter;

/**
 * 골든 시그널(HTTP 5xx/지연·HikariCP 풀 타임아웃/대기) Prometheus 메트릭 결속 계약.
 *
 * <p>{@code config/observability/prometheus-alert-rules.yml} 의 가용성 경보가 참조하는
 * 메트릭 이름과 라벨 값({@code outcome="SERVER_ERROR"}, {@code pool="egov-hikaricp"})이
 * 실제 {@link ServerHttpObservationFilter}·{@link DataSourcePoolMetricsAutoConfiguration}·
 * {@link PrometheusMeterRegistry#scrape()} 경로로 노출됨을 고정한다. 비동기 실행기 경보가 참조하는
 * {@link AsyncConfig} 의 거부·미처리 예외 카운터와, 그 경보가 재기동을 가리는 데 쓰는 프로세스 시작 시각도 같은 방식으로 고정한다.
 */
@DisplayName("골든 시그널 Prometheus 메트릭 scrape 결속 테스트")
class GoldenSignalMetricsTest {

    @Test
    @DisplayName("ServerHttpObservationFilter 는 HTTP 500 응답을 http_server_requests_seconds_count/sum (outcome=SERVER_ERROR) 으로 노출한다")
    void serverErrorIsScrapedWithServerErrorOutcomeAndSum() throws Exception {
        PrometheusMeterRegistry prometheus = new PrometheusMeterRegistry(PrometheusConfig.DEFAULT);
        prometheus.config().commonTags("application", "egov-enterprise");
        ObservationRegistry observationRegistry = ObservationRegistry.create();
        observationRegistry.observationConfig().observationHandler(DefaultMeterObservationHandler.builder(prometheus).build());

        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(new ProbeController())
                .setControllerAdvice(new GlobalExceptionHandler())
                .addFilters(new ServerHttpObservationFilter(observationRegistry))
                .build();

        mockMvc.perform(get("/probe/ok")).andExpect(status().isOk());
        mockMvc.perform(get("/probe/fail")).andExpect(status().isInternalServerError());

        Timer serverErrorTimer = prometheus.find("http.server.requests")
                .tag("outcome", "SERVER_ERROR")
                .tag("status", "500")
                .timer();
        assertThat(serverErrorTimer).isNotNull();
        assertThat(serverErrorTimer.count()).isEqualTo(1L);

        String scraped = prometheus.scrape();
        assertThat(scraped)
                .contains("http_server_requests_seconds_count")
                .contains("http_server_requests_seconds_sum")
                .contains("outcome=\"SERVER_ERROR\"")
                .contains("status=\"500\"")
                .contains("application=\"egov-enterprise\"");
    }

    @Test
    @DisplayName("Boot DataSourceAutoConfiguration 이 spring.datasource.hikari.* 를 바인딩하고 DataSourcePoolMetricsAutoConfiguration 이 pool=egov-hikaricp 메트릭을 노출한다")
    void hikariPoolMetricsAndTimeoutsAreScrapedWithConfiguredPoolName() throws Exception {
        String configuredPoolName = mainYamlProperty("spring.datasource.hikari.pool-name");
        assertThat(configuredPoolName).isEqualTo("egov-hikaricp");

        ApplicationContextRunner runner = new ApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(
                        MetricsAutoConfiguration.class,
                        PrometheusMetricsExportAutoConfiguration.class,
                        DataSourceAutoConfiguration.class,
                        DataSourcePoolMetricsAutoConfiguration.class))
                .withPropertyValues(
                        "management.metrics.tags.application=egov-enterprise",
                        "management.prometheus.metrics.export.enabled=true",
                        "spring.datasource.url=jdbc:h2:mem:golden_signal_pool;DB_CLOSE_DELAY=-1",
                        "spring.datasource.driver-class-name=org.h2.Driver",
                        "spring.datasource.username=sa",
                        "spring.datasource.password=",
                        "spring.datasource.hikari.pool-name=" + configuredPoolName,
                        "spring.datasource.hikari.maximum-pool-size=1",
                        "spring.datasource.hikari.minimum-idle=1",
                        "spring.datasource.hikari.connection-timeout=250");

        runner.run(context -> {
            PrometheusMeterRegistry prometheus = context.getBean(PrometheusMeterRegistry.class);
            HikariDataSource pool = context.getBean(HikariDataSource.class);

            try (Connection held = pool.getConnection()) {
                assertThat(held.isValid(1)).isTrue();
                assertThatThrownBy(pool::getConnection)
                        .isInstanceOf(SQLException.class);
            }

            Counter timeoutCounter = prometheus.find("hikaricp.connections.timeout")
                    .tag("pool", "egov-hikaricp")
                    .counter();
            assertThat(timeoutCounter).isNotNull();
            assertThat(timeoutCounter.count()).isEqualTo(1.0);

            String scraped = prometheus.scrape();
            assertThat(scraped)
                    .contains("hikaricp_connections_timeout_total")
                    .contains("hikaricp_connections_pending")
                    .contains("hikaricp_connections_active")
                    .contains("hikaricp_connections_max")
                    .contains("pool=\"egov-hikaricp\"")
                    .contains("application=\"egov-enterprise\"");
        });
    }

    @Test
    @DisplayName("application.yml 은 liveness/readiness 프로브를 활성화하고 health 상세 노출은 when_authorized 로 유지한다")
    void healthProbesEnabledWithoutOpeningAnonymousDetails() throws Exception {
        assertThat(mainYamlProperty("management.endpoint.health.probes.enabled")).isEqualTo("true");
        assertThat(mainYamlProperty("management.endpoint.health.show-details")).isEqualTo("when_authorized");
    }

    @Test
    @DisplayName("application.yml 의 유한 SLO 분포 설정이 http_server_requests_seconds_bucket 을 고정 버킷으로 노출한다")
    void httpServerLatencyBucketsBindFromApplicationSlo() throws Exception {
        String percentilesHistogram = mainYamlProperty("management.metrics.distribution.percentiles-histogram.http.server.requests");
        String sloBuckets = mainYamlProperty("management.metrics.distribution.slo.http.server.requests");
        assertThat(percentilesHistogram).isEqualTo("false");
        assertThat(sloBuckets).contains("1500ms");

        ApplicationContextRunner runner = new ApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(
                        MetricsAutoConfiguration.class,
                        PrometheusMetricsExportAutoConfiguration.class))
                .withPropertyValues(
                        "management.metrics.tags.application=egov-enterprise",
                        "management.prometheus.metrics.export.enabled=true",
                        "management.metrics.distribution.percentiles-histogram.http.server.requests=" + percentilesHistogram,
                        "management.metrics.distribution.slo.http.server.requests=" + sloBuckets);

        runner.run(context -> {
            PrometheusMeterRegistry prometheus = context.getBean(PrometheusMeterRegistry.class);
            ObservationRegistry observationRegistry = ObservationRegistry.create();
            observationRegistry.observationConfig().observationHandler(DefaultMeterObservationHandler.builder(prometheus).build());

            MockMvc mockMvc = MockMvcBuilders.standaloneSetup(new ProbeController())
                    .setControllerAdvice(new GlobalExceptionHandler())
                    .addFilters(new ServerHttpObservationFilter(observationRegistry))
                    .build();

            mockMvc.perform(get("/probe/ok")).andExpect(status().isOk());

            String scraped = prometheus.scrape();
            assertThat(scraped)
                    .contains("http_server_requests_seconds_bucket")
                    .contains("application=\"egov-enterprise\"")
                    .contains("le=\"1.5\"")
                    .contains("le=\"+Inf\"")
                    .doesNotContain("quantile=\"");

            long okBucketLines = scraped.lines()
                    .filter(line -> line.startsWith("http_server_requests_seconds_bucket{")
                            && line.contains("uri=\"/probe/ok\""))
                    .count();
            assertThat(okBucketLines).isEqualTo(10L);
        });
    }

    @Test
    @DisplayName("비동기 실행기의 감사·알림 거부, 처리하지 못한 예외와 프로세스 시작 시각을 경보 규칙이 쓰는 이름·라벨로 노출한다")
    void asyncExecutorFailuresAreScrapedWithAlertRuleNames() {
        ApplicationContextRunner runner = new ApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(
                        MetricsAutoConfiguration.class,
                        PrometheusMetricsExportAutoConfiguration.class,
                        SystemMetricsAutoConfiguration.class))
                .withPropertyValues(
                        "management.metrics.tags.application=egov-enterprise",
                        "management.prometheus.metrics.export.enabled=true");

        runner.run(context -> {
            PrometheusMeterRegistry prometheus = context.getBean(PrometheusMeterRegistry.class);
            ObjectProvider<MeterRegistry> registries = context.getBeanProvider(MeterRegistry.class);
            AsyncConfig config = new AsyncConfig(registries);

            // 거부 처리기마다 직후에 값을 본다 — 두 처리기가 서로의 카운터를 올리면 여기서 붉다.
            rejectOneTask((ThreadPoolTaskExecutor) config.auditExecutor(registries));
            assertThat(prometheus.scrape())
                    .contains("audit_log_executor_rejected_total{application=\"egov-enterprise\"} 1.0")
                    .doesNotContain("notification_dispatch_executor_rejected_total");
            rejectOneTask((ThreadPoolTaskExecutor) config.notificationExecutor(registries));
            config.getAsyncUncaughtExceptionHandler().handleUncaughtException(
                    new IllegalStateException("synthetic async failure"), AsyncProbe.class.getDeclaredMethod("run"));

            assertThat(prometheus.scrape())
                    .contains("audit_log_executor_rejected_total{application=\"egov-enterprise\"} 1.0")
                    .contains("notification_dispatch_executor_rejected_total{application=\"egov-enterprise\"} 1.0")
                    .contains("async_uncaught_exceptions_total{application=\"egov-enterprise\",class=\"AsyncProbe\",method=\"run\"} 1.0")
                    .contains("process_start_time_seconds{application=\"egov-enterprise\"}")
                    .contains("disk_free_bytes{application=\"egov-enterprise\",path=")
                    .contains("disk_total_bytes{application=\"egov-enterprise\",path=");
        });
    }

    /** 큐를 채우지 않고 실행기에 설정된 거부 처리기를 그대로 부른다 — 포화 때 실제로 불리는 처리기다. */
    private static void rejectOneTask(ThreadPoolTaskExecutor executor) {
        try {
            ThreadPoolExecutor pool = executor.getThreadPoolExecutor();
            pool.getRejectedExecutionHandler().rejectedExecution(() -> { }, pool);
        } finally {
            executor.shutdown();
        }
    }

    static class AsyncProbe {
        void run() {
        }
    }

    private static String mainYamlProperty(String key) throws Exception {
        Path file = Path.of("src/main/resources/application.yml");
        if (!Files.exists(file)) {
            file = Path.of("api-server/src/main/resources/application.yml");
        }
        List<PropertySource<?>> sources = new YamlPropertySourceLoader().load("main", new FileSystemResource(file));
        Object value = sources.get(0).getProperty(key);
        assertThat(value).as("%s 가 %s 에 없다", key, file).isNotNull();
        return value.toString();
    }

    @RestController
    static class ProbeController {

        @GetMapping("/probe/ok")
        String ok() {
            return "ok";
        }

        @GetMapping("/probe/fail")
        String fail() {
            throw new IllegalStateException("synthetic probe failure");
        }
    }
}
