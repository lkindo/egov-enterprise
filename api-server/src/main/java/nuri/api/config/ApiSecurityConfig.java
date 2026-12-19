package nuri.api.config;

import nuri.api.interceptor.OperationalAuditInterceptor;
import nuri.business.security.iam.EgovAuthenticationProvider;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import nuri.foundation.security.filter.CredentialCookieCsrfPolicy;
import nuri.foundation.security.filter.CredentialRequestTargetFilter;
import nuri.foundation.security.jwt.JwtAuthenticationFilter;
import nuri.foundation.security.jwt.JwtTokenProvider;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.HttpStatusEntryPoint;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import org.springframework.security.crypto.password.PasswordEncoder;
import nuri.business.security.service.EgovPasswordEncoder;
import nuri.business.security.service.PasswordEncoders;
import java.util.List;

@Configuration
@Profile("!mock-security & !mock-security-test & (default | local | dev | prod | security-test | e2e | test)")
@EnableWebSecurity
@org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity(prePostEnabled = true)
@Slf4j
public class ApiSecurityConfig {
        private final JwtTokenProvider jwtTokenProvider;

        /**
         * 관리(actuator) 서버 포트. 미설정이면 애플리케이션 포트와 동일 컨텍스트다.
         * @see #managementPortSeparated()
         */
        @org.springframework.beans.factory.annotation.Value("${management.server.port:}")
        private String managementServerPort;

        @org.springframework.beans.factory.annotation.Value("${server.port:8080}")
        private String serverPort;

        /**
         * 관리 엔드포인트가 <b>애플리케이션 포트에서 분리</b>됐는지 여부. 스크레이프 경로는 인가가 아니라 네트워크로 보호한다.
         *
         * <p>포트만 분리해서는 스크레이프가 풀리지 않는다 — Boot 는 관리 자식 컨텍스트에 부모의 {@code springSecurityFilterChain}
         * 을 다시 걸므로({@code ServletManagementChildContextConfiguration.ServletManagementContextSecurityConfiguration}
         * 이 부모 BeanFactory 에서 그 빈을 꺼내 {@code DelegatingFilterProxyRegistrationBean} 으로 건다),
         * 미인증 Prometheus 스크레이퍼는 {@code api:9090/actuator/prometheus} 에서도 401 을 받는다.
         *
         * <p>이 완화가 안전한 이유: 분리된 관리 포트는 compose 에서 <b>호스트로 노출되지 않고</b>(스크레이퍼는 egov-net 안에서
         * 접근), 분리하면 {@code /actuator/**} 가 <b>애플리케이션 포트(8080)에서 사라지므로</b> 이 permitAll 은 8080 의 표면을
         * 넓히지 않는다. 분리되지 않은 형상(dev·local·e2e)에서는 조건이 거짓이라 {@code OPS_READ} 권한이 그대로 요구된다.
         *
         * <p>이 논거는 전적으로 "관리 포트가 호스트에 노출되지 않는다" 에 의존하며, 그 전제는 {@code ConfigSafetyLinterTest} 가
         * compose 파일을 스캔해 고정한다(H5).
         */
        private boolean managementPortSeparated() {
                return managementServerPort != null
                                && !managementServerPort.isBlank()
                                && !managementServerPort.equals(serverPort)
                                && !"-1".equals(managementServerPort);
        }

        public ApiSecurityConfig(JwtTokenProvider jwtTokenProvider) {
                this.jwtTokenProvider = jwtTokenProvider;
        }

        @Bean
        public PasswordEncoder passwordEncoder() {
                return PasswordEncoders.create();
        }

        @Bean
        public EgovPasswordEncoder egovPasswordEncoder() {
                return new EgovPasswordEncoder();
        }

        @org.springframework.beans.factory.annotation.Value("${cors.allowed-origins}")
        private List<String> allowedOrigins;

        /** CSRF 토큰 쿠키의 Secure 여부. 세션 쿠키와 같은 설정을 따른다(ADR-0010). */
        @org.springframework.beans.factory.annotation.Value("${jwt.cookie.secure:false}")
        private boolean cookieSecure;

        @Bean
        public CorsConfigurationSource corsConfigurationSource() {
                CorsConfiguration configuration = new CorsConfiguration();
                List<String> sanitizedOrigins = allowedOrigins == null
                                ? List.of()
                                : allowedOrigins.stream()
                                                .map(String::trim)
                                                .filter(origin -> !origin.isBlank())
                                                .toList();
                configuration.setAllowedOrigins(sanitizedOrigins);
                configuration.setAllowedMethods(List.of("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"));
                configuration.setAllowedHeaders(List.of("*"));
                configuration.setAllowCredentials(true);
                UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
                source.registerCorsConfiguration("/**", configuration);
                return source;
        }

