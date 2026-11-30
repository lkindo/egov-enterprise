package nuri.foundation.core.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.annotation.AsyncConfigurer;
import org.springframework.aop.interceptor.AsyncUncaughtExceptionHandler;
import org.springframework.core.task.SimpleAsyncTaskExecutor;
import org.springframework.retry.annotation.EnableRetry;
import java.util.concurrent.Executor;

import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnThreading;
import org.springframework.boot.task.SimpleAsyncTaskSchedulerBuilder;
import org.springframework.boot.task.ThreadPoolTaskSchedulerBuilder;
import org.springframework.boot.thread.Threading;
import org.springframework.scheduling.concurrent.SimpleAsyncTaskScheduler;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;

/**
 * 전역 비동기 처리, 재시도 및 스케줄링 설정
 * - 시스템 로그, 감사 로그(Audit), 인프라 통계 연동 및 알림 발송 등
 * - 메인 스레드의 지연을 최소화하기 위해 전용 태스크 실행자를 정의합니다.
 */
@Slf4j
@Configuration
@EnableAsync
@EnableRetry
public class AsyncConfig implements AsyncConfigurer {

    public static final String ASYNC_UNCAUGHT_METRIC = "async.uncaught.exceptions";

    private final ObjectProvider<MeterRegistry> meterRegistries;

    public AsyncConfig() {
        this(null);
    }

    @Autowired
    public AsyncConfig(ObjectProvider<MeterRegistry> meterRegistries) {
        this.meterRegistries = meterRegistries;
    }

    /**
     * {@code @Scheduled} 작업을 켠다. {@code nuri.scheduling.enabled=false} 면 켜지 않는다(기본은 켠다, 2026-11-25).
     *
     * <p>일회성 실행 프로필(주민번호 재암호화 {@code rrno-reencrypt})은 운영 설정 그대로 앱 전체를 띄우므로, 켜 두면 그 프로세스가
     * 실행되는 동안 내구 작업 워커(메일·문자 발송)·보존 삭제·집계 같은 예약 작업까지 돌려 대상과 무관한 운영 쓰기를 한다.
     */
    @Configuration(proxyBeanMethods = false)
    @EnableScheduling
    @org.springframework.context.annotation.Conditional(SchedulingNotSwitchedOff.class)
    static class SchedulingActivation {
    }

    /**
     * 값이 정확히 {@code false}(대소문자 무관)일 때만 끈다. {@code havingValue="true"} 로 두면 {@code on}·{@code 1}·오타가 모두
     * '켜지 않음' 이 되어, 앱은 정상으로 뜨는데 메일·문자 워커와 보존 작업이 조용히 멈췄다(2026-11-25 Codex 3차). 끄는 쪽만 명시
     * 값으로 받고 그 밖은 켠 채로 둔다.
     */
    static final class SchedulingNotSwitchedOff implements org.springframework.context.annotation.Condition {
        @Override
        public boolean matches(org.springframework.context.annotation.ConditionContext context,
                org.springframework.core.type.AnnotatedTypeMetadata metadata) {
            String value = context.getEnvironment().getProperty("nuri.scheduling.enabled");
            return value == null || !"false".equalsIgnoreCase(value.trim());
        }
    }

    /**
     * [회복탄력성] 비동기 태스크 동시성 상한. SimpleAsyncTaskExecutor는 기본이 무제한(UNBOUNDED)이라
     * 감사/로그/알림 폭주 시 DB 커넥션·다운스트림을 고갈시킬 수 있으므로 세마포어로 상한을 둔다(백프레셔).
     * 다만 {@code SimpleAsyncTaskExecutor}는 상한 초과 시 제출 스레드를 블로킹하므로({@code afterCommit}에서 제출하면
     * JDBC 연결을 쥔 채 실행된다 — 2026-11-25 전 결재 결과 외부 채널 요청이 그랬다), Hikari {@code maximum-pool-size}(20)보다 충분히 큰 64로 유지해
     * 연결을 쥔 요청 스레드가 좁은 세마포어에서 교착·기아 상태에 빠지지 않게 한다.
     */
    private static final int LOG_EXECUTOR_CONCURRENCY_LIMIT = 64;

    /** 알림 영속화 전용 풀 크기. auditExecutor와 합쳐 DB 풀을 무제한 점유하지 않게 작게 둔다. */
    private static final int NOTIFICATION_POOL_SIZE = 2;

    /** 알림 폭주가 힙의 무계 큐로 번지지 않게 하는 대기열 상한. */
    private static final int NOTIFICATION_QUEUE_CAPACITY = 500;

