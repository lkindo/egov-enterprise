package nuri.api.config;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import nuri.api.controller.UserApiController;
import nuri.api.interceptor.OperationalAuditInterceptor;
import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.security.annotation.WithMockCustomUserSecurityContextFactory;
import nuri.business.security.filter.RateLimitFilter;
import nuri.business.security.iam.EgovAuthenticationProvider;
import nuri.business.service.user.UserService;
import nuri.business.support.ControllerTestSupport;
import nuri.foundation.security.jwt.JwtTokenProvider;
import nuri.foundation.security.net.ClientIpResolver;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Bean;
import org.springframework.data.domain.PageImpl;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.Collections;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = UserApiController.class)
@ActiveProfiles({ "test", "security-test" })
@TestPropertySource(properties = "nuri.security.rate-limit.denied-requests-per-minute=2")
@ContextConfiguration(classes = {
        ApiSecurityConfig.class,
        ClientIpResolver.class,
        nuri.business.security.authorization.PermissionPolicy.class,
        ApiSecurityDeniedRateLimitTest.MeterRegistryTestConfig.class
})
@DisplayName("ApiSecurityConfig 401/403 거부 예산 연동 테스트")
class ApiSecurityDeniedRateLimitTest extends ControllerTestSupport {

    @TestConfiguration(proxyBeanMethods = false)
    static class MeterRegistryTestConfig {
        @Bean
        SimpleMeterRegistry simpleMeterRegistry() {
            return new SimpleMeterRegistry();
        }
    }

    @MockitoBean
    private EgovAuthenticationProvider egovAuthenticationProvider;

    @MockitoBean
    private JwtTokenProvider jwtTokenProvider;

    @MockitoBean
    private UserService userService;

    @MockitoBean
    private OperationalAuditInterceptor operationalAuditInterceptor;

    @Autowired
    private MeterRegistry meterRegistry;

    @WithMockCustomUser(role = "ADMIN")
    @SuppressWarnings("unused")
    private static void adminPrincipalFixture() {
    }

    @Test
    @DisplayName("403 반복 시 감사 발행 직전 429 로 단락되고 bucket=denied 메트릭이 증가한다")
    @WithMockCustomUser(role = "USER")
    void exhaustedForbiddenBudgetStopsSecurityFailureAudit() throws Exception {
        String ip403 = "198.51.100.21";
        Counter existing = meterRegistry.find(RateLimitFilter.REJECTION_METRIC).tag("bucket", "denied").counter();
        double before = existing == null ? 0.0 : existing.count();

        mockMvc.perform(get("/api/v1/admin/system/users").with(req -> {
            req.setRemoteAddr(ip403);
            return req;
        })).andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/admin/system/users").with(req -> {
            req.setRemoteAddr(ip403);
            return req;
        })).andExpect(status().isForbidden());
        mockMvc.perform(get("/api/v1/admin/system/users").with(req -> {
            req.setRemoteAddr(ip403);
            return req;
        })).andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("C429"));

        verify(operationalAuditInterceptor, times(2)).publishSecurityFailure(any(), eq(403));
        double after = meterRegistry.find(RateLimitFilter.REJECTION_METRIC).tag("bucket", "denied").counter().count();
        assertThat(after - before).isEqualTo(1.0);
    }

    @Test
    @DisplayName("동일 IP 가 미인증 401 예산을 소진한 뒤에도 인증된 정상 권한 요청은 200 을 받는다")
    void sameIpAuthorizedRequestPassesAfterUnauthorizedExhaustion() throws Exception {
        String sharedNatIp = "198.51.100.22";
        when(operationalAuditInterceptor.preHandle(any(), any(), any())).thenReturn(true);
        when(userService.getPagedUserList(any(), any(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));

        mockMvc.perform(get("/api/v1/admin/system/users").with(req -> {
            req.setRemoteAddr(sharedNatIp);
            return req;
        })).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/admin/system/users").with(req -> {
            req.setRemoteAddr(sharedNatIp);
            return req;
        })).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/admin/system/users").with(req -> {
            req.setRemoteAddr(sharedNatIp);
            return req;
        })).andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("C429"));
        verify(operationalAuditInterceptor, times(2)).publishSecurityFailure(any(), eq(401));

        WithMockCustomUser adminRole = ApiSecurityDeniedRateLimitTest.class
                .getDeclaredMethod("adminPrincipalFixture")
                .getAnnotation(WithMockCustomUser.class);
        SecurityContext adminContext = new WithMockCustomUserSecurityContextFactory().createSecurityContext(adminRole);

        mockMvc.perform(get("/api/v1/admin/system/users")
                .with(SecurityMockMvcRequestPostProcessors.securityContext(adminContext))
                .with(req -> {
                    req.setRemoteAddr(sharedNatIp);
                    return req;
                }))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
    }
}
