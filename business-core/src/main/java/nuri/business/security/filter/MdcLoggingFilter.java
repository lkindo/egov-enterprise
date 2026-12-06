package nuri.business.security.filter;

import io.micrometer.tracing.Tracer;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

/**
 * 응답에 추적 ID를 실어 주는 필터.
 *
 * <p>이 필터는 <b>MDC 를 건드리지 않는다</b>. traceId 의 소유권은 OTel 브리지 단독이고(Boot 기본 로그 패턴
 * {@code %correlationId} 가 MDC 의 traceId/spanId 를 읽는다), 이 필터는 그 값을 응답 헤더로 <b>에코</b>하기만 한다 —
 * 헤더와 로그가 같은 값을 가져 헤더 값으로 로그를 찾을 수 있다. 클라이언트가 보낸 {@code X-Trace-Id} 는 받지 않는다
 * (검사 없이 MDC·로그에 반영하면 개행으로 로그를 위조할 수 있다).
 *
 * <p>스팬이 없으면(관측 비활성 등) 헤더를 생략한다 — 없는 것을 있는 척 만들지 않는다.
 */
@Component
// 관측 필터(HIGHEST_PRECEDENCE + 1) **안쪽**이어야 스팬이 열린 뒤에 실행된다.
@Order(Ordered.HIGHEST_PRECEDENCE + 2)
public class MdcLoggingFilter extends OncePerRequestFilter {

    private static final String TRACE_HEADER = "X-Trace-Id";

    /** Tracer 는 관측 자동설정이 꺼진 컨텍스트(단위 테스트 등)에는 없을 수 있다. */
    private final ObjectProvider<Tracer> tracerProvider;

    public MdcLoggingFilter(ObjectProvider<Tracer> tracerProvider) {
        this.tracerProvider = tracerProvider;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {

        currentTraceId().ifPresent(traceId -> response.setHeader(TRACE_HEADER, traceId));
        filterChain.doFilter(request, response);
    }

    private java.util.Optional<String> currentTraceId() {
        Tracer tracer = tracerProvider.getIfAvailable();
        if (tracer == null) {
            return java.util.Optional.empty();
        }
        var span = tracer.currentSpan();
        if (span == null) {
            return java.util.Optional.empty();
        }
        return java.util.Optional.ofNullable(span.context().traceId());
    }
}
