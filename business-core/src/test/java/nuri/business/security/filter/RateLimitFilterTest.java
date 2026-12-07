package nuri.business.security.filter;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.io.IOException;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

class RateLimitFilterTest {

    /** [W1-07] 신뢰 프록시 기본값(사설 대역 포함). 기본 remoteAddr 127.0.0.1 이 신뢰 대상이라 XFF 가 읽힌다. */
    private static final String TRUSTED = "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16";

    private RateLimitFilter filter;
    private FilterChain filterChain;
    private SimpleMeterRegistry meterRegistry;

    @BeforeEach
    void setUp() {
        // [2026-09-14 ADR-0019] 한도는 JVM 시스템 프로퍼티가 아니라 생성자(설정 속성)로 받는다.
        meterRegistry = new SimpleMeterRegistry();
        filter = newFilter(100, 20, meterRegistry);
        filterChain = mock(FilterChain.class);
    }

    private static RateLimitFilter newFilter(int requestsPerMinute, int loginRequestsPerMinute) {
        return newFilter(requestsPerMinute, loginRequestsPerMinute, null);
    }

    private static RateLimitFilter newFilter(int requestsPerMinute, int loginRequestsPerMinute, MeterRegistry registry) {
        return newFilter(requestsPerMinute, loginRequestsPerMinute, RateLimitFilter.DEFAULT_DENIED_REQUESTS_PER_MINUTE, registry);
    }

    private static RateLimitFilter newFilter(int requestsPerMinute, int loginRequestsPerMinute,
            int deniedRequestsPerMinute, MeterRegistry registry) {
        StaticListableBeanFactory beans = new StaticListableBeanFactory();
        if (registry != null) {
            beans.addBean("meterRegistry", registry);
        }
        return new RateLimitFilter(new nuri.foundation.security.net.ClientIpResolver(TRUSTED),
                requestsPerMinute, loginRequestsPerMinute, deniedRequestsPerMinute,
                beans.getBeanProvider(MeterRegistry.class));
    }

    private double rejected(String bucket) {
        Counter counter = meterRegistry.find(RateLimitFilter.REJECTION_METRIC)
                .tag(RateLimitFilter.REJECTION_BUCKET_TAG, bucket).counter();
        return counter == null ? 0 : counter.count();
    }

    @Test
    void loginBucketComparesTheDecodedPath() throws ServletException, IOException {
        RateLimitFilter tight = newFilter(100, 1);
        for (String encoded : new String[] {"/api/v1/auth/logi%6e", "/api/v1/auth/login;a=b"}) {
            MockHttpServletResponse first = sendTo(tight, "198.51.100." + encoded.length(), encoded, "/api/v1/auth/login");
            MockHttpServletResponse second = sendTo(tight, "198.51.100." + encoded.length(), encoded, "/api/v1/auth/login");
            assertEquals(200, first.getStatus());
            assertEquals(429, second.getStatus(), "인코딩한 로그인 경로가 로그인 버킷을 비껴갔다: " + encoded);
        }
    }

    @Test
    void passwordChangeSharesTheLoginBudgetButTokenReissueDoesNot() throws ServletException, IOException {
        RateLimitFilter tight = newFilter(100, 1);
        String password = "/api/v1/users/me/password";
        assertEquals(200, sendTo(tight, "198.51.100.50", password, password).getStatus());
        assertEquals(429, sendTo(tight, "198.51.100.50", password, password).getStatus());

        String reissue = "/api/v1/auth/reissue";
        assertEquals(200, sendTo(tight, "198.51.100.51", reissue, reissue).getStatus());
        assertEquals(200, sendTo(tight, "198.51.100.51", reissue, reissue).getStatus(), "토큰 재발급은 로그인 버킷을 쓰지 않는다");
    }

    private MockHttpServletResponse sendTo(RateLimitFilter target, String remoteAddr, String rawUri, String servletPath)
            throws ServletException, IOException {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(remoteAddr);
        request.setRequestURI(rawUri);
        request.setServletPath(servletPath);
        MockHttpServletResponse response = new MockHttpServletResponse();
        target.doFilter(request, response, filterChain);
        return response;
    }