    /** 큐 포화로 수락하지 못한 알림 태스크 수. */
    public static final String NOTIFICATION_REJECTED_METRIC = "notification.dispatch.executor.rejected";

    @Bean(name = "logExecutor")
    public Executor logExecutor() {
        SimpleAsyncTaskExecutor executor = new SimpleAsyncTaskExecutor("LogAsync-");
        executor.setVirtualThreads(true);
        executor.setConcurrencyLimit(LOG_EXECUTOR_CONCURRENCY_LIMIT);
        // SimpleAsyncTaskExecutor의 기본 종료 대기는 0이다. 명시하지 않으면 Spring context가
        // 닫힐 때 이미 수락한 제재·로그 작업을 기다리지 않고 JVM 종료와 함께 유실할 수 있다.
        executor.setTaskTerminationTimeout(60_000);
        executor.setTaskDecorator(new ThreadLocalCopyTaskDecorator());
        return executor;
    }

    /**
     * 앱 내 알림 영속화 전용 실행자.
     *
     * <p>{@code logExecutor}에서 실행 중 다시 알림 이벤트를 발행하는 작업이 있으면(2026-11-25 전 결재 결과 리스너가 그랬다),
     * 알림 리스너도 같은 blocking throttle을 쓸 때 64개 부모가 permit을 쥔 채
     * 자식 permit을 기다리는 교착이 생기므로 물리적으로 분리한다. 포화 시에는 발행 스레드를
     * 막거나 깨뜨리지 않고 거부를 계측한다. 영속 재시도는 별도 outbox 과제다.
     */
    @Bean(name = "notificationExecutor")
    public Executor notificationExecutor(
            org.springframework.beans.factory.ObjectProvider<
                    io.micrometer.core.instrument.MeterRegistry> meterRegistries) {
        org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor executor =
                new org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor();
        executor.setThreadNamePrefix("NotificationAsync-");
        executor.setCorePoolSize(NOTIFICATION_POOL_SIZE);
        executor.setMaxPoolSize(NOTIFICATION_POOL_SIZE);
        executor.setQueueCapacity(NOTIFICATION_QUEUE_CAPACITY);
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(60);
        executor.setTaskDecorator(new ThreadLocalCopyTaskDecorator());
        executor.setRejectedExecutionHandler((task, poolExecutor) -> {
            io.micrometer.core.instrument.MeterRegistry registry = meterRegistries.getIfAvailable();
            if (registry != null) {
                registry.counter(NOTIFICATION_REJECTED_METRIC).increment();
            }
            log.warn("[NOTIFICATION] 알림 태스크를 수락하지 못했습니다 — 큐 포화(capacity={}). "
                            + "유실은 {} 메트릭으로 관측하십시오.",
                    NOTIFICATION_QUEUE_CAPACITY, NOTIFICATION_REJECTED_METRIC);
        });
        executor.initialize();
        return executor;
    }

    /**
     * 웹 감사 로그 전용 실행자. [W1-E2]
     *
     * <p>[왜 분리하는가] 감사 로그 영속화는 종전에 한정자 없는 {@code @Async} 였고, 그것은
     * api-server 의 {@code taskExecutor} 로 해소되어 <b>메일·SMS 발송과 같은 풀</b>을 썼다.
     * 모든 API 요청이 감사 INSERT 를 하나씩 유발하므로, 트래픽이 몰리면 감사가 풀을 채워
     * 메일·SMS 를 굶기고 그 풀의 {@code CallerRunsPolicy} 가 요청 스레드로 작업을 되돌렸다.
     *
     * <p>감사가 "메일/SMS 와 같은 풀을 쓴다"는 사실 때문에 거부 정책 변경
     * ({@code CallerRunsPolicy → AbortPolicy})이 논쟁거리였다 — 바꾸면 포화 시 발송이 조용히
     * 유실되고, 그것은 2026-07-17 에 고친 "SMS/Mail silent drop" 의 정확한 재발이기 때문이다.
     * <b>풀을 물리적으로 나누면 그 논쟁 자체가 사라진다.</b>
     * (2026-08-04: 풀 분리가 끝났으므로 이제 이 풀의 거부 정책을 안전하게 바꿀 수 있다 — 아래 참조.)
     */

