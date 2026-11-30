package nuri.foundation.core.config;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import io.micrometer.tracing.handler.DefaultTracingObservationHandler;
import io.micrometer.tracing.otel.bridge.OtelCurrentTraceContext;
import io.micrometer.tracing.otel.bridge.OtelTracer;
import io.opentelemetry.api.baggage.Baggage;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.api.trace.TraceFlags;
import io.opentelemetry.api.trace.TraceState;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.ContextKey;
import io.opentelemetry.context.Scope;
import io.opentelemetry.sdk.trace.ReadWriteSpan;
import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.SpanProcessor;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.lang.reflect.Method;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@DisplayName("ThreadLocalCopyTaskDecorator 단위 테스트")
class ThreadLocalCopyTaskDecoratorTest {

    private final ThreadLocalCopyTaskDecorator decorator = new ThreadLocalCopyTaskDecorator();

    @Test
    @DisplayName("데코레이션된 Runnable은 원본 작업을 실행한다")
    void decorate_runsOriginalRunnable() {
        AtomicBoolean ran = new AtomicBoolean(false);
        Runnable decorated = decorator.decorate(() -> ran.set(true));
        decorated.run();
        assertThat(ran).isTrue();
    }

    @Test
    @DisplayName("원본 작업의 RuntimeException은 삼켜지지 않고 전파된다")
    void decorate_propagatesRuntimeException() {
        Runnable decorated = decorator.decorate(() -> {
            throw new IllegalStateException("boom");
        });
        assertThatThrownBy(decorated::run)
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("boom");
    }

    @Test
    @DisplayName("decorate 호출은 null이 아닌 실행 가능한 Runnable을 반환한다")
    void decorate_returnsNonNull() {
        assertThat(decorator.decorate(() -> {})).isNotNull();
    }

    @Test
    @DisplayName("부모 쿼리 카운터를 작업에 전달하고 실행 후 제거한다")
    void decorate_copiesAndClearsParentCounter() throws ReflectiveOperationException {
        Method get = InspectorStub.class.getDeclaredMethod("getCounterObject");
        Method set = InspectorStub.class.getDeclaredMethod("setCounterObject", Object.class);
        Method clear = InspectorStub.class.getDeclaredMethod("clear");
        get.setAccessible(true);
        set.setAccessible(true);
        clear.setAccessible(true);
        ThreadLocalCopyTaskDecorator injected = new ThreadLocalCopyTaskDecorator(get, set, clear);
        Object parent = new Object();
        InspectorStub.setCounterObject(parent);
        AtomicReference<Object> observed = new AtomicReference<>();

        Runnable decorated = injected.decorate(
                () -> observed.set(InspectorStub.getCounterObject()));
        InspectorStub.clear();

        decorated.run();

        assertThat(observed.get()).isSameAs(parent);
        assertThat(InspectorStub.getCounterObject()).isNull();
    }

    @Test
    @DisplayName("부모 쿼리 카운터가 비어 있으면 워커의 이전 카운터를 가리고 실행 후 원복한다")
    void decorate_isolatesAndRestoresWorkerCounterWhenParentCounterIsNull() throws ReflectiveOperationException {
        Method get = InspectorStub.class.getDeclaredMethod("getCounterObject");
        Method set = InspectorStub.class.getDeclaredMethod("setCounterObject", Object.class);
        Method clear = InspectorStub.class.getDeclaredMethod("clear");
        ThreadLocalCopyTaskDecorator injected = new ThreadLocalCopyTaskDecorator(get, set, clear);
        InspectorStub.clear();
        AtomicReference<Object> observed = new AtomicReference<>("unset");

        Runnable decorated = injected.decorate(() -> observed.set(InspectorStub.getCounterObject()));

        Object workerCounter = new Object();
        InspectorStub.setCounterObject(workerCounter);
        try {
            decorated.run();
            assertThat(observed.get()).isNull();
            assertThat(InspectorStub.getCounterObject()).isSameAs(workerCounter);
        } finally {
            InspectorStub.clear();
        }
    }

