package nuri.business.security.filter;

import io.github.bucket4j.Bandwidth;
import io.github.bucket4j.Bucket;
import jakarta.servlet.*;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.context.annotation.Profile;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;

import java.io.IOException;
import java.time.Duration;
import java.util.concurrent.TimeUnit;

/**
 * Enterprise Rate Limiting Filter using Bucket4j
 * Prevents brute-force and DoS attacks with token bucket algorithm.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
@Profile("!stress-test & !bottleneck-test")
public class RateLimitFilter implements Filter {

    /** 감사 로그·로그인 IP 제한과 동일한 신뢰 경계 판정을 공유한다. */
    private final nuri.foundation.security.net.ClientIpResolver clientIpResolver;

    /**
     * 한도는 운영 설정으로 받는다(ADR-0019).
     *
     * <p>로그인 기본값({@value #DEFAULT_LOGIN_REQUESTS_PER_MINUTE})은 작게 둔다. 분당 2,000회 수준이면 한 IP 가 여러 계정에 같은
     * 비밀번호를 뿌리는 대입(password spraying)을 막지 못한다 — 계정 잠금은 계정마다 세기 때문이다. 한 IP 를 여럿이 쓰는
     * 형상(NAT·앞단 없는 개발 스택·userland-proxy)에서는 거절 로그를 보고 환경변수로 올린다(application.yml 주석).
     */
    public static final int DEFAULT_REQUESTS_PER_MINUTE = 10000;
    public static final int DEFAULT_LOGIN_REQUESTS_PER_MINUTE = 30;
    public static final int DEFAULT_DENIED_REQUESTS_PER_MINUTE = 120;

    private final int requestsPerMinute;
    private final int loginRequestsPerMinute;
    private final int deniedRequestsPerMinute;

    /**
     * 429 거절 카운터 메트릭 이름 — Prometheus 에서는 {@code security_ratelimit_rejected_total} 이다.
     * {@code config/observability/prometheus-alert-rules.yml} 의 경보가 이 이름에 결속하며,
     * {@code scripts/observability-alert-rules-contract.test.mjs} 가 두 곳의 정합을 고정한다. 바꾸면 경보가 끊긴다.
     */
    public static final String REJECTION_METRIC = "security.ratelimit.rejected";

    /**
     * 거절 버킷 태그. 값은 {@code login}·{@code denied}·{@code all} 과 로그인 해시 동시 실행 상한의 {@code login-hash}
     * ({@code EgovAuthenticationProvider}) 넷뿐이다 — IP·URI 를 태그로 두면 시계열이 무한히 늘어난다.
     */
    public static final String REJECTION_BUCKET_TAG = "bucket";

    /** 현재 비밀번호를 대입할 수 있는 경로라 로그인과 같은 예산을 쓴다. 토큰 재발급은 정상 세션이 늘 부르므로 넣지 않는다. */
    private static final String PASSWORD_CHANGE_PATH = "/api/v1/users/me/password";

    /**
     * 선택 주입. 이 필터는 {@code HIGHEST_PRECEDENCE} 라 HTTP 관측 필터보다 먼저 응답을 끝내므로
     * 429 는 {@code http.server.requests} 에 **잡히지 않는다**. 그래서 경보의 원천은 이 카운터다.
     * 레지스트리가 없는 컨텍스트에서도 필터 생성이 실패하지 않도록 {@link org.springframework.beans.factory.ObjectProvider} 로 받는다.
     */
    private final org.springframework.beans.factory.ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meterRegistryProvider;

    @org.springframework.beans.factory.annotation.Autowired
    public RateLimitFilter(nuri.foundation.security.net.ClientIpResolver clientIpResolver,
            @org.springframework.beans.factory.annotation.Value("${nuri.security.rate-limit.requests-per-minute:"
                    + DEFAULT_REQUESTS_PER_MINUTE + "}") int requestsPerMinute,
            @org.springframework.beans.factory.annotation.Value("${nuri.security.rate-limit.login-requests-per-minute:"
                    + DEFAULT_LOGIN_REQUESTS_PER_MINUTE + "}") int loginRequestsPerMinute,
            @org.springframework.beans.factory.annotation.Value("${nuri.security.rate-limit.denied-requests-per-minute:"
                    + DEFAULT_DENIED_REQUESTS_PER_MINUTE + "}") int deniedRequestsPerMinute,
            org.springframework.beans.factory.ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meterRegistryProvider) {
        if (requestsPerMinute < 1 || loginRequestsPerMinute < 1 || deniedRequestsPerMinute < 1) {
            // 0 이하는 "제한 없음" 이 아니라 모든 요청 거부가 된다 — 조용히 전체 장애로 뜨지 않게 기동에서 막는다.
            throw new IllegalStateException("요청 제한 한도는 1 이상이어야 합니다: requests-per-minute="
                    + requestsPerMinute + ", login-requests-per-minute=" + loginRequestsPerMinute
                    + ", denied-requests-per-minute=" + deniedRequestsPerMinute);
        }
        this.clientIpResolver = clientIpResolver;
        this.requestsPerMinute = requestsPerMinute;
        this.loginRequestsPerMinute = loginRequestsPerMinute;
        this.deniedRequestsPerMinute = deniedRequestsPerMinute;
        this.meterRegistryProvider = meterRegistryProvider;
    }

    public RateLimitFilter(nuri.foundation.security.net.ClientIpResolver clientIpResolver,
            int requestsPerMinute,
            int loginRequestsPerMinute,
            org.springframework.beans.factory.ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meterRegistryProvider) {
        this(clientIpResolver, requestsPerMinute, loginRequestsPerMinute,
                DEFAULT_DENIED_REQUESTS_PER_MINUTE, meterRegistryProvider);
    }

    /** 버킷 맵 상한. 초과 시 W-TinyLFU 가 저빈도 키부터 축출한다. */
    private static final long MAX_BUCKETS = 100_000L;

    /**
     * 미접근 축출 시간. refill 주기(1분)보다 충분히 길어야 한다 —
     * 이보다 짧으면 '축출 = 즉시 한도 리셋'이 되어 대기만으로 제한을 우회할 수 있다.
     */
    private static final long EXPIRE_AFTER_ACCESS_MINUTES = 10L;

    /**
     * 클라이언트 IP 별 버킷. 키마다 엔트리가 생기므로 무제한 맵이면 출발지를 바꿔 가며 보내는 요청으로 엔트리를 무한히
     * 만들어 OOM 을 낼 수 있다. 상한 + 미접근 축출로 유한화한다.
     *
     * <p>⚠ 상한이 줄이는 것은 '버킷 맵의 크기'이지 '허용 요청 수'가 아니다. 레이트 한도(capacity)와 무관하다.
     * <p>⚠ 이것은 메모리 무한 증가만 막는다. XFF 위조를 통한 레이트리밋 우회는 신뢰 프록시 경계({@link #getClientIp})가
     * 막는다 — 상한을 '레이트리밋이 견고하다'는 근거로 읽지 말 것.
     */
    private final Cache<String, Bucket> buckets = newBucketCache();

    /** 로그인 전용 버킷. 전체 버킷과 같은 상한·축출 규칙을 쓴다(키 무한 증가 방어는 동일하게 필요하다). */
    private final Cache<String, Bucket> loginBuckets = newBucketCache();

    /** 401/403 반복 거부 IP 전용 버킷. 인증·인가 실패로 인한 DB 감사 쓰기 증폭을 앞단에서 차단한다. */
    private final Cache<String, Bucket> deniedBuckets = newBucketCache();

    private static Cache<String, Bucket> newBucketCache() {
        return Caffeine.newBuilder()
                .maximumSize(MAX_BUCKETS)
                .expireAfterAccess(EXPIRE_AFTER_ACCESS_MINUTES, TimeUnit.MINUTES)
                .build();
    }

    private static Bucket perMinuteBucket(int capacity) {
        Bandwidth limit = Bandwidth.builder()
                .capacity(capacity)
                .refillGreedy(capacity, Duration.ofMinutes(1))
                .build();
        return Bucket.builder()
                .addLimit(limit)
                .build();
    }

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        if (!(request instanceof HttpServletRequest httpRequest)
                || !(response instanceof HttpServletResponse httpResponse)) {
            chain.doFilter(request, response);
            return;
        }

        String clientIp = getClientIp(httpRequest);
        String path = requestPath(httpRequest);
        boolean login = path.contains("/auth/login")
                || path.startsWith("/api/v1/auth/mfa/")
                || path.equals(PASSWORD_CHANGE_PATH);

        // 로그인은 전용 버킷을 먼저 본다 — 로그인 한도를 넘긴 요청이 전체 한도까지 깎지 않게 한다.
        String deniedBy = null;
        if (login && !loginBuckets.get(clientIp, k -> perMinuteBucket(loginRequestsPerMinute)).tryConsume(1)) {
            deniedBy = "login";
        } else if (!buckets.get(clientIp, k -> perMinuteBucket(requestsPerMinute)).tryConsume(1)) {
            deniedBy = "all";
        }

        if (deniedBy == null) {
            chain.doFilter(request, response);
        } else {
            recordRejection(httpRequest, clientIp, deniedBy);
            writeTooManyRequests(httpResponse);
        }
    }

    /**
     * 401/403 거부가 확정된 시점에 감사 쓰기 직전 호출한다.
     * IP 별 거부 예산을 원자적으로 1 토큰 확보하면 {@code true}, 이미 소진됐으면
     * 429 응답·메트릭({@code bucket=denied})·경고 로그를 기록하고 {@code false} 를 반환한다.
     * 입구 차단이 아닌 거부 확정 지점에서 차감하므로, 같은 NAT IP 의 정상 인가 요청은 막지 않는다.
     */
    public boolean tryAcquireDeniedAuditBudget(HttpServletRequest request, HttpServletResponse response) throws IOException {
        String clientIp = getClientIp(request);
        if (deniedBuckets.get(clientIp, k -> perMinuteBucket(deniedRequestsPerMinute)).tryConsume(1)) {
            return true;
        }
        recordRejection(request, clientIp, "denied");
        writeTooManyRequests(response);
        return false;
    }

    /**
     * 서비스가 던지는 요청 한도 초과({@code CommonErrorCode.TOO_MANY_REQUESTS})와 같은 코드·봉투를 쓴다. edge 의 로그인 한도
     * 기본 본문({@code config/edge/default.conf.template})이 이 문자열을 그대로 따르고 신뢰 경계 계약이 둘을 대조한다.
     */
    private static void writeTooManyRequests(HttpServletResponse httpResponse) throws IOException {
        httpResponse.setStatus(429); // Too Many Requests
        httpResponse.setHeader("Retry-After", "60");
        httpResponse.setHeader("X-Rate-Limit-Retry-After-Seconds", "60");
        httpResponse.setContentType("application/json;charset=UTF-8");
        httpResponse.getWriter().write("{\"success\":false,\"status\":429,\"code\":\"C015\",\"message\":\"요청 한도를 초과했습니다. 잠시 후 다시 시도해 주세요.\"}");
    }

    /**
     * 컨테이너가 디코딩·정규화한 경로. 원시 URI 로 비교하면 {@code /auth/logi%6e} 나 {@code /auth/login;a=b} 가 로그인 버킷을 비껴가
     * 공개된 백엔드 포트에서 일반 한도로 비밀번호를 대입할 수 있다. {@code servletPath} 가 비어 있을 때는 경계 일치로 {@code contextPath} 를 뗀다.
     */
    private static String requestPath(HttpServletRequest request) {
        String servletPath = request.getServletPath();
        String pathInfo = request.getPathInfo();
        String path = (servletPath == null ? "" : servletPath) + (pathInfo == null ? "" : pathInfo);
        if (!path.isEmpty()) {
            return path;
        }
        String uri = request.getRequestURI();
        if (uri == null || uri.isEmpty()) {
            return "";
        }
        String contextPath = request.getContextPath();
        if (contextPath != null && !contextPath.isEmpty() && !"/".equals(contextPath) && uri.startsWith(contextPath)) {
            String remainder = uri.substring(contextPath.length());
            if (remainder.isEmpty()) {
                return "/";
            }
            if (remainder.startsWith("/")) {
                return remainder;
            }
        }
        return uri;
    }

    /**
     * 429 거절을 관측 가능하게 남긴다 — 레이트리밋이 <b>실제로 발동하는지, 누가 얼마나 맞고 있는지</b>를 운영에서 볼 신호다.
     * 거절만 기록하므로 버킷 맵 축출로 한도가 리셋됐는지는 이 기록만으로 알 수 없다.
     *
     * <p>[왜 WARN 인가] 429 는 정상 동작이지만 <b>드물어야 정상</b>이다. 상시 발생하면 그 자체가
     * 설정 오류(용량 과소)이거나 공격 신호다. INFO 로 두면 운영 로그에서 묻힌다.
     * 반대로 ERROR 로 두면 정상 방어 동작이 알람을 무디게 만든다.
     *
     * <p>[메트릭은 선택 주입이다] {@code MeterRegistry} 를 생성자 주입하면 그 빈이 없는 컨텍스트(단위 테스트 슬라이스 등)에서
     * 필터 생성이 실패해 <b>레이트리밋이 통째로 빠진 채 테스트가 초록</b>이 될 수 있어,
     * {@link org.springframework.beans.factory.ObjectProvider} 로 받아 {@link #REJECTION_METRIC} 을 올린다. 노출면은 관리 포트의
     * {@code /actuator/prometheus} 다. 로그는 누가 맞고 있는지(IP·URI), 카운터는 얼마나 자주인지(경보)를 맡는다.
     */
    private void recordRejection(HttpServletRequest request, String clientIp, String deniedBy) {
        long total = rejectedCount.incrementAndGet();
        io.micrometer.core.instrument.MeterRegistry registry = meterRegistryProvider.getIfAvailable();
        if (registry != null) {
            registry.counter(REJECTION_METRIC, REJECTION_BUCKET_TAG, deniedBy).increment();
        }
        // bucket 은 한도 조정의 근거다 — 로그인 한도와 전체 한도 중 어느 쪽이 막았는지 로그만으로 구분돼야 한다.
        LOG.warn("[RATE-LIMIT] 429 거절 — ip={} method={} uri={} bucket={} 누적={}",
                nuri.foundation.security.util.SafeLog.text(clientIp), nuri.foundation.security.util.SafeLog.text(request.getMethod()),
                nuri.foundation.security.util.SafeLog.text(request.getRequestURI()), deniedBy, total);
    }

    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(RateLimitFilter.class);

    /** 프로세스 기동 이후 누적 429 거절 수. 재시작 시 0 으로 돌아간다(장기 추세는 로그 집계로 본다). */
    private final java.util.concurrent.atomic.AtomicLong rejectedCount =
            new java.util.concurrent.atomic.AtomicLong();

    /** 테스트 전용 — 429 카운터가 실제로 증가하는지 검증한다. */
    long rejectedCountForTest() {
        return rejectedCount.get();
    }

    /**
     * 테스트 전용 — 버킷 맵이 유한함을 검증하기 위한 크기 조회.
     * Caffeine 의 축출은 비동기이므로 cleanUp() 으로 수렴시킨 뒤 추정 크기를 반환한다.
     */
    long bucketCountForTest() {
        buckets.cleanUp();
        return buckets.estimatedSize();
    }

    /** 테스트 전용 — 401/403 거부 버킷 맵의 추정 크기를 반환한다. */
    long deniedBucketCountForTest() {
        deniedBuckets.cleanUp();
        return deniedBuckets.estimatedSize();
    }

    /**
     * 피어가 신뢰 프록시일 때만 {@code X-Forwarded-For} 를 읽는다. 그 값은 클라이언트가 임의로 넣을 수 있어, 그대로 믿으면
     * 헤더를 바꿔 가며 요청할 때마다 새 버킷이 생겨 <b>레이트리밋이 통째로 무력화</b>된다(버킷 맵 무한 증가의 입력이기도 하다).
     * 판정 로직은 감사 로그·로그인 IP 제한과 동일한 {@link ClientIpResolver} 를 공유한다.
     */
    private String getClientIp(HttpServletRequest request) {
        return clientIpResolver.resolve(request);
    }
}