    /**
     * 감사 실행자 <b>유계 큐</b> 용량. [2026-08-04 · E-2 잔여]
     *
     * <p>큐가 이 값을 넘으면 <b>버린다</b>(아래 거부 핸들러). 감사는 best-effort 라 버리는 것 자체는
     * 설계 선택이며, 중요한 것은 <b>버렸다는 사실이 보이는가</b>다 — 그래서 거부를 계측한다.
     */
    private static final int AUDIT_QUEUE_CAPACITY = 2_000;

    /**
     * 감사 실행자 스레드 수. 유계 큐(2,000)와 논블로킹 거부로 요청 스레드 블로킹을 피하고,
     * Hikari 최대 풀(20) 안에서 동시 감사 INSERT 점유를 작게 제한한다.
     */
    private static final int AUDIT_POOL_SIZE = 4;

    /** 큐 포화로 <b>버려진</b> 감사 태스크 수. 대시보드·알람이 이 이름에 결속한다. */
    public static final String AUDIT_REJECTED_METRIC = "audit.log.executor.rejected";

    /**
     * 웹 감사 로그 전용 실행자 — <b>유계 큐 + 논블로킹 거부</b>. [2026-08-04 · E-2 잔여]
     *
     * <p>[무엇이 문제였나] 종전에는 {@code SimpleAsyncTaskExecutor.setConcurrencyLimit(64)} 였다.
     * 그 상한은 세마포어라, 포화되면 {@code execute()} 가 <b>호출 스레드를 블로킹</b>한다.
     * 감사 이벤트는 요청 처리 중 동기 발행되므로 <b>블로킹되는 것은 요청 스레드</b>다 —
     * 감사 로그(부가 기능)가 느려지면 API 응답이 함께 느려지는 구조였다.
     * "백프레셔" 라는 이름이 붙어 있었지만, 실제로는 부가 기능이 본 기능을 인질로 잡는 형태였다.
     *
     * <p>[바꾼 것] 유계 큐를 둔 스레드풀로 바꾸고, 큐가 차면 <b>블로킹도 예외도 없이 버린다</b>.
     * 버린 수는 {@link #AUDIT_REJECTED_METRIC} 로 계측한다. 감사는 best-effort 이므로 버리는 것은
     * 정당하지만, <b>조용히</b> 버리는 것은 정당하지 않다(2026-07-17 에 고친 "SMS/Mail silent drop" 과 같은 원칙).
     *
     * <p>[거부 정책 안전성] 결정 원장의 '순서 지뢰 2' 는 <b>감사와 메일/SMS 가 같은 풀을 쓰던 시절</b>의
     * 경고다(거부 정책을 바꾸면 발송이 조용히 유실된다). 풀은 이미 물리적으로 분리됐고 여기 담기는 것은
     * 감사 태스크뿐이므로, 이 변경이 발송 유실을 만들지 않는다.
     *
     * <p><b>남긴 것</b>: 원장이 함께 권한 <b>배치 워커</b>(N건을 모아 한 번에 INSERT)는 넣지 않았다.
     * 요청당 1 INSERT 의 왕복 비용은 그대로다. 배치는 유실 창(window)과 순서 보장을 함께 설계해야 하는
     * 별개 과제이므로 미이행으로 남긴다 — 완료로 적지 않는다.
     */
    @Bean(name = "auditExecutor")
    public Executor auditExecutor(
            org.springframework.beans.factory.ObjectProvider<
                    io.micrometer.core.instrument.MeterRegistry> meterRegistries) {
        org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor executor =
                new org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor();
        executor.setThreadNamePrefix("AuditAsync-");
        executor.setCorePoolSize(AUDIT_POOL_SIZE);
        executor.setMaxPoolSize(AUDIT_POOL_SIZE);
        executor.setQueueCapacity(AUDIT_QUEUE_CAPACITY);
        // 정상 종료에서는 이미 수락한 감사 작업을 큐에서 버리지 않는다. 무한 대기를 피하도록
        // api-server 의 outbound executor 와 같은 bounded 종료 유예를 둔다.
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(60);
        executor.setTaskDecorator(new ThreadLocalCopyTaskDecorator());
        executor.setRejectedExecutionHandler((task, poolExecutor) -> {
            io.micrometer.core.instrument.MeterRegistry registry = meterRegistries.getIfAvailable();
            if (registry != null) {
                registry.counter(AUDIT_REJECTED_METRIC).increment();
            }
            // 요청 스레드로 되돌리지도(CallerRuns), 예외를 던지지도(Abort) 않는다.
            // 되돌리면 블로킹 문제가 그대로고, 던지면 @Async 호출부(=요청 스레드)가 깨진다.
            log.warn("[AUDIT] 감사 로그 태스크를 버렸습니다 — 큐 포화(capacity={}). 유실은 {} 메트릭으로 관측하십시오.",
                    AUDIT_QUEUE_CAPACITY, AUDIT_REJECTED_METRIC);
        });
        executor.initialize();
        return executor;
    }