    @Test
    @DisplayName("H3: 실제 추적 핸들러 활성 시에도 인증·요청 Observation·임의 OTel ContextKey 는 워커로 전파하지 않는다")
    void decorate_doesNotPropagateSecurityContextObservationOrArbitraryOtelKeysToWorker() throws Exception {
        SdkTracerProvider tracerProvider = recordingTracerProvider();
        OtelTracer otelTracer = new OtelTracer(
                tracerProvider.get("test"),
                new OtelCurrentTraceContext(),
                event -> {});
        ObservationRegistry registry = ObservationRegistry.create();
        registry.observationConfig().observationHandler(new DefaultTracingObservationHandler(otelTracer));

        ThreadLocalCopyTaskDecorator prodDecorator = new ThreadLocalCopyTaskDecorator(null, null, null);
        ContextKey<Object> requestKey = ContextKey.named("test.http.request");
        Object fakeRequest = new Object();
        Observation requestObs = Observation.start("http.server.requests", registry);
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken("admin", "N/A", List.of()));
        try {
            Runnable decorated;
            String parentTraceId;
            try (Observation.Scope ignoredObs = requestObs.openScope();
                 Scope ignoredReq = Context.current().with(requestKey, fakeRequest).makeCurrent()) {
                assertThat(Span.current().getSpanContext().isValid()).isTrue();
                parentTraceId = Span.current().getSpanContext().getTraceId();
                decorated = prodDecorator.decorate(() -> {
                    assertThat(Span.current().getSpanContext().getTraceId()).isEqualTo(parentTraceId);
                    assertThat(Context.current().get(requestKey)).isNull();
                    assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
                    assertThat(registry.getCurrentObservation()).isNull();
                });
            }
            SecurityContextHolder.clearContext();

            ExecutorService singleWorker = Executors.newSingleThreadExecutor();
            try {
                Future<Boolean> future = singleWorker.submit(() -> {
                    decorated.run();
                    return !Span.current().getSpanContext().isValid()
                            && Context.current().get(requestKey) == null
                            && SecurityContextHolder.getContext().getAuthentication() == null
                            && registry.getCurrentObservation() == null;
                });
                assertThat(future.get()).isTrue();
            } finally {
                singleWorker.shutdownNow();
            }
        } finally {
            requestObs.stop();
            SecurityContextHolder.clearContext();
            tracerProvider.close();
        }
    }

    @Test
    @DisplayName("리플렉션 핸들이 없는 프로덕션 경로에서 원시 OTel Span·Baggage 와 MDC 를 전파·격리하고 실행 후 워커 상태를 원복한다")
    void decorate_propagatesAndIsolatesRawOtelSpanAndMdcWithoutCounterHooks() {
        ThreadLocalCopyTaskDecorator prodDecorator = new ThreadLocalCopyTaskDecorator(null, null, null);
        Span parentSpan = Span.wrap(SpanContext.create(
                "0123456789abcdef0123456789abcdef",
                "0123456789abcdef",
                TraceFlags.getSampled(),
                TraceState.getDefault()));
        Baggage parentBaggage = Baggage.builder().put("tenant", "gov-a").build();
        Span workerSpan = Span.wrap(SpanContext.create(
                "fedcba9876543210fedcba9876543210",
                "fedcba9876543210",
                TraceFlags.getSampled(),
                TraceState.getDefault()));
        Span leakedSpan = Span.wrap(SpanContext.create(
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "bbbbbbbbbbbbbbbb",
                TraceFlags.getSampled(),
                TraceState.getDefault()));

        AtomicReference<String> seenTraceId = new AtomicReference<>();
        AtomicReference<String> seenBaggage = new AtomicReference<>();
        AtomicReference<String> seenMdcTrace = new AtomicReference<>();
        Runnable withParent;
        try (Scope ignored = parentSpan.makeCurrent(); Scope ignoredBag = parentBaggage.makeCurrent()) {
            MDC.put("traceId", "trace-parent-123");
            withParent = prodDecorator.decorate(() -> {
                seenTraceId.set(Span.current().getSpanContext().getTraceId());
                seenBaggage.set(Baggage.current().getEntryValue("tenant"));
                seenMdcTrace.set(MDC.get("traceId"));
            });
        } finally {
            MDC.clear();
        }

        try (Scope ignored = workerSpan.makeCurrent()) {
            MDC.put("traceId", "stale-worker-trace");
            MDC.put("extra", "stale-extra");
            withParent.run();

            assertThat(seenTraceId.get()).isEqualTo("0123456789abcdef0123456789abcdef");
            assertThat(seenBaggage.get()).isEqualTo("gov-a");
            assertThat(seenMdcTrace.get()).isEqualTo("trace-parent-123");
            assertThat(Span.current().getSpanContext().getTraceId()).isEqualTo("fedcba9876543210fedcba9876543210");
            assertThat(Baggage.current().getEntryValue("tenant")).isNull();
            assertThat(MDC.get("traceId")).isEqualTo("stale-worker-trace");
            assertThat(MDC.get("extra")).isEqualTo("stale-extra");
        } finally {
            MDC.clear();
        }

        // 부모 OTel Span/MDC 가 비어 있을 때 워커의 기존 Span/MDC 를 가리고 작업 오염 후에도 원복한다.
        AtomicBoolean seenEmptySpanValid = new AtomicBoolean(true);
        AtomicReference<String> seenEmptyMdc = new AtomicReference<>("unset");
        Runnable withoutParent;
        try (Scope ignored = Context.root().makeCurrent()) {
            MDC.clear();
            withoutParent = prodDecorator.decorate(() -> {
                seenEmptySpanValid.set(Span.current().getSpanContext().isValid());
                seenEmptyMdc.set(MDC.get("traceId"));
                MDC.put("traceId", "task-leak");
                try (Scope ignoredLeak = leakedSpan.makeCurrent()) {
                    assertThat(Span.current().getSpanContext().getTraceId()).isEqualTo("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
                }
            });
        }

        try (Scope ignored = workerSpan.makeCurrent()) {
            MDC.put("traceId", "previous-request");
            withoutParent.run();

            assertThat(seenEmptySpanValid).isFalse();
            assertThat(seenEmptyMdc.get()).isNull();
            assertThat(Span.current().getSpanContext().getTraceId()).isEqualTo("fedcba9876543210fedcba9876543210");
            assertThat(MDC.get("traceId")).isEqualTo("previous-request");
        } finally {
            MDC.clear();
        }
    }

    @Test
    @DisplayName("실제 추적 핸들러로 열린 Micrometer Observation 안의 OTel 자식 Span 도 덮어쓰이지 않고 워커로 전파된다")
    void decorate_propagatesInnerChildOtelSpanInsideActiveObservation() throws Exception {
        SdkTracerProvider tracerProvider = recordingTracerProvider();
        io.opentelemetry.api.trace.Tracer otelRawTracer = tracerProvider.get("test");
        OtelTracer otelTracer = new OtelTracer(
                otelRawTracer,
                new OtelCurrentTraceContext(),
                event -> {});
        ObservationRegistry registry = ObservationRegistry.create();
        registry.observationConfig().observationHandler(new DefaultTracingObservationHandler(otelTracer));

        ThreadLocalCopyTaskDecorator prodDecorator = new ThreadLocalCopyTaskDecorator(null, null, null);
        Observation outerObs = Observation.start("outer-obs", registry);
        Span workerSpan = otelRawTracer.spanBuilder("worker").startSpan();
        String workerSpanId = workerSpan.getSpanContext().getSpanId();

        try {
            Runnable decorated;
            Span childSpan;
            try (Observation.Scope ignoredObs = outerObs.openScope()) {
                String outerSpanId = Span.current().getSpanContext().getSpanId();
                childSpan = otelRawTracer.spanBuilder("child").startSpan();
                try (Scope ignoredChild = childSpan.makeCurrent()) {
                    String childSpanId = childSpan.getSpanContext().getSpanId();
                    assertThat(childSpanId).isNotEqualTo(outerSpanId);
                    decorated = prodDecorator.decorate(
                            () -> assertThat(Span.current().getSpanContext().getSpanId()).isEqualTo(childSpanId));
                } finally {
                    childSpan.end();
                }
            }

            ExecutorService singleWorker = Executors.newSingleThreadExecutor();
            try {
                Future<String> workerAfterRun = singleWorker.submit(() -> {
                    try (Scope ignoredWorker = workerSpan.makeCurrent()) {
                        decorated.run();
                        return Span.current().getSpanContext().getSpanId();
                    }
                });
                assertThat(workerAfterRun.get()).isEqualTo(workerSpanId);
            } finally {
                singleWorker.shutdownNow();
            }
        } finally {
            workerSpan.end();
            outerObs.stop();
            tracerProvider.close();
        }
    }

    @Test
    @DisplayName("예외가 발생해도 워커 스레드의 MDC 는 이전 상태로 복원된다")
    void decorate_restoresMdcEvenWhenTaskThrows() {
        ThreadLocalCopyTaskDecorator prodDecorator = new ThreadLocalCopyTaskDecorator(null, null, null);
        MDC.put("traceId", "parent-err-trace");
        Runnable decorated = prodDecorator.decorate(() -> {
            assertThat(MDC.get("traceId")).isEqualTo("parent-err-trace");
            throw new IllegalStateException("async boom");
        });

        MDC.clear();
        MDC.put("workerKey", "keep-me");
        try {
            assertThatThrownBy(decorated::run)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessage("async boom");
            assertThat(MDC.get("traceId")).isNull();
            assertThat(MDC.get("workerKey")).isEqualTo("keep-me");
        } finally {
            MDC.clear();
        }
    }

    @Test
    @DisplayName("AsyncConfig 미포착 예외 핸들러는 async.uncaught.exceptions 메트릭을 class/method 태그로 증가시킨다")
    void asyncConfig_uncaughtHandlerIncrementsMetric() throws NoSuchMethodException {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        @SuppressWarnings("unchecked")
        ObjectProvider<io.micrometer.core.instrument.MeterRegistry> provider = mock(ObjectProvider.class);
        when(provider.getIfAvailable()).thenReturn(registry);

        AsyncConfig config = new AsyncConfig(provider);
        Method sampleMethod = ThreadLocalCopyTaskDecoratorTest.class.getDeclaredMethod("asyncConfig_uncaughtHandlerIncrementsMetric");
        config.getAsyncUncaughtExceptionHandler()
                .handleUncaughtException(new RuntimeException("fail"), sampleMethod, "arg1");

        double count = registry.get(AsyncConfig.ASYNC_UNCAUGHT_METRIC)
                .tag("class", "ThreadLocalCopyTaskDecoratorTest")
                .tag("method", "asyncConfig_uncaughtHandlerIncrementsMetric")
                .counter()
                .count();
        assertThat(count).isEqualTo(1.0d);
    }

    private static SdkTracerProvider recordingTracerProvider() {
        return SdkTracerProvider.builder()
                .addSpanProcessor(new SpanProcessor() {
                    @Override
                    public void onStart(Context parentContext, ReadWriteSpan span) {
                    }

                    @Override
                    public boolean isStartRequired() {
                        return true;
                    }

                    @Override
                    public void onEnd(ReadableSpan span) {
                    }

                    @Override
                    public boolean isEndRequired() {
                        return false;
                    }
                })
                .build();
    }

    private static final class InspectorStub {
        private static final ThreadLocal<Object> COUNTER = new ThreadLocal<>();

        public static Object getCounterObject() {
            return COUNTER.get();
        }

        public static void setCounterObject(Object counter) {
            COUNTER.set(counter);
        }

        public static void clear() {
            COUNTER.remove();
        }
    }
}