    private MockHttpServletResponse send(String remoteAddr, String uri) throws ServletException, IOException {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(remoteAddr);
        request.setRequestURI(uri);
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, filterChain);
        return response;
    }

    @Test
    @DisplayName("로그인은 전용 한도에서 차단된다 (로그인 20 기준)")
    void testLoginRateLimiting() throws ServletException, IOException {
        for (int i = 0; i < 20; i++) {
            assertEquals(200, send("192.168.0.1", "/api/v1/auth/login").getStatus(), "Attempt " + (i + 1) + " should be allowed");
        }

        MockHttpServletResponse blocked = send("192.168.0.1", "/api/v1/auth/login");

        assertEquals(429, blocked.getStatus());
        assertEquals("application/json;charset=UTF-8", blocked.getContentType());
        // [W0-P1-6 보완] 429 가 관측 가능해야 한다.
        assertEquals(1, filter.rejectedCountForTest(), "429 거절은 카운터에 계상되어야 한다");
        // [2026-09-14] 경보 원천 — 429 는 http.server.requests 에 잡히지 않으므로 이 메트릭이 유일한 신호다.
        assertEquals(1.0, rejected("login"), "로그인 버킷 거절은 bucket=login 으로 계상되어야 한다");
        assertEquals(0.0, rejected("all"), "로그인 거절이 전체 버킷 거절로 계상되면 한도 조정 근거가 뒤섞인다");
    }

    @Test
    @DisplayName("[2026-09-14] 로그인 한도를 다 쓴 IP 도 일반 API 는 계속 쓴다 — 로그인 거절이 전체 한도를 깎지 않는다")
    void loginLimitDoesNotConsumeGeneralLimit() throws ServletException, IOException {
        for (int i = 0; i < 25; i++) {
            send("192.168.0.2", "/api/v1/auth/login");
        }

        assertEquals(429, send("192.168.0.2", "/api/v1/auth/login").getStatus());
        // 허용된 로그인 20건만 전체 한도(100)를 썼으므로 일반 요청 80건이 남는다.
        for (int i = 0; i < 80; i++) {
            assertEquals(200, send("192.168.0.2", "/api/v1/boards").getStatus(), "general request " + (i + 1));
        }
        assertEquals(429, send("192.168.0.2", "/api/v1/boards").getStatus());
    }

    @Test
    @DisplayName("[W0-P1-6] 허용된 요청은 429 카운터를 올리지 않는다 — 카운터가 요청 수가 아니라 거절 수여야 한다")
    void testRejectionCounterCountsOnlyRejections() throws ServletException, IOException {
        for (int i = 0; i < 5; i++) {
            send("192.168.0.77", "/api/v1/boards");
        }

        assertEquals(0, filter.rejectedCountForTest(), "허용된 요청은 거절 카운터에 잡히면 안 된다");
        assertEquals(0.0, rejected("login") + rejected("all"), "허용된 요청은 거절 메트릭에 잡히면 안 된다");
    }

    @Test
    @DisplayName("일반 API 요청은 전체 한도까지 허용된다")
    void testNormalApiRateLimiting() throws ServletException, IOException {
        for (int i = 0; i < 100; i++) {
            assertEquals(200, send("10.0.0.1", "/api/v1/board/list").getStatus());
        }

        assertEquals(429, send("10.0.0.1", "/api/v1/board/list").getStatus());
        assertEquals(1.0, rejected("all"), "전체 버킷 거절은 bucket=all 로 계상되어야 한다");
    }

    /**
     * 경보 규칙은 Prometheus 노출 이름에 결속한다. 점 표기 → 밑줄 + {@code _total} 변환을 추론하지 않고 실제
     * Prometheus 레지스트리의 scrape 출력으로 고정한다 — observability-alert-rules 계약이 이 문자열을 참조한다.
     */
    @Test
    @DisplayName("[2026-09-14] Prometheus 로는 security_ratelimit_rejected_total{bucket=...} 로 노출된다")
    void exportsPrometheusCounterName() throws ServletException, IOException {
        io.micrometer.prometheusmetrics.PrometheusMeterRegistry prometheus =
                new io.micrometer.prometheusmetrics.PrometheusMeterRegistry(
                        io.micrometer.prometheusmetrics.PrometheusConfig.DEFAULT);
        filter = newFilter(1, 1, prometheus);

        send("10.0.0.10", "/api/v1/auth/login");
        send("10.0.0.10", "/api/v1/auth/login");

        org.junit.jupiter.api.Assertions.assertTrue(
                prometheus.scrape().contains("security_ratelimit_rejected_total{bucket=\"login\"} 1.0"),
                prometheus.scrape());
    }

    @Test
    @DisplayName("[2026-09-14] 메트릭 레지스트리가 없어도 필터는 생성되고 429 를 낸다 — 선택 주입이 레이트리밋을 빼지 않는다")
    void limitsWithoutMeterRegistry() throws ServletException, IOException {
        filter = newFilter(1, 1);

        assertEquals(200, send("10.0.0.9", "/api/v1/boards").getStatus());
        assertEquals(429, send("10.0.0.9", "/api/v1/boards").getStatus());
        assertEquals(1, filter.rejectedCountForTest());
    }

    @Test
    @DisplayName("[2026-09-14] 한도 0 이하는 모든 요청 거부가 되므로 기동 시점에 거절한다")
    void rejectsNonPositiveLimits() {
        assertThrows(IllegalStateException.class, () -> newFilter(0, 20));
        assertThrows(IllegalStateException.class, () -> newFilter(100, 0));
        assertThrows(IllegalStateException.class, () -> newFilter(100, 20, 0, null));
    }

    @Test
    @DisplayName("거부 확정 예산(denied)을 소진하면 tryAcquireDeniedAuditBudget 이 429 로 거부하고 동일 IP 정상 요청은 계속 통과한다")
    void deniedAuditBudgetExhaustionWrites429AndKeepsLegitimateSameIpTrafficPassing() throws Exception {
        io.micrometer.prometheusmetrics.PrometheusMeterRegistry prometheus =
                new io.micrometer.prometheusmetrics.PrometheusMeterRegistry(
                        io.micrometer.prometheusmetrics.PrometheusConfig.DEFAULT);
        RateLimitFilter strictDenied = newFilter(100, 30, 3, prometheus);
        for (int i = 0; i < 3; i++) {
            MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/v1/admin/users");
            req.setRemoteAddr("203.0.113.10");
            org.junit.jupiter.api.Assertions.assertTrue(
                    strictDenied.tryAcquireDeniedAuditBudget(req, new MockHttpServletResponse()));
        }

        MockHttpServletRequest exceededReq = new MockHttpServletRequest("GET", "/api/v1/admin/users");
        exceededReq.setRemoteAddr("203.0.113.10");
        MockHttpServletResponse blocked = new MockHttpServletResponse();
        org.junit.jupiter.api.Assertions.assertFalse(strictDenied.tryAcquireDeniedAuditBudget(exceededReq, blocked));
        assertEquals(429, blocked.getStatus());
        assertEquals("application/json;charset=UTF-8", blocked.getContentType());
        assertEquals("60", blocked.getHeader("X-Rate-Limit-Retry-After-Seconds"));
        assertEquals("60", blocked.getHeader("Retry-After"));
        // 서비스의 요청 한도 초과(CommonErrorCode.TOO_MANY_REQUESTS)와 같은 코드·봉투다.
        String body = blocked.getContentAsString();
        org.junit.jupiter.api.Assertions.assertTrue(body.contains("\"code\":\"C015\""), body);
        org.junit.jupiter.api.Assertions.assertTrue(body.contains("\"status\":429"), body);
        assertEquals(1, strictDenied.rejectedCountForTest());
        org.junit.jupiter.api.Assertions.assertTrue(
                prometheus.scrape().contains("security_ratelimit_rejected_total{bucket=\"denied\"} 1.0"),
                prometheus.scrape());
        assertEquals(1L, strictDenied.deniedBucketCountForTest());

        // 같은 NAT IP 의 정상 인가 요청은 거부 예산 소진 뒤에도 doFilter 를 정상 통과한다.
        FilterChain okChain = (req, res) -> ((jakarta.servlet.http.HttpServletResponse) res).setStatus(200);
        MockHttpServletRequest legitimate = new MockHttpServletRequest("GET", "/api/v1/boards");
        legitimate.setRemoteAddr("203.0.113.10");
        MockHttpServletResponse okRes = new MockHttpServletResponse();
        strictDenied.doFilter(legitimate, okRes, okChain);
        assertEquals(200, okRes.getStatus());
    }

    @Test
    @DisplayName("동시 401/403 거부 폭주 시 denied 버킷은 설정 상한 이상 감사 쓰기를 허용하지 않는다")
    void concurrentDeniedRequestsAreBoundedAtomically() throws Exception {
        int limit = 3;
        int threads = 20;
        RateLimitFilter strictDenied = newFilter(100, 30, limit, meterRegistry);
        var ready = new java.util.concurrent.CountDownLatch(threads);
        var start = new java.util.concurrent.CountDownLatch(1);
        var accepted = new java.util.concurrent.atomic.AtomicInteger();
        var rejected429 = new java.util.concurrent.atomic.AtomicInteger();
        var pool = java.util.concurrent.Executors.newFixedThreadPool(threads);
        try {
            java.util.List<java.util.concurrent.Future<?>> futures = new java.util.ArrayList<>();
            for (int i = 0; i < threads; i++) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    start.await();
                    MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/v1/admin/users");
                    req.setRemoteAddr("203.0.113.99");
                    MockHttpServletResponse res = new MockHttpServletResponse();
                    if (strictDenied.tryAcquireDeniedAuditBudget(req, res)) {
                        accepted.incrementAndGet();
                    } else {
                        assertEquals(429, res.getStatus());
                        rejected429.incrementAndGet();
                    }
                    return null;
                }));
            }
            ready.await();
            start.countDown();
            for (var future : futures) {
                future.get();
            }
        } finally {
            pool.shutdownNow();
        }
        assertEquals(limit, accepted.get());
        assertEquals(threads - limit, rejected429.get());
        assertEquals((double) (threads - limit), rejected("denied"));
    }

    @Test
    @DisplayName("servletPath 가 비어 있을 때 contextPath 경계를 떼어 로그인·비밀번호 경로를 판정한다")
    void requestPathStripsExactContextPathOnBoundary() throws Exception {
        RateLimitFilter tight = newFilter(100, 1, 10, meterRegistry);
        MockHttpServletRequest prefixed = new MockHttpServletRequest();
        prefixed.setRemoteAddr("203.0.113.50");
        prefixed.setContextPath("/app");
        prefixed.setRequestURI("/app/api/v1/users/me/password");
        MockHttpServletResponse first = new MockHttpServletResponse();
        tight.doFilter(prefixed, first, filterChain);
        assertEquals(200, first.getStatus());

        MockHttpServletResponse second = new MockHttpServletResponse();
        tight.doFilter(prefixed, second, filterChain);
        assertEquals(429, second.getStatus());
        assertEquals(1.0, rejected("login"));

        // /apple 는 /app 의 경계 일치가 아니므로 잘리지 않고 일반 경로(/apple/...)로 처리된다.
        MockHttpServletRequest collision = new MockHttpServletRequest();
        collision.setRemoteAddr("203.0.113.51");
        collision.setContextPath("/app");
        collision.setRequestURI("/apple/api/v1/users/me/password");
        tight.doFilter(collision, new MockHttpServletResponse(), filterChain);
        tight.doFilter(collision, new MockHttpServletResponse(), filterChain);
        assertEquals(1.0, rejected("login"));
    }

    @Test
    @DisplayName("비-HTTP 요청/응답은 필터링 없이 체인으로 통과한다")
    void nonHttpServletPassesThrough() throws Exception {
        jakarta.servlet.ServletRequest rawReq = mock(jakarta.servlet.ServletRequest.class);
        jakarta.servlet.ServletResponse rawRes = mock(jakarta.servlet.ServletResponse.class);
        filter.doFilter(rawReq, rawRes, filterChain);
        verify(filterChain).doFilter(rawReq, rawRes);
    }

    /**
     * [W0-14 회귀 게이트] 버킷 맵 무한 증가 차단.
     *
     * <p>버킷 키는 클라이언트 IP 이므로 헤더만 바꿔 보내는 요청으로 엔트리를 무한 생성시켜 OOM 을 만들 수 있었다.
     * 상한(100,000)의 2배를 주입해 맵이 유한하게 유지되는지 확인한다.
     *
     * <p>위반 주입 검증: {@code buckets} 를 ConcurrentHashMap 으로 되돌리면 이 단언이 red 가 된다.
     */
    @Test
    @DisplayName("[W0-14] 서로 다른 IP 가 대량 유입돼도 버킷 맵은 상한 내로 유지된다")
    void testBucketMapIsBounded() throws ServletException, IOException {
        final int injected = 200_000;
        for (int i = 0; i < injected; i++) {
            MockHttpServletRequest req = new MockHttpServletRequest();
            req.setRequestURI("/api/v1/board/list");
            req.addHeader("X-Forwarded-For",
                    "10." + ((i >> 16) & 0xFF) + "." + ((i >> 8) & 0xFF) + "." + (i & 0xFF));
            filter.doFilter(req, new MockHttpServletResponse(), filterChain);
        }

        long size = filter.bucketCountForTest();
        org.junit.jupiter.api.Assertions.assertTrue(size <= 100_000L,
                "버킷 맵이 상한을 초과했다(=무한 증가 회귀): size=" + size + ", 주입=" + injected);
    }
}
