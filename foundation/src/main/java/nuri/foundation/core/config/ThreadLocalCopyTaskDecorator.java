package nuri.foundation.core.config;

import io.opentelemetry.api.baggage.Baggage;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import org.slf4j.MDC;
import org.springframework.core.task.TaskDecorator;

import java.lang.reflect.Method;
import java.util.Map;

/**
 * 비동기 스레드 풀로 SLF4J MDC·OTel {@link Context}(Trace/Span·Baggage) 및
 * 테스트용 쿼리 카운터({@code QueryCountInspector})를 안전 복사/격리/원복하는 데코레이터.
 *
 * <p>H3 보안·요청 격리 경계 유지를 위해 {@code SecurityContextHolderThreadLocalAccessor} 및
 * {@code ObservationThreadLocalAccessor}({@code ServerRequestObservationContext})는 캡처하지 않고
 * OTel {@link Context}와 {@code MDC}만 전파해 자식 Span 유실과 서블릿 요청·응답 큐 잔류를 막는다.
 */
public class ThreadLocalCopyTaskDecorator implements TaskDecorator {

    private static final Method DEFAULT_GET_METHOD;
    private static final Method DEFAULT_SET_METHOD;
    private static final Method DEFAULT_CLEAR_METHOD;

    static {
        Method get = null, set = null, clear = null;
        try {
            Class<?> inspectorClass = Class.forName("nuri.business.core.harness.QueryCountInspector");
            get = inspectorClass.getMethod("getCounterObject");
            Class<?> counterClass = Class.forName("nuri.business.core.harness.QueryCountInspector$QueryCounter");
            set = inspectorClass.getMethod("setCounterObject", counterClass);
            clear = inspectorClass.getMethod("clear");
        } catch (Throwable ignored) {
            // 테스트 하네스가 클래스패스에 없으면(프로덕션) 쿼리 카운터 핸들만 null 로 둔다.
        }
        DEFAULT_GET_METHOD = get;
        DEFAULT_SET_METHOD = set;
        DEFAULT_CLEAR_METHOD = clear;
    }

    private final Method getMethod;
    private final Method setMethod;
    private final Method clearMethod;

    public ThreadLocalCopyTaskDecorator() {
        this(DEFAULT_GET_METHOD, DEFAULT_SET_METHOD, DEFAULT_CLEAR_METHOD);
    }

    ThreadLocalCopyTaskDecorator(Method getMethod, Method setMethod, Method clearMethod) {
        this.getMethod = getMethod;
        this.setMethod = setMethod;
        this.clearMethod = clearMethod;
    }

    @Override
    public Runnable decorate(Runnable runnable) {
        Map<String, String> parentMdc = MDC.getCopyOfContextMap();
        Context parentOtelContext = captureMinimalTraceContext();

        Object parentCounter = null;
        if (getMethod != null && setMethod != null && clearMethod != null) {
            try {
                // 부모 스레드의 쿼리 카운터 객체 읽어옴
                parentCounter = getMethod.invoke(null);
            } catch (Exception ignored) {
                // 무시 — 카운터 없이 진행
            }
        }
        final Object finalParentCounter = parentCounter;
        final boolean hasCounterHooks = getMethod != null && setMethod != null && clearMethod != null;

        return () -> {
            Map<String, String> previousMdc = MDC.getCopyOfContextMap();
            if (parentMdc != null) {
                MDC.setContextMap(parentMdc);
            } else {
                MDC.clear();
            }
            Object previousWorkerCounter = null;
            if (hasCounterHooks) {
                try {
                    previousWorkerCounter = getMethod.invoke(null);
                } catch (Exception ignoredGetPrevious) {
                }
            }
            try (Scope ignoredOtelScope = parentOtelContext.makeCurrent()) {
                try {
                    // 비동기 스레드 실행 전 부모 쿼리 카운터 복사 주입 또는 워커 잔여 카운터 격리
                    if (hasCounterHooks) {
                        if (finalParentCounter != null) {
                            setMethod.invoke(null, finalParentCounter);
                        } else {
                            clearMethod.invoke(null);
                        }
                    }
                    runnable.run();
                } catch (Exception e) {
                    if (e instanceof RuntimeException runtime) {
                        throw runtime;
                    }
                    throw new RuntimeException(e);
                } finally {
                    if (hasCounterHooks) {
                        try {
                            if (previousWorkerCounter != null) {
                                setMethod.invoke(null, previousWorkerCounter);
                            } else {
                                clearMethod.invoke(null);
                            }
                        } catch (Exception ignoredClear) {
                        }
                    }
                }
            } finally {
                if (previousMdc != null) {
                    MDC.setContextMap(previousMdc);
                } else {
                    MDC.clear();
                }
            }
        };
    }

    private static Context captureMinimalTraceContext() {
        Context current = Context.current();
        Context minimal = Context.root();
        Span currentSpan = Span.fromContextOrNull(current);
        if (currentSpan != null && currentSpan.getSpanContext().isValid()) {
            minimal = minimal.with(currentSpan);
        }
        Baggage currentBaggage = Baggage.fromContextOrNull(current);
        if (currentBaggage != null && !currentBaggage.isEmpty()) {
            minimal = minimal.with(currentBaggage);
        }
        return minimal;
    }
}
