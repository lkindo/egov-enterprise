package nuri.business.service.help.chat;

import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicLong;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.ratelimit.InMemoryUserRateLimitStore;
import nuri.foundation.core.ratelimit.UserRateLimitStore;
import nuri.foundation.security.util.SafeLog;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 사용자당 매뉴얼 AI 채팅 질문 한도를 제한한다.
 *
 * <p>메일·문자 제한기와 같은 {@link UserRateLimitStore} SPI를 재사용해
 * 다중 API 노드 환경에서 DB 기반 공유 저장소로 전환할 수 있게 한다.
 */
@Slf4j
@Component
public class HelpChatRateLimiter {

    public static final int DEFAULT_REQUESTS_PER_HOUR = 60;
    public static final String REJECTION_METRIC = "nuri.help.chat.rate_limit.rejected";
    static final String STORE_NAMESPACE = "help_chat";

    private static final long WINDOW_NANOS = Duration.ofHours(1).toNanos();

    private final int requestsPerHour;
    private final UserRateLimitStore store;
    private final ObjectProvider<MeterRegistry> meterRegistryProvider;
    private final AtomicLong rejectedCount = new AtomicLong();

    @Autowired
    public HelpChatRateLimiter(
            @Value("${nuri.help.chat.rate-limit.requests-per-hour:" + DEFAULT_REQUESTS_PER_HOUR + "}") int requestsPerHour,
            ObjectProvider<MeterRegistry> meterRegistryProvider,
            ObjectProvider<UserRateLimitStore> storeProvider) {
        this(requestsPerHour, meterRegistryProvider, resolveStore(storeProvider));
    }

    HelpChatRateLimiter(int requestsPerHour, UserRateLimitStore store) {
        this(requestsPerHour, null, store);
    }

    HelpChatRateLimiter(int requestsPerHour, ObjectProvider<MeterRegistry> meterRegistryProvider,
            UserRateLimitStore store) {
        if (requestsPerHour < 1) {
            throw new IllegalStateException(
                    "매뉴얼 AI 채팅 한도는 1 이상이어야 합니다: nuri.help.chat.rate-limit.requests-per-hour=" + requestsPerHour);
        }
        this.requestsPerHour = requestsPerHour;
        this.meterRegistryProvider = meterRegistryProvider;
        this.store = Objects.requireNonNull(store, "store");
    }

    private static UserRateLimitStore resolveStore(ObjectProvider<UserRateLimitStore> provider) {
        UserRateLimitStore supplied = provider == null ? null : provider.getIfAvailable();
        return supplied != null ? supplied : new InMemoryUserRateLimitStore();
    }

    public int requestsPerHour() {
        return requestsPerHour;
    }

    public void consumeOrThrow(String actorKey) {
        if (actorKey == null || actorKey.isBlank()) {
            throw new BusinessException(CommonErrorCode.UNAUTHORIZED);
        }
        String normalizedActor = actorKey.trim();
        UserRateLimitStore.ReserveResult outcome = store.tryReserve(
                STORE_NAMESPACE, normalizedActor, 1, requestsPerHour, WINDOW_NANOS);
        if (!outcome.isReserved()) {
            recordRejection(normalizedActor, outcome.rejectReason());
            String message = outcome.rejectReason() == UserRateLimitStore.RejectReason.CAPACITY_EXHAUSTED
                    ? "질문 한도 관리 용량이 포화되었습니다. 잠시 후 다시 시도해 주세요."
                    : "시간당 AI 채팅 질문 한도(" + requestsPerHour + "회)를 초과했습니다. 잠시 후 다시 시도해 주세요.";
            throw new BusinessException(CommonErrorCode.TOO_MANY_REQUESTS, message);
        }
    }

    private void recordRejection(String actorKey, UserRateLimitStore.RejectReason reason) {
        long total = rejectedCount.incrementAndGet();
        MeterRegistry registry = meterRegistryProvider == null ? null : meterRegistryProvider.getIfAvailable();
        if (registry != null) {
            registry.counter(REJECTION_METRIC).increment();
        }
        log.warn("[HELP-CHAT-RATE-LIMIT] 429 거절({}) — actor={} limitPerHour={} 누적={}",
                reason, SafeLog.text(actorKey), requestsPerHour, total);
    }
}
