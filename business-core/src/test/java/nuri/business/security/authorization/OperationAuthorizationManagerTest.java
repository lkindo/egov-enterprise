package nuri.business.security.authorization;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.access.intercept.RequestAuthorizationContext;

import static org.assertj.core.api.Assertions.assertThat;
import static nuri.business.security.authorization.PermissionPolicyTest.principal;

/** 예시 권한은 core 코드(부서 업무)다 — 생성물은 권한 목록을 구성 코드로 줄인다(Phase 2 10단계 10b). */
class OperationAuthorizationManagerTest {

    @Test
    void sameUrlUsesExactHttpMethodPermissions() {
        var manager = manager(List.of(
                binding("GET", "/api/v1/probe", "DEPT_JOB_READ"),
                binding("POST", "/api/v1/probe", "DEPT_JOB_CREATE"),
                binding("PUT", "/api/v1/probe", "DEPT_JOB_UPDATE"),
                binding("DELETE", "/api/v1/probe", "DEPT_JOB_DELETE")));
        Authentication reader = principal(List.of("CONTENT"), List.of("DEPT_JOB_READ"), true, "N");
        assertThat(granted(manager, reader, "GET", "/api/v1/probe")).isTrue();
        for (String method : List.of("POST", "PUT", "DELETE", "PATCH", "OPTIONS")) {
            assertThat(granted(manager, reader, method, "/api/v1/probe")).as(method).isFalse();
        }
        assertThat(granted(manager, principal(List.of("CONTENT"), List.of("DEPT_JOB_DELETE"), true, "N"),
                "DELETE", "/api/v1/probe")).isTrue();
    }

    @Test
    void unknownPathAndEmptyManifestReturnExplicitDenial() {
        Authentication admin = principal(List.of("ROLE_ADMIN"), PermissionCodes.ALL.stream().toList(), true, "N");
        var manager = manager(List.of(binding("GET", "/api/v1/known", "DEPT_JOB_READ")));
        assertThat(granted(manager, admin, "GET", "/api/v1/unknown")).isFalse();
        assertThat(granted(manager(List.of()), admin, "GET", "/api/v1/known")).isFalse();
    }

    @Test
    void literalPathTakesPrecedenceOverVariableAndNeverUnionsPermissions() {
        var manager = manager(List.of(
                binding("GET", "/api/v1/probe/{id}", "DEPT_JOB_READ"),
                binding("GET", "/api/v1/probe/export", "FILE_READ_ALL")));
        Authentication reader = principal(List.of("CONTENT"), List.of("DEPT_JOB_READ"), true, "N");
        assertThat(granted(manager, reader, "GET", "/api/v1/probe/42")).isTrue();
        assertThat(granted(manager, reader, "GET", "/api/v1/probe/export")).isFalse();
        Authentication exporter = principal(List.of("CONTENT"), List.of("FILE_READ_ALL"), true, "N");
        assertThat(granted(manager, exporter, "GET", "/api/v1/probe/export")).isTrue();
        assertThat(granted(manager, exporter, "GET", "/api/v1/probe/42")).isFalse();
    }

    @Test
    void headUsesGetPermissionAndApplicationContextPathIsRemoved() {
        var manager = manager(List.of(binding("GET", "/api/v1/probe", "DEPT_JOB_READ")));
        Authentication reader = principal(List.of(), List.of("DEPT_JOB_READ"), true, "N");
        MockHttpServletRequest request = new MockHttpServletRequest("HEAD", "/tenant/api/v1/probe");
        request.setContextPath("/tenant");
        var decision = manager.authorize(
                () -> reader, new RequestAuthorizationContext(request));
        assertThat(decision).isNotNull();
        assertThat(decision.isGranted()).isTrue();
        assertThat(granted(manager, principal(List.of(), List.of(), true, "N"), "HEAD", "/api/v1/probe")).isFalse();
    }

    @Test
    void anonymousAndGroupNameAloneCannotAccessOperation() {
        var manager = manager(List.of(binding("GET", "/api/v1/probe", "DEPT_JOB_READ")));
        assertThat(granted(manager, null, "GET", "/api/v1/probe")).isFalse();
        assertThat(granted(manager, principal(List.of("ROLE_ADMIN"), List.of(), true, "N"), "GET", "/api/v1/probe")).isFalse();
        assertThat(granted(manager, principal(List.of("ROLE_ADMIN"), List.of("DEPT_JOB_READ"), false, "N"), "GET", "/api/v1/probe")).isFalse();
    }

    @Test
    void privacyExclusionAndZeroGroupAuthOnlyAreEnforcedAtHttpBoundary() {
        var manager = manager(List.of(
                new PermissionPolicy.Binding("GET", "/privacy", "fixture#privacy", "PERMISSION", "PRIVACY_READ", List.of("ROLE_SYSTEM")),
                new PermissionPolicy.Binding("GET", "/self", "fixture#self", "AUTHENTICATED", null, null),
                new PermissionPolicy.Binding("POST", "/login", "fixture#login", "PUBLIC", null, null)));
        assertThat(granted(manager, principal(List.of("ROLE_SYSTEM", "PRIVACY"), List.of("PRIVACY_READ"), true, "N"), "GET", "/privacy")).isFalse();
        assertThat(granted(manager, principal(List.of(), List.of(), true, "N"), "GET", "/self")).isTrue();
        assertThat(granted(manager, null, "GET", "/self")).isFalse();
        assertThat(granted(manager, null, "POST", "/login")).isTrue();
        assertThat(granted(manager, null, "GET", "/login")).isFalse();
    }

