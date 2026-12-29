package nuri.api.interceptor;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.extern.slf4j.Slf4j;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.annotation.PrivacyAccess;
import nuri.foundation.core.annotation.SensitiveOperation;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.audit.SensitiveAuditPort.Context;
import nuri.foundation.core.audit.SensitiveAuditPort.Outcome;
import nuri.foundation.core.event.AuditEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.net.ClientIpResolver;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.http.server.PathContainer;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.async.AsyncRequestTimeoutException;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.AsyncHandlerInterceptor;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import org.springframework.web.util.pattern.PathPattern;

/** The durable ATTEMPTED barrier precedes handler invocation; completion never implies client receipt. */
@Slf4j
@Component
public class SensitiveAuditInterceptor implements AsyncHandlerInterceptor {
    private static final String FINISHED = "nuri.audit.sensitiveFinished";
    static final String PREPARED = "nuri.audit.sensitivePrepared";
    private final SensitiveAuditPort audit;
    private final ClientIpResolver clientIp;
    private final ObjectProvider<RequestMappingHandlerMapping> handlers;
    private final String contextPath;

    @Autowired
    public SensitiveAuditInterceptor(SensitiveAuditPort audit, ClientIpResolver clientIp,
            @Qualifier("requestMappingHandlerMapping") ObjectProvider<RequestMappingHandlerMapping> handlers,
            @Value("${server.servlet.context-path:}") String contextPath) {
        this.audit = audit;
        this.clientIp = clientIp;
        this.handlers = handlers;
        this.contextPath = normalizeContextPath(contextPath);
    }

    public SensitiveAuditInterceptor(SensitiveAuditPort audit, ClientIpResolver clientIp,
            ObjectProvider<RequestMappingHandlerMapping> handlers) {
        this(audit, clientIp, handlers, "");
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (!(handler instanceof HandlerMethod method) || description(method) == null
                || request.getAttribute(SensitiveAuditPort.REQUEST_ATTRIBUTE) != null) return true;
        // 사유를 받는 작업은 사유가 없으면 원장에 시도도 남기지 않고 핸들러 전에 400 이다(@PrivacyAccess#reasonParameter).
        String description = withReason(method, request, description(method));
        var actorLoginId = SecurityUtil.getCurrentLoginId();
        Context context = new Context(UUID.randomUUID().toString(), operation(method),
                actorLoginId.orElse("ANONYMOUS"),
                actorLoginId.isPresent() ? SecurityUtil.getCurrentEsntlId().orElse(null) : null,
                clientIp.resolve(request), description, null, isDownload(method));
        audit.attempted(context); // Failure escapes before any sensitive handler/body is run.
        request.setAttribute(SensitiveAuditPort.REQUEST_ATTRIBUTE, context);
        request.setAttribute(FINISHED, new AtomicBoolean());
        return true;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception ex) {
        if (!(request.getAttribute(SensitiveAuditPort.REQUEST_ATTRIBUTE) instanceof Context context)
                || !(request.getAttribute(FINISHED) instanceof AtomicBoolean finished)
                || !finished.compareAndSet(false, true)) return;
        int status = ex != null && response.getStatus() < 400 ? 500 : response.getStatus();
        Outcome outcome = classifyOutcome(request, status, ex);
        try {
            audit.completed(context, outcome, status);
        } catch (RuntimeException unavailable) {
            // ATTEMPTED/PREPARED remains unresolved. Never rewrite it to a fabricated success.
            log.error("민감 요청 종료 감사 실패: 요청={}, 단계={}", context.requestId(), outcome);
        }
    }

    private static Outcome classifyOutcome(HttpServletRequest request, int status, Exception ex) {
        if (Boolean.TRUE.equals(request.getAttribute(SensitiveAuditResponseFilter.OUTPUT_FAILED)) || interrupted(ex)) {
            return Outcome.INTERRUPTED;
        }
        if (status == 401 || status == 403) {
            return Outcome.DENIED;
        }
        if (ex != null || status >= 400) {
            return Outcome.FAILED;
        }
        return status == 304 ? Outcome.NOT_MODIFIED : Outcome.SUCCEEDED;
    }

    /** Security-filter denials happen before MVC; resolve declarations from the actual handler mappings. */
    @EventListener
    public void securityDenied(AuditEvent event) {
        if (event.serviceName() != null
                || (event.statusCode() != 401 && event.statusCode() != 403)
                || event.url() == null || event.url().isBlank()) return;
        var mapping = handlers.getIfAvailable();
        if (mapping == null) return;
        var path = PathContainer.parsePath(resolveEventPath(event));
        findMostSpecificMarkedHandler(mapping, event.httpMethod(), path).ifPresent(entry -> {
            var method = entry.getValue();
            var context = new Context(UUID.randomUUID().toString(), operation(method), event.userId(),
                    event.esntlId(), event.clientIp(), description(method), null);
            audit.recordDenied(context, event.statusCode());
        });
    }

    private String resolveEventPath(AuditEvent event) {
        if (event.applicationPath() != null && !event.applicationPath().isBlank()) {
            return stripQuery(event.applicationPath());
        }
        return resolveApplicationPath(event.url());
    }

