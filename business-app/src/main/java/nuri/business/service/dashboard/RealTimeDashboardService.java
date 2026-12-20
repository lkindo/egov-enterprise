package nuri.business.service.dashboard;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.MeterBinder;
import nuri.foundation.core.stats.PostStatisticsContributor;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 실시간 대시보드 통계 서비스 (비즈니스 수위트 레이어)
 * 백엔드 헌법 제1조 2항 및 제5조에 의거하여 외부 기술 사양(SimpMessageSendingOperations)과
 * 물리적 결합을 완벽하게 끊어내고, Spring ApplicationEventPublisher를 이용해 이벤트를 발행하도록 격리 설계됨.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class RealTimeDashboardService implements MeterBinder {

    /*
     * 전 사용자의 읽지 않은 알림 합계는 싣지 않는다 — 보는 사람이 처리할 수 있는 숫자가 아니고, 인스턴스마다 5초에 한 번 전수
     * COUNT 가 된다. 내 알림은 머리글 알림함이 개인 큐 구독 하나로 보인다.
     */
    private final ObjectProvider<PostStatisticsContributor> postStatistics;
    private final ApplicationEventPublisher eventPublisher;

    private static final DateTimeFormatter STATS_TIMESTAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    /**
     * 오늘 게시글 수를 다시 세기 전까지 재사용하는 시간. 방송은 5초마다 하지만 게시글 수는 그만큼 자주 바뀔
     * 필요가 없다 — 매 방송마다 세면 인스턴스마다 분당 12번 게시글 테이블을 훑는다.
     */
    static final Duration TODAY_POSTS_TTL = Duration.ofSeconds(30);
    private Clock clock = Clock.system(ZoneId.of("Asia/Seoul"));
    /** 마지막으로 성공한 오늘 게시글 수. 실패는 담지 않아 다음 방송이 곧바로 다시 센다. */
    private volatile CachedCount todayPosts;

    /*
     * 접속 수는 세션 id 집합의 크기다. Spring 은 같은 세션의 종료 이벤트를 두 번 이상 보낼 수 있어
     * (SessionDisconnectEvent 문서), 이벤트 수를 세면 남아 있는 다른 연결까지 빼게 된다.
     */
    private final Set<String> activeSessions = ConcurrentHashMap.newKeySet();
    private final AtomicInteger visitsPerMinute = new AtomicInteger(0);

    /** 날짜 경계 회귀 테스트에서 운영과 같은 시간대의 시계를 고정한다. */
    void useClock(Clock clock) {
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    /**
     * 실시간 데이터 발행 (5초 주기)
     * 직접 WebSocket으로 쏘는 대신 이벤트를 발행하여 api-server 측 리스너로 책임 격리
     */
    @Scheduled(fixedRate = 5000)
    public void broadcastRealTimeStats() {
        try {
            int currentActiveUsers = activeSessions.size();
            int currentVisits = visitsPerMinute.get();
            CountSnapshot currentPosts = getTodayPostsCount();

            DashboardStatsUpdatedEvent event = new DashboardStatsUpdatedEvent(
                currentActiveUsers,
                currentVisits,
                currentPosts.value(),
                currentPosts.available(),
                currentPosts.provided()
            );

            eventPublisher.publishEvent(event);
            log.debug("Published real-time stats event: {}", event);
        } catch (Exception e) {
            log.error("Error publishing real-time stats event", e);
        }
    }

    /** 노드마다 별도인 인증 연결만 센다. 세션 식별자는 지표에 싣지 않는다. */
    @Override
    public void bindTo(MeterRegistry registry) {
        Gauge.builder("nuri.dashboard.sessions", activeSessions, Set::size)
                .description("Active authenticated socket sessions on this API instance")
                .register(registry);
    }

    /** 인증 소켓이 연결됐다. 같은 세션 id 가 다시 와도 한 번만 센다. */
    public void sessionConnected(String sessionId) {
        if (sessionId != null && activeSessions.add(sessionId)) {
            visitsPerMinute.incrementAndGet();
        }
    }

    /** 인증 소켓이 끊겼다. 모르는 세션(재기동 전 연결)이나 이미 뺀 세션의 종료는 무시한다. */
    public void sessionDisconnected(String sessionId) {
        if (sessionId != null) {
            activeSessions.remove(sessionId);
        }
    }

    /**
     * 한국 시간 오늘 생성된 활성 게시글을 DB에서 읽는다. 재시작·다중 인스턴스·자정에도
     * 프로세스가 받은 이벤트 수에 의존하지 않으며, 기존 게시판 통계의 use_yn='Y' 의미를 따른다.
     *
     * <p>같은 한국 날짜 안에서는 {@link #TODAY_POSTS_TTL} 동안 재사용한다. 캐시 키에 날짜를 넣어 자정이 지나면 TTL 과
     * 무관하게 새로 센다.
     */
    private CountSnapshot getTodayPostsCount() {
        try {
            PostStatisticsContributor contributor = postStatistics.getIfAvailable();
            if (contributor == null) {
                // 게시판이 빠진 구성이다 — 셀 게시글이 없다. 화면은 provided=false 로 '신규 게시글' 카드를 그리지 않는다.
                return CountSnapshot.notProvided();
            }
            Instant now = clock.instant();
            LocalDate today = LocalDate.ofInstant(now, clock.getZone());
            CachedCount cached = todayPosts;
            if (cached != null && cached.isFreshFor(today, now)) {
                return CountSnapshot.known(cached.value());
            }
            String from = today.atStartOfDay().format(STATS_TIMESTAMP);
            String to = today.plusDays(1).atStartOfDay().format(STATS_TIMESTAMP);
            long total = contributor.countPostsBetween(from, to);
            CountSnapshot snapshot = CountSnapshot.known(total);
            todayPosts = new CachedCount(today, now, total);
            return snapshot;
        } catch (Exception e) {
            log.error("Failed to count today's posts", e);
            return CountSnapshot.unavailable();
        }
    }

    private record CachedCount(LocalDate day, Instant countedAt, long value) {
        boolean isFreshFor(LocalDate today, Instant now) {
            // 시계가 뒤로 가면(NTP 보정) 신선하다고 보지 않는다 — 다시 세는 쪽이 안전하다.
            return day.equals(today) && !now.isBefore(countedAt)
                    && now.isBefore(countedAt.plus(TODAY_POSTS_TTL));
        }
    }

    private record CountSnapshot(int value, boolean available, boolean provided) {
        static CountSnapshot known(long value) {
            if (value < 0) {
                throw new IllegalArgumentException("dashboard count must be nonnegative");
            }
            return new CountSnapshot(Math.toIntExact(value), true, true);
        }

        static CountSnapshot unavailable() {
            // 숫자 필드는 기존 wire 형태를 유지한다. 소비자는 available=false일 때 숫자를 표시하지 않는다.
            // 포트 구현은 있었으므로(조회가 실패했을 뿐) provided 다 — 화면은 카드를 두고 '확인 불가' 를 말한다.
            return new CountSnapshot(0, false, true);
        }

        /** 이 구성에 집계 포트 구현이 없다(그 기능이 빠졌다). 0 은 사실이고 화면은 카드를 그리지 않는다. */
        static CountSnapshot notProvided() {
            return new CountSnapshot(0, true, false);
        }
    }

    @Scheduled(fixedRate = 60000)
    public void resetVisitsCounter() {
        visitsPerMinute.set(0);
    }
}