    @Test
    void matrixParametersPercentEncodingNullMethodAndDuplicateLiteralOrderArePreserved() {
        var manager = manager(List.of(
                binding("GET", "/api/v1/{id}", "DEPT_JOB_READ"),
                binding("GET", "/api/v1/probe", "FILE_READ_ALL"),
                binding("GET", "/api/v1/dup", "FILE_READ_ALL"),
                binding("GET", "/api/v1/dup", "DEPT_JOB_READ")));
        Authentication reader = principal(List.of("CONTENT"), List.of("DEPT_JOB_READ"), true, "N");
        Authentication fileReader = principal(List.of("CONTENT"), List.of("FILE_READ_ALL"), true, "N");

        assertThat(granted(manager, fileReader, "GET", "/api/v1/probe;v=1")).isTrue();
        assertThat(granted(manager, reader, "GET", "/api/v1/probe;v=1")).isFalse();
        assertThat(granted(manager, fileReader, "GET", "/api/v1/pr%6Fbe")).isTrue();
        assertThat(granted(manager, reader, "GET", "/api/v1/pr%6Fbe")).isFalse();
        assertThat(granted(manager, fileReader, "GET", "/api/v1/dup")).isTrue();
        assertThat(granted(manager, reader, "GET", "/api/v1/dup")).isFalse();

        var nullMethodRequest = new MockHttpServletRequest(null, "/api/v1/probe");
        var decision = manager.authorize(() -> fileReader, new RequestAuthorizationContext(nullMethodRequest));
        assertThat(decision).isNotNull();
        assertThat(decision.isGranted()).isFalse();
    }

    @Test
    void indexedAuthorizationMatchesLinearSpecificityScanAcrossRealManifest() {
        var realPolicy = new PermissionPolicy();
        assertThat(realPolicy.bindings()).noneMatch(b -> b.path().contains("?"));

        var manager = new OperationAuthorizationManager(realPolicy);
        var sortedLinear = realPolicy.bindings().stream()
                .map(b -> Map.entry(b, org.springframework.web.util.pattern.PathPatternParser.defaultInstance.parse(b.path())))
                .sorted((a, b) -> org.springframework.web.util.pattern.PathPattern.SPECIFICITY_COMPARATOR
                        .compare(a.getValue(), b.getValue()))
                .toList();
        Authentication fullUser = principal(
                List.of("CONTENT"), PermissionCodes.ALL.stream().toList(), true, "N");
        Authentication zeroPermUser = principal(List.of("CONTENT"), List.of(), true, "N");

        for (PermissionPolicy.Binding row : realPolicy.bindings()) {
            String sampleUri = row.path().replaceAll("\\{[^}]+}", "42");
            for (String probeUri : List.of(sampleUri, sampleUri + "/", sampleUri + ";v=1", percentEncodeLastChar(sampleUri))) {
                for (String method : List.of(row.method(), "HEAD", "DELETE")) {
                    String effectiveMethod = "HEAD".equals(method) ? "GET" : method;
                    var pathContainer = org.springframework.http.server.PathContainer.parsePath(probeUri);
                    PermissionPolicy.Binding expected = sortedLinear.stream()
                            .filter(e -> e.getKey().method().equals(effectiveMethod) && e.getValue().matches(pathContainer))
                            .findFirst()
                            .map(Map.Entry::getKey)
                            .orElse(null);
                    assertThat(manager.match(method, probeUri))
                            .as("%s %s (selected binding)", method, probeUri)
                            .isSameAs(expected);
                    assertThat(granted(manager, fullUser, method, probeUri))
                            .as("%s %s (fullUser)", method, probeUri)
                            .isEqualTo(expected != null && realPolicy.allows(fullUser, expected));
                    if (expected != null && "PERMISSION".equals(expected.access())) {
                        Authentication exactPermUser = principal(
                                List.of("CONTENT"), List.of(expected.permission()), true, "N");
                        assertThat(granted(manager, exactPermUser, method, probeUri))
                                .as("%s %s (exactPerm %s)", method, probeUri, expected.permission())
                                .isTrue();
                        assertThat(granted(manager, zeroPermUser, method, probeUri))
                                .as("%s %s (zeroPerm denied)", method, probeUri)
                                .isFalse();
                    }
                }
            }
        }
        assertThat(manager.match("GET", "/api/v1/non-existent-operation")).isNull();
        assertThat(granted(manager, fullUser, "GET", "/api/v1/non-existent-operation")).isFalse();
    }

    private static String percentEncodeLastChar(String uri) {
        char last = uri.charAt(uri.length() - 1);
        return uri.substring(0, uri.length() - 1) + String.format("%%%02X", (int) last);
    }

    private static OperationAuthorizationManager manager(List<PermissionPolicy.Binding> bindings) {
        return new OperationAuthorizationManager(new PermissionPolicy(bindings));
    }

    private static PermissionPolicy.Binding binding(String method, String path, String permission) {
        return new PermissionPolicy.Binding(method, path, "fixture#method", "PERMISSION", permission, null);
    }

    private static boolean granted(OperationAuthorizationManager manager, Authentication auth, String method, String path) {
        var decision = manager.authorize(
                () -> auth, new RequestAuthorizationContext(new MockHttpServletRequest(method, path)));
        assertThat(decision).isNotNull();
        return decision.isGranted();
    }
}