    private Optional<Map.Entry<RequestMappingInfo, HandlerMethod>> findMostSpecificMarkedHandler(
            RequestMappingHandlerMapping mapping, String httpMethod, PathContainer path) {
        String matchMethod = "HEAD".equals(httpMethod) ? "GET" : httpMethod;
        return markedHandlers(mapping).stream()
                .filter(entry -> entry.getKey().getMethodsCondition().getMethods().stream()
                        .anyMatch(method -> method.name().equals(matchMethod)))
                .filter(entry -> entry.getKey().getPathPatternsCondition() != null
                        && entry.getKey().getPathPatternsCondition().getPatterns().stream()
                                .anyMatch(pattern -> pattern.matches(path)))
                .min(Comparator.comparing(
                        entry -> entry.getKey().getPathPatternsCondition().getPatterns().stream()
                                .filter(pattern -> pattern.matches(path))
                                .min(PathPattern.SPECIFICITY_COMPARATOR)
                                .orElseThrow(),
                        PathPattern.SPECIFICITY_COMPARATOR));
    }

    static String normalizeContextPath(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        while (trimmed.endsWith("/") && trimmed.length() > 1) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        if (trimmed.isEmpty() || "/".equals(trimmed)) return "";
        return trimmed.startsWith("/") ? trimmed : "/" + trimmed;
    }

    static String stripContextPath(String rawPath, String normalizedContextPath) {
        if (rawPath == null) return null;
        String pathOnly = stripQuery(rawPath);
        if (!normalizedContextPath.isEmpty() && pathOnly.startsWith(normalizedContextPath)) {
            String remainder = pathOnly.substring(normalizedContextPath.length());
            if (remainder.isEmpty()) return "/";
            if (remainder.startsWith("/")) return remainder;
        }
        return pathOnly;
    }

    private static String stripQuery(String rawPath) {
        int queryIdx = rawPath.indexOf('?');
        return queryIdx >= 0 ? rawPath.substring(0, queryIdx) : rawPath;
    }

    String resolveApplicationPath(String rawUrl) {
        return stripContextPath(rawUrl, contextPath);
    }

    /**
     * 표지가 있는 핸들러 매핑. 매핑은 기동 때 정해지므로 처음 쓸 때 한 번만 거른다(2026-11-24) — 종전에는 인증 전 거부(401·403)마다 전체
     * 핸들러 매핑을 훑었다. 거부 기록(시도·거부 두 행)은 그대로 남긴다: 줄이면 원장이 보여야 할 시도를 잃는다.
     */
    private volatile List<Map.Entry<RequestMappingInfo, HandlerMethod>> markedHandlers;

    private List<Map.Entry<RequestMappingInfo, HandlerMethod>> markedHandlers(RequestMappingHandlerMapping mapping) {
        var cached = markedHandlers;
        if (cached == null) {
            // 기동 직후 거절 응답이 겹쳐도 한 번만 거른다 — 첫 초기화만 잠근다.
            synchronized (this) {
                cached = markedHandlers;
                if (cached == null) {
                    cached = mapping.getHandlerMethods().entrySet().stream()
                            .filter(entry -> description(entry.getValue()) != null)
                            .map(entry -> Map.entry(entry.getKey(), entry.getValue()))
                            .toList();
                    markedHandlers = cached;
                }
            }
        }
        return cached;
    }

    static String description(HandlerMethod method) {
        var privacy = method.getMethodAnnotation(PrivacyAccess.class);
        var mutation = method.getMethodAnnotation(SensitiveOperation.class);
        return privacy != null ? privacy.value() : mutation != null ? mutation.value() : null;
    }

    /** 사유 길이. 원장 설명(스냅숏 4000자 상한) 안에 넉넉히 들어가고, 한두 글자의 형식적 입력은 받지 않는다. */
    static final int REASON_MIN_LENGTH = 2;
    static final int REASON_MAX_LENGTH = 200;

    /**
     * [2026-10-20] 사유를 받는 개인정보 접근(내보내기 등)이면 사유를 검사해 설명 뒤에 붙인다. 제어 문자는 공백으로 바꾼다(원장
     * 설명은 한 줄이다). 사유가 없거나 길이가 맞지 않으면 핸들러를 부르기 전에 400 이다 — 사유 없는 내보내기를 원장에 남겼다가
     * 거부하지 않는다. 시도에 붙인 설명이 응답 준비·완료 단계와 개인정보 접근 기록에도 그대로 실린다(같은 감사 문맥).
     */
    static String withReason(HandlerMethod method, HttpServletRequest request, String description) {
        var privacy = method.getMethodAnnotation(PrivacyAccess.class);
        if (privacy == null || privacy.reasonParameter().isEmpty()) return description;
        String raw = request.getParameter(privacy.reasonParameter());
        String reason = raw == null ? "" : raw.replaceAll("\\p{Cntrl}", " ").strip();
        if (reason.length() < REASON_MIN_LENGTH || reason.length() > REASON_MAX_LENGTH) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "사유를 " + REASON_MIN_LENGTH + "~" + REASON_MAX_LENGTH + "자로 입력하세요.");
        }
        return description + " — 사유: " + reason;
    }

    private static boolean isDownload(HandlerMethod method) {
        var privacy = method.getMethodAnnotation(PrivacyAccess.class);
        return privacy != null && privacy.download();
    }

    private static String operation(HandlerMethod method) {
        return method.getBeanType().getSimpleName() + "#" + method.getMethod().getName();
    }

    private static boolean interrupted(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof IOException || cause instanceof AsyncRequestTimeoutException) return true;
        }
        return false;
    }
}
