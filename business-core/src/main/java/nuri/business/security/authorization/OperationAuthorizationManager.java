package nuri.business.security.authorization;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Supplier;
import org.springframework.http.server.PathContainer;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.authorization.AuthorizationManager;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.access.intercept.RequestAuthorizationContext;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;

/** Exact HTTP method plus the most specific reviewed path; unknown operations are denied. */
public final class OperationAuthorizationManager implements AuthorizationManager<RequestAuthorizationContext> {
    private record Entry(PermissionPolicy.Binding binding, PathPattern pattern) {}
    private record MethodIndex(Map<String, Entry> exactByPath, List<Entry> patternEntries, List<Entry> allEntries) {}

    private final PermissionPolicy policy;
    private final Map<String, MethodIndex> indexByMethod;

    public OperationAuthorizationManager(PermissionPolicy policy) {
        this.policy = policy;
        Map<String, List<Entry>> grouped = new LinkedHashMap<>();
        for (PermissionPolicy.Binding binding : policy.bindings()) {
            String method = Objects.requireNonNull(binding.method(), "Operation binding method must not be null");
            String pathSpec = Objects.requireNonNull(binding.path(), "Operation binding path must not be null");
            PathPattern pattern = PathPatternParser.defaultInstance.parse(pathSpec);
            grouped.computeIfAbsent(method, ignored -> new ArrayList<>())
                    .add(new Entry(binding, pattern));
        }
        Map<String, MethodIndex> built = new LinkedHashMap<>(grouped.size());
        grouped.forEach((method, rawEntries) -> {
            List<Entry> sorted = rawEntries.stream()
                    .sorted((a, b) -> PathPattern.SPECIFICITY_COMPARATOR.compare(a.pattern(), b.pattern()))
                    .toList();
            Map<String, Entry> exactByPath = new LinkedHashMap<>();
            List<Entry> patternEntries = new ArrayList<>();
            // ';'·'%'가 없는 요청은 리터럴 exactByPath O(1) 조회 후 patternEntries 를 특이성 순으로 탐색한다.
            // 단일 문자 '?' 패턴은 리터럴과 비교기 동점이 될 수 있으나 실제 매니페스트는 '?' 를 쓰지 않는다.
            for (Entry entry : sorted) {
                if (entry.pattern().hasPatternSyntax()) {
                    patternEntries.add(entry);
                } else {
                    exactByPath.putIfAbsent(entry.binding().path(), entry);
                }
            }
            built.put(method, new MethodIndex(Map.copyOf(exactByPath), List.copyOf(patternEntries), sorted));
        });
        this.indexByMethod = Map.copyOf(built);
    }

    @Override
    public AuthorizationDecision authorize(Supplier<? extends Authentication> authentication, RequestAuthorizationContext context) {
        var request = context.getRequest();
        String rawUri = request.getRequestURI();
        String rawMethod = request.getMethod();
        if (rawUri == null || rawMethod == null) {
            return new AuthorizationDecision(false);
        }
        String contextPath = request.getContextPath();
        String uri = rawUri.substring(contextPath != null ? contextPath.length() : 0);
        PermissionPolicy.Binding matched = match(rawMethod, uri);
        return matched != null
                ? new AuthorizationDecision(policy.allows(authentication.get(), matched))
                : new AuthorizationDecision(false);
    }

    PermissionPolicy.Binding match(String method, String uri) {
        if (method == null || uri == null) {
            return null;
        }
        String effectiveMethod = "HEAD".equals(method) ? "GET" : method;
        MethodIndex index = indexByMethod.get(effectiveMethod);
        if (index == null) {
            return null;
        }
        var path = PathContainer.parsePath(uri);
        Entry matched = findMatch(index, uri, path);
        return matched != null ? matched.binding() : null;
    }

    private static Entry findMatch(MethodIndex index, String uri, PathContainer path) {
        if (uri.indexOf(';') < 0 && uri.indexOf('%') < 0) {
            Entry exact = index.exactByPath().get(uri);
            if (exact != null && exact.pattern().matches(path)) {
                return exact;
            }
            for (Entry entry : index.patternEntries()) {
                if (entry.pattern().matches(path)) {
                    return entry;
                }
            }
            return null;
        }
        for (Entry entry : index.allEntries()) {
            if (entry.pattern().matches(path)) {
                return entry;
            }
        }
        return null;
    }
}