    /**
     * {@code @Scheduled} 전용 스케줄러(가상 스레드). [2026-09-24 Boot 4 전환, ADR-0024]
     *
     * <p>Boot 는 {@code TaskScheduler} 빈이 하나라도 있으면 기본 스케줄러({@code taskScheduler})를 만들지 않는다.
     * api-server 의 WebSocket 메시지 브로커가 하트비트용 {@code messageBrokerTaskScheduler} 를 등록하므로, Boot 4 에서는
     * {@code @Scheduled} 작업(로그 누적·보존 파기 등)이 그 풀({@code MessageBroker-*})에서 STOMP 하트비트와 스레드를
     * 나눠 쓰게 됐다(E2E 로그 실측). Boot 3.5 에서는 {@code scheduling-*} 에서 돌았다.
     *
     * <p>Boot 의 {@code DefaultTaskSchedulerConfiguration} 을 import 하지 않는 이유: 그 빈은 {@code @ConditionalOnBean(빌더)}
     * 로 걸려 있어 사용자 설정 단계에서는 빌더가 아직 등록되지 않아 <b>조용히 만들어지지 않는다</b>. 같은 빌더를 주입받아
     * 같은 이름으로 만들면 {@code spring.task.scheduling.*} 속성과 가상 스레드 설정이 Boot 기본값과 똑같이 적용된다.
     * 스케줄 처리기는 {@code TaskScheduler} 가 여럿이면 이 이름({@code taskScheduler})의 빈을 고른다.
     *
     * <p>Boot 자동 설정이 없는 컨텍스트(단위 테스트의 순수 Spring 컨텍스트)에는 빌더가 없으므로 Boot 기본값과 같은
     * 스레드 접두로 만든 빌더를 쓴다.
     */
    @Bean(name = "taskScheduler")
    @ConditionalOnThreading(Threading.VIRTUAL)
    public SimpleAsyncTaskScheduler taskSchedulerVirtualThreads(ObjectProvider<SimpleAsyncTaskSchedulerBuilder> builder) {
        return builder.getIfAvailable(() -> new SimpleAsyncTaskSchedulerBuilder()
                .virtualThreads(true)
                .threadNamePrefix(SCHEDULING_THREAD_PREFIX)).build();
    }

    /** {@code @Scheduled} 전용 스케줄러(플랫폼 스레드). 이유는 {@link #taskSchedulerVirtualThreads} 와 같다. */
    @Bean(name = "taskScheduler")
    @ConditionalOnThreading(Threading.PLATFORM)
    public ThreadPoolTaskScheduler taskScheduler(ObjectProvider<ThreadPoolTaskSchedulerBuilder> builder) {
        return builder.getIfAvailable(() -> new ThreadPoolTaskSchedulerBuilder()
                .threadNamePrefix(SCHEDULING_THREAD_PREFIX)).build();
    }

    /** Boot 기본값({@code spring.task.scheduling.thread-name-prefix})과 같은 스케줄 스레드 접두. */
    private static final String SCHEDULING_THREAD_PREFIX = "scheduling-";

    /**
     * [회복탄력성] void 반환 @Async(감사 로그·알림 발송 등)에서 던져진 예외는 기본 핸들러가 단순 로깅만 하고
     * 유실되기 쉽다. 메서드·컨텍스트와 함께 명시적으로 기록해 원인 추적을 보장한다.
     * (필요 시 MeterRegistry 카운터/데드레터 연동 지점)
     */
    @Override
    public AsyncUncaughtExceptionHandler getAsyncUncaughtExceptionHandler() {
        return (ex, method, params) -> {
            MeterRegistry registry = meterRegistries == null ? null : meterRegistries.getIfAvailable();
            if (registry != null) {
                registry.counter(ASYNC_UNCAUGHT_METRIC,
                        "class", method.getDeclaringClass().getSimpleName(),
                        "method", method.getName()).increment();
            }
            log.error(
                    "[ASYNC-UNCAUGHT] {}.{} 비동기 실행 실패 (paramCount={}): {}",
                    method.getDeclaringClass().getSimpleName(), method.getName(),
                    params == null ? 0 : params.length, ex.getMessage(), ex);
        };
    }
}
