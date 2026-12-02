package nuri.api.config;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

import org.springframework.beans.factory.InitializingBean;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.CompositePropertySource;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.EnumerablePropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.stereotype.Component;

/**
 * prod 프로파일 기동 시 미해결 환경변수 플레이스홀더(${...})나 공백으로 남은 필수 설정을 차단한다.
 * {@code @ConfigurationProperties}와 {@code @Value} 양쪽 모두에서 조용히 리터럴 문자열이 바인딩되는 사고를 방지한다.
 */
@Component
@Profile("prod & !test")
public class ProdRequiredPropertiesGuard implements InitializingBean {

    private static final List<String> REQUIRED_PROD_KEYS = List.of(
            "spring.mail.host",
            "spring.datasource.url",
            "spring.datasource.jdbc-url",
            "spring.datasource.username",
            "spring.datasource.password",
            "Globals.File.algorithmKey",
            "jwt.signing.active-kid",
            "jwt.signing.keys-json",
            // [2026-11-25] 운영은 주민등록번호를 키링(AES-256-GCM v2 봉투)으로만 새로 쓴다. 비우면 종전 ARIA(IV·MAC 없는
            //   결정적 암호)로 저장돼 같은 번호가 같은 암호문이 되고 변조를 알 수 없었다 — deploy.sh 만 요구하던 것을 앱도 요구한다.
            "nuri.crypto.rrno.active-key-id",
            "nuri.crypto.rrno.keys-json"
    );

    private static final String KEY_CORS_ALLOWED_ORIGINS = "cors.allowed-origins";
    private static final String KEY_MFA_REQUIRE_PROTECTED = "nuri.security.mfa.require-protected";
    private static final String KEY_MFA_ACTIVE_KEY_ID = "nuri.security.mfa.active-key-id";
    private static final String KEY_MFA_KEYS_JSON = "nuri.security.mfa.keys-json";

    private static final Pattern UNRESOLVED_PLACEHOLDER_PATTERN = Pattern.compile("\\$\\{[^}]+}");

    private final ConfigurableEnvironment environment;

    public ProdRequiredPropertiesGuard(ConfigurableEnvironment environment) {
        this.environment = environment;
    }

    @Override
    public void afterPropertiesSet() {
        validate();
    }

    void validate() {
        Set<String> missingOrUnresolved = new LinkedHashSet<>();

        for (String key : REQUIRED_PROD_KEYS) {
            if (isMissingOrUnresolved(key, true)) {
                missingOrUnresolved.add(key);
            }
        }

        validateCorsAllowedOrigins(missingOrUnresolved);
        validateMfaProperties(missingOrUnresolved);

        for (PropertySource<?> propertySource : flattenPropertySources()) {
            if (!(propertySource instanceof EnumerablePropertySource<?> enumerableSource)) {
                continue;
            }
            if (!isProdPropertySource(propertySource.getName())) {
                continue;
            }
            for (String propertyName : enumerableSource.getPropertyNames()) {
                Object rawValue = enumerableSource.getProperty(propertyName);
                if (rawValue instanceof String rawString
                        && UNRESOLVED_PLACEHOLDER_PATTERN.matcher(rawString).find()
                        && isMissingOrUnresolved(propertyName, false)) {
                    missingOrUnresolved.add(propertyName);
                }
            }
        }

        if (!missingOrUnresolved.isEmpty()) {
            // 비밀 값이 예외 메시지와 로그에 노출되지 않도록 프로퍼티 키 이름만 기록한다.
            throw new IllegalStateException(
                    "Missing or unresolved required prod configuration properties: "
                            + String.join(", ", missingOrUnresolved)
            );
        }
    }

    private void validateCorsAllowedOrigins(Set<String> missingOrUnresolved) {
        if (isMissingOrUnresolved(KEY_CORS_ALLOWED_ORIGINS, true)) {
            missingOrUnresolved.add(KEY_CORS_ALLOWED_ORIGINS);
            return;
        }
        String rawOrigins = environment.getProperty(KEY_CORS_ALLOWED_ORIGINS);
        if (rawOrigins == null) {
            missingOrUnresolved.add(KEY_CORS_ALLOWED_ORIGINS);
            return;
        }
        boolean hasOrigin = false;
        for (String origin : rawOrigins.split(",")) {
            String trimmed = origin.trim();
            if (trimmed.contains("*")) {
                missingOrUnresolved.add(KEY_CORS_ALLOWED_ORIGINS);
                return;
            }
            if (!trimmed.isEmpty()) {
                hasOrigin = true;
            }
        }
        if (!hasOrigin) {
            missingOrUnresolved.add(KEY_CORS_ALLOWED_ORIGINS);
        }
    }

    private void validateMfaProperties(Set<String> missingOrUnresolved) {
        String requireProtected;
        try {
            requireProtected = environment.getProperty(KEY_MFA_REQUIRE_PROTECTED);
        } catch (IllegalArgumentException ex) {
            missingOrUnresolved.add(KEY_MFA_REQUIRE_PROTECTED);
            return;
        }
        if (requireProtected == null
                || requireProtected.isBlank()
                || UNRESOLVED_PLACEHOLDER_PATTERN.matcher(requireProtected).find()) {
            missingOrUnresolved.add(KEY_MFA_REQUIRE_PROTECTED);
            return;
        }
        String normalized = requireProtected.trim().toLowerCase(Locale.ROOT);
        if (!"true".equals(normalized) && !"false".equals(normalized)) {
            missingOrUnresolved.add(KEY_MFA_REQUIRE_PROTECTED);
            return;
        }
        if ("true".equals(normalized)) {
            if (isMissingOrUnresolved(KEY_MFA_ACTIVE_KEY_ID, true)) {
                missingOrUnresolved.add(KEY_MFA_ACTIVE_KEY_ID);
            }
            if (isMissingOrUnresolved(KEY_MFA_KEYS_JSON, true)) {
                missingOrUnresolved.add(KEY_MFA_KEYS_JSON);
            }
        }
    }

    private boolean isMissingOrUnresolved(String key, boolean rejectBlank) {
        String resolved;
        try {
            resolved = environment.getProperty(key);
        } catch (IllegalArgumentException ex) {
            return true;
        }
        if (resolved == null) {
            return true;
        }
        if (rejectBlank && resolved.isBlank()) {
            return true;
        }
        return UNRESOLVED_PLACEHOLDER_PATTERN.matcher(resolved).find();
    }

    private static boolean isProdPropertySource(String sourceName) {
        return sourceName != null && sourceName.toLowerCase(Locale.ROOT).contains("application-prod");
    }

    private List<PropertySource<?>> flattenPropertySources() {
        List<PropertySource<?>> flattened = new ArrayList<>();
        for (PropertySource<?> propertySource : environment.getPropertySources()) {
            collectPropertySource(propertySource, flattened);
        }
        return flattened;
    }

    private static void collectPropertySource(PropertySource<?> propertySource, List<PropertySource<?>> sink) {
        if (propertySource instanceof CompositePropertySource composite) {
            for (PropertySource<?> nested : composite.getPropertySources()) {
                collectPropertySource(nested, sink);
            }
            return;
        }
        sink.add(propertySource);
    }
}