        /**
         * 경로 패턴 매처({@code AntPathRequestMatcher} 는 Spring Security 6.5 부터 제거 예정).
         *
         * <p><b>두 매처는 의미가 완전히 같지 않다</b> — 후행 슬래시와 경로 파라미터 해석이 갈린다. 이 설정이 쓰는 패턴은
         * <b>전부 단순 접두({@code /x/**})이거나 정확 경로</b>이고(중간 {@code **} · 정규식 없음), 갈릴 수 있는 축은
         * {@code RequestMatcherBoundaryTest} 가 현행 기준으로 동결한다.
         */
        private static RequestMatcher pathMatcher(String pattern) {
                return PathPatternRequestMatcher.withDefaults().matcher(pattern);
        }

        @Bean
        @Order(1)
        public SecurityFilterChain apiSecurityFilterChain(
                        HttpSecurity http,
                        EgovAuthenticationProvider egovAuthenticationProvider,
                        OperationalAuditInterceptor operationalAuditInterceptor,
                        nuri.business.security.authorization.PermissionPolicy permissionPolicy,
                        org.springframework.beans.factory.ObjectProvider<nuri.business.security.filter.RateLimitFilter> rateLimitFilterProvider,
                        GlobalExceptionHandler globalExceptionHandler,
                        org.springframework.web.servlet.LocaleResolver localeResolver,
                        tools.jackson.databind.ObjectMapper objectMapper)
                        throws Exception {
                http
                                .securityMatchers(matchers -> matchers.requestMatchers(
                                                pathMatcher("/api/v1/**"),
                                                pathMatcher("/actuator/**"),
                                                pathMatcher("/ws"),
                                                pathMatcher("/ws/**")))
                                .cors(cors -> cors.configurationSource(corsConfigurationSource()))
                                // 쿠키 자격을 실은 쓰기 요청은 이중 제출 토큰(XSRF-TOKEN 쿠키 = X-XSRF-TOKEN 헤더)을 요구한다.
                                //   브라우저 요청은 Next 프록시가 쿠키를 그대로 넘기므로 늘 여기에 든다. 헤더로만 자격을 보내는
                                //   클라이언트는 위조 대상이 아니다(CredentialCookieCsrfPolicy). SockJS 전송은 커스텀 헤더를
                                //   싣지 못하므로 빼고, WebSocketCookieAuthenticationFilter 가 허용 Origin 을 강제한다.
                                //   인증 때 토큰을 바꾸는 전략은 세션 로그인용이다. 이 체인은 STATELESS 라 세션 관리 필터가 Bearer 로
                                //   인증된 요청마다 그 전략을 불러 토큰을 바꾸고, 동시 요청의 헤더와 쿠키가 어긋난다 — 바꾸지 않는다.
                                .csrf(csrf -> csrf.spa()
                                                .csrfTokenRepository(CredentialCookieCsrfPolicy.tokenRepository(cookieSecure))
                                                .requireCsrfProtectionMatcher(CredentialCookieCsrfPolicy.REQUIRES_TOKEN)
                                                .sessionAuthenticationStrategy(new org.springframework.security.web.authentication.session.NullAuthenticatedSessionStrategy())
                                                .ignoringRequestMatchers(pathMatcher("/ws"), pathMatcher("/ws/**")))
                                .httpBasic(httpBasic -> httpBasic.disable())
                                .formLogin(formLogin -> formLogin.disable())
                                .logout(logout -> logout.disable())
                                .authorizeHttpRequests(auth -> {
                                                // 스트리밍 응답(StreamingResponseBody — 로그·설문·감사 원장 xlsx 내보내기)은 본문을 다 쓴 뒤
                                                //   ASYNC 디스패치로 같은 요청에 다시 들어온다. JWT 필터는 그 재진입에서 돌지 않아(OncePerRequestFilter)
                                                //   인증이 비어 있으므로, 막으면 이미 커밋된 응답이 AccessDenied 로 끊겨 브라우저가 파일을 버린다
                                                //   (ERR_INCOMPLETE_CHUNKED_ENCODING). ASYNC 디스패치는 REQUEST 디스패치에서 인가를 통과한 요청만
                                                //   시작하므로 그 재진입만 연다.
                                                auth.dispatcherTypeMatchers(jakarta.servlet.DispatcherType.ASYNC).permitAll();
                                                // 관리 포트가 분리된 형상에서만 스크레이프 경로를 연다(근거는 managementPortSeparated()).
                                                //   authorizeHttpRequests 는 선언 순서로 매칭하므로 아래 anyRequest 보다 먼저 둔다.
                                                if (managementPortSeparated()) {
                                                        log.info(">>> [W1-12] 관리 포트 분리 감지(server={}, management={}) — /actuator/prometheus 스크레이프 허용(내부망 한정)",
                                                                        serverPort, managementServerPort);
                                                        auth.requestMatchers(pathMatcher("/actuator/prometheus"))
                                                                        .permitAll();
                                                }

                                                auth.anyRequest().access(new nuri.business.security.authorization.OperationAuthorizationManager(
                                                                permissionPolicy));
                                })
                                .exceptionHandling(ex -> ex
                                                .authenticationEntryPoint((request, response, authenticationException) -> {
                                                        var rateLimit = rateLimitFilterProvider.getIfAvailable();
                                                        if (rateLimit != null && !rateLimit.tryAcquireDeniedAuditBudget(request, response)) {
                                                                return;
                                                        }
                                                        operationalAuditInterceptor.publishSecurityFailure(
                                                                        request, HttpStatus.UNAUTHORIZED.value());
                                                        // 컨트롤러의 인증 예외와 같은 본문을 쓴다 — 빈 401 은 클라이언트가 응답 형식으로 사유를 읽지 못한다.
                                                        response.setContentType("application/json;charset=UTF-8");
                                                        response.setStatus(HttpStatus.UNAUTHORIZED.value());
                                                        response.getWriter().write(objectMapper.writeValueAsString(
                                                                        globalExceptionHandler.securityChainUnauthenticated(
                                                                                        localeResolver.resolveLocale(request))));
                                                })
                                                .accessDeniedHandler((request, response, accessDeniedException) -> {
                                                        var rateLimit = rateLimitFilterProvider.getIfAvailable();
                                                        if (rateLimit != null && !rateLimit.tryAcquireDeniedAuditBudget(request, response)) {
                                                                return;
                                                        }
                                                        operationalAuditInterceptor.publishSecurityFailure(
                                                                        request, HttpStatus.FORBIDDEN.value());
                                                        log.warn(">>> Access denied to {}", nuri.foundation.security.util.SafeLog.text(request.getRequestURI()));
                                                        response.setContentType("application/json;charset=UTF-8");
                                                        response.setStatus(HttpStatus.FORBIDDEN.value());
                                                        // CSRF 토큰 누락·불일치도 403 이다. 권한 부족과 다른 원인이므로 문구를 나눈다. 화면은 이 문구를
                                                        //   그대로 보이므로 본문은 전역 예외 처리기가 만든다(같은 문구 원장·같은 응답 형식). 로케일은 컨트롤러와
                                                        //   같은 해석기로 정한다 — 필터 단계의 LocaleContextHolder 는 지원 로케일(ko·en)로 수렴하지 않는다.
                                                        response.getWriter().write(objectMapper.writeValueAsString(
                                                                        globalExceptionHandler.securityChainDenied(
                                                                                        accessDeniedException instanceof org.springframework.security.web.csrf.CsrfException,
                                                                                        localeResolver.resolveLocale(request))));
                                                }))
                                .sessionManagement(session -> session
                                                .sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                                // 활성 체인에 보안 응답 헤더 부여(HSTS/CSP/Referrer/frameOptions 등).
                                // 이 헤더를 정의한 business-core SecurityConfig는 @ConditionalOnMissingClass(ApiSecurityConfig)라
                                // api-server 구동 시 항상 비활성이므로, 여기서 동등 세트를 직접 적용한다.
                                .headers(ApiSecurityConfig::configureSecurityHeaders)
                                .authenticationProvider(egovAuthenticationProvider)
                                .addFilterBefore(new CredentialRequestTargetFilter(),
                                                org.springframework.web.filter.CorsFilter.class)
                                .addFilterBefore(new nuri.foundation.security.filter.OriginValidationFilter(allowedOrigins),
                                                UsernamePasswordAuthenticationFilter.class)
                                .addFilterBefore(new JwtAuthenticationFilter(jwtTokenProvider),
                                                UsernamePasswordAuthenticationFilter.class)
                                .addFilterBefore(new nuri.config.websocket.WebSocketCookieAuthenticationFilter(jwtTokenProvider,allowedOrigins),
                                                JwtAuthenticationFilter.class);
                return http.build();
        }

        @Bean
        @Order(2)
        public SecurityFilterChain legacySecurityFilterChain(HttpSecurity http,
                        org.springframework.core.env.Environment environment) throws Exception {
                http
                                .cors(cors -> cors.configurationSource(corsConfigurationSource()))
                                .csrf(csrf -> csrf
                                                .csrfTokenRepository(CredentialCookieCsrfPolicy.tokenRepository(cookieSecure)))
                                .httpBasic(httpBasic -> httpBasic.disable())
                                .formLogin(formLogin -> formLogin.disable())
                                .logout(logout -> logout.disable())
                                // 문서·정적 경로(/v3/api-docs 포함)도 API 체인과 동일한 보안 헤더·CSP·CORP 를 적용한다(ZAP 90004).
                                //   비운영 환경의 Swagger UI 스크립트·스타일은 유지하고 prod 에서는 default-src 'none' 으로 잠근다.
                                .headers(headers -> configureSecurityHeaders(headers,
                                                environment.acceptsProfiles(org.springframework.core.env.Profiles.of("prod"))
                                                                ? "default-src 'none'; frame-ancestors 'none'"
                                                                : "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"))
                                .authorizeHttpRequests(auth -> {
                                                auth.requestMatchers(
                                                                pathMatcher("/css/**"),
                                                                pathMatcher("/js/**"),
                                                                pathMatcher("/images/**"),
                                                                pathMatcher("/"),
                                                                pathMatcher("/favicon.ico"),
                                                                pathMatcher("/error"))
                                                                .permitAll();
                                                // Swagger/OpenAPI 문서는 운영(prod)에서 OPS_READ 권한 뒤로 숨긴다
                                                // (미인증 전체 API 스펙 노출 = 공격 표면 지도 제공 방지). dev/local 등은 편의상 공개 유지.
                                                RequestMatcher[] docs = {
                                                                pathMatcher("/v3/api-docs/**"),
                                                                pathMatcher("/swagger-ui/**"),
                                                                pathMatcher("/swagger-ui.html")
                                                };
                                                if (environment.acceptsProfiles(org.springframework.core.env.Profiles.of("prod"))) {
                                                        auth.requestMatchers(docs).hasAuthority("OPS_READ");
                                                } else {
                                                        auth.requestMatchers(docs).permitAll();
                                                }
                                                auth.anyRequest().authenticated();
                                })
                                .exceptionHandling(ex -> ex
                                                .authenticationEntryPoint(
                                                                new HttpStatusEntryPoint(HttpStatus.UNAUTHORIZED)))
                                .sessionManagement(session -> session
                                                .sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                                .addFilterBefore(new CredentialRequestTargetFilter(),
                                                org.springframework.web.filter.CorsFilter.class)
                                .addFilterBefore(new JwtAuthenticationFilter(jwtTokenProvider),
                                                UsernamePasswordAuthenticationFilter.class);
                return http.build();
        }

        private static void configureSecurityHeaders(
                        org.springframework.security.config.annotation.web.configurers.HeadersConfigurer<HttpSecurity> headers) {
                configureSecurityHeaders(headers, "default-src 'none'; frame-ancestors 'none'");
        }

        private static void configureSecurityHeaders(
                        org.springframework.security.config.annotation.web.configurers.HeadersConfigurer<HttpSecurity> headers,
                        String cspDirectives) {
                // 프레임·XSS 필터·HSTS 값은 프런트 헌법 제10조의 보안 헤더 베이스라인(Next 정적 헤더)과 같게 둔다 — 같은 출처의
                //   응답이 경로에 따라 다른 정책을 말하지 않게 한다. 모든 체인의 CSP 가 frame-ancestors 'none' 이라 DENY 와 맞고,
                //   X-XSS-Protection 은 폐기된 필터(XS-Leaks 벡터)라 끈다(0).
                headers
                                .frameOptions(frame -> frame.deny())
                                .contentTypeOptions(org.springframework.security.config.Customizer.withDefaults())
                                .xssProtection(xss -> xss.headerValue(
                                                org.springframework.security.web.header.writers.XXssProtectionHeaderWriter.HeaderValue.DISABLED))
                                .httpStrictTransportSecurity(hsts -> hsts
                                                .maxAgeInSeconds(63072000L)
                                                .includeSubDomains(true)
                                                .preload(true))
                                .referrerPolicy(referrer -> referrer.policy(
                                                org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN))
                                // 교차 출처 no-cors 하위 리소스 로드를 막는다(ZAP 90004).
                                .crossOriginResourcePolicy(corp -> corp.policy(
                                                org.springframework.security.web.header.writers.CrossOriginResourcePolicyHeaderWriter.CrossOriginResourcePolicy.SAME_ORIGIN))
                                .contentSecurityPolicy(csp -> csp.policyDirectives(cspDirectives));
        }

        @Bean
        public AuthenticationManager authenticationManager(org.springframework.security.config.annotation.authentication.configuration.AuthenticationConfiguration authenticationConfiguration) throws Exception {
                return authenticationConfiguration.getAuthenticationManager();
        }
}
