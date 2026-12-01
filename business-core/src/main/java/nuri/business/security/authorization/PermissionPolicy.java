package nuri.business.security.authorization;

import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.core.io.ClassPathResource;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Component;

/** Method and request authorization share the reviewed operation binding manifest. */
@Component("permissionPolicy")
public class PermissionPolicy {
    public record Binding(String method, String path, String handler, String access, String permission,
                          List<String> excludedGroups) {}
    private final List<Binding> bindings;
    private final Map<String, List<Binding>> bindingsByHandler;

    public PermissionPolicy() {
        this(loadDefaultBindings());
    }

    PermissionPolicy(List<Binding> bindings) {
        this.bindings = List.copyOf(Objects.requireNonNull(bindings, "bindings"));
        Map<String, List<Binding>> grouped = new LinkedHashMap<>();
        for (Binding binding : this.bindings) {
            String handler = Objects.requireNonNull(binding.handler(), "Operation binding handler must not be null");
            grouped.computeIfAbsent(handler, ignored -> new ArrayList<>()).add(binding);
        }
        Map<String, List<Binding>> frozen = new LinkedHashMap<>(grouped.size());
        grouped.forEach((handler, rows) -> frozen.put(handler, List.copyOf(rows)));
        this.bindingsByHandler = Map.copyOf(frozen);
    }

    private static List<Binding> loadDefaultBindings() {
        try (var stream = new ClassPathResource("authorization/operation-bindings.json").getInputStream()) {
            return JsonMapper.builder().configureForJackson2().build()
                    .readValue(stream, new TypeReference<List<Binding>>() {});
        } catch (IOException | JacksonException e) {
            throw new IllegalStateException("Operation policy cannot be loaded", e);
        }
    }

    public List<Binding> bindings() { return bindings; }

    public boolean allowed(Authentication authentication, String handler) {
        if (handler == null) return false;
        List<Binding> matched = bindingsByHandler.get(handler);
        if (matched == null) return false;
        for (Binding row : matched) {
            if (allows(authentication, row)) return true;
        }
        return false;
    }

    public boolean allows(Authentication authentication, Binding binding) {
        if ("PUBLIC".equals(binding.access())) return true;
        if (!authenticated(authentication)) return false;
        if (binding.excludedGroups() != null && authentication.getPrincipal() instanceof CustomUserDetails user
                && user.getGroups().stream().anyMatch(binding.excludedGroups()::contains)) return false;
        if ("AUTHENTICATED".equals(binding.access())) return true;
        return "PERMISSION".equals(binding.access()) && has(authentication, binding.permission());
    }

    public boolean isSystem(Authentication authentication) {
        return authenticated(authentication) && authentication.getPrincipal() instanceof CustomUserDetails user
                && user.getGroups().contains("ROLE_SYSTEM");
    }

    public static boolean authenticated(Authentication authentication) {
        return authentication != null && authentication.isAuthenticated() && !(authentication instanceof AnonymousAuthenticationToken)
                && authentication.getPrincipal() instanceof CustomUserDetails user && user.isEnabled() && user.isAccountNonLocked();
    }

    public static boolean has(Authentication authentication, String permission) {
        return permission != null && PermissionCodes.ALL.contains(permission) && authenticated(authentication)
                && authentication.getAuthorities().stream().anyMatch(a -> permission.equals(a.getAuthority()));
    }
}
