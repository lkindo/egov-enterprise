package nuri.business.service.auth.sso;

import java.net.URI;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.oidc.OidcProvider;
import nuri.foundation.security.oidc.OidcSettings;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** 통합로그인 설정(ADR-0086). 켰는데 값이 빠졌으면 여기서 서버가 뜨지 않는다. */
@Configuration(proxyBeanMethods = false)
class SsoConfig {

    @Bean
    OidcSettings oidcSettings(@Value("${nuri.security.oidc.enabled:false}") boolean enabled,
            @Value("${nuri.security.oidc.issuer:}") String issuer,
            @Value("${nuri.security.oidc.client-id:}") String clientId,
            @Value("${nuri.security.oidc.client-secret:}") String clientSecret,
            @Value("${nuri.security.oidc.redirect-uri:}") String redirectUri,
            @Value("${nuri.security.oidc.loopback-allowed:false}") boolean loopbackAllowed) {
        // 꺼 둔 배포에 남은 틀린 주소가 서버를 멈추지 않게 읽기 전에 돌려준다.
        if (!enabled) return OidcSettings.disabled();
        return new OidcSettings(true, issuer, clientId, clientSecret, redirectUri.isBlank() ? null : URI.create(redirectUri), loopbackAllowed);
    }

    @Bean
    @ConditionalOnProperty(name = "nuri.security.oidc.enabled", havingValue = "true")
    OidcProvider oidcProvider(OidcSettings settings) {
        return new OidcProvider(settings, ServiceTime.clock());
    }
}
