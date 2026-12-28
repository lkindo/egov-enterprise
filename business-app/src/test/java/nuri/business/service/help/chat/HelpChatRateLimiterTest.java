package nuri.business.service.help.chat;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.ratelimit.InMemoryUserRateLimitStore;
import nuri.foundation.core.ratelimit.UserRateLimitStore;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@DisplayName("HelpChatRateLimiter 테스트")
class HelpChatRateLimiterTest {

    @Test
    @DisplayName("한도는 1 이상이어야 하며 요청한 한도 값을 그대로 반환한다")
    void validatesPositiveLimitAndReturnsIt() {
        assertThatThrownBy(() -> new HelpChatRateLimiter(0, new InMemoryUserRateLimitStore()))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new HelpChatRateLimiter(-5, new InMemoryUserRateLimitStore()))
                .isInstanceOf(IllegalStateException.class);

        HelpChatRateLimiter limiter = new HelpChatRateLimiter(1, new InMemoryUserRateLimitStore());
        assertThat(limiter.requestsPerHour()).isEqualTo(1);
    }

    @Test
    @DisplayName("ObjectProvider에 저장소가 없으면 인메모리로 폴백하고 있으면 주입된 저장소를 사용한다")
    @SuppressWarnings("unchecked")
    void resolvesStoreFromProviderOrFallsBack() {
        ObjectProvider<MeterRegistry> emptyMeter = mock(ObjectProvider.class);
        ObjectProvider<UserRateLimitStore> emptyStore = mock(ObjectProvider.class);
        HelpChatRateLimiter fallback = new HelpChatRateLimiter(2, emptyMeter, emptyStore);
        fallback.consumeOrThrow("USR_1");
        fallback.consumeOrThrow("USR_1");
        assertThatThrownBy(() -> fallback.consumeOrThrow("USR_1"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.TOO_MANY_REQUESTS);

        UserRateLimitStore custom = mock(UserRateLimitStore.class);
        ObjectProvider<UserRateLimitStore> supplied = mock(ObjectProvider.class);
        when(supplied.getIfAvailable()).thenReturn(custom);
        when(custom.tryReserve(anyString(), anyString(), anyInt(), anyInt(), anyLong()))
                .thenReturn(UserRateLimitStore.ReserveResult.rejected(UserRateLimitStore.RejectReason.CAPACITY_EXHAUSTED));

        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        ObjectProvider<MeterRegistry> meterProvider = mock(ObjectProvider.class);
        when(meterProvider.getIfAvailable()).thenReturn(registry);

        HelpChatRateLimiter withCustom = new HelpChatRateLimiter(5, meterProvider, supplied);
        assertThatThrownBy(() -> withCustom.consumeOrThrow("USR_2"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.TOO_MANY_REQUESTS)
                .hasMessageContaining("포화");
        assertThat(registry.counter(HelpChatRateLimiter.REJECTION_METRIC).count()).isEqualTo(1.0);
    }

    @Test
    @DisplayName("빈 식별자는 UNAUTHORIZED를 던지고 한도 초과 시 메트릭 카운터를 증가시킨다")
    @SuppressWarnings("unchecked")
    void rejectsBlankActorAndRecordsRateLimitMetric() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        ObjectProvider<MeterRegistry> meterProvider = mock(ObjectProvider.class);
        when(meterProvider.getIfAvailable()).thenReturn(registry);

        HelpChatRateLimiter limiter = new HelpChatRateLimiter(1, meterProvider, new InMemoryUserRateLimitStore());
        assertThatThrownBy(() -> limiter.consumeOrThrow(null))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.UNAUTHORIZED);
        assertThatThrownBy(() -> limiter.consumeOrThrow("   "))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.UNAUTHORIZED);

        limiter.consumeOrThrow(" USR_M ");
        assertThatThrownBy(() -> limiter.consumeOrThrow("USR_M"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.TOO_MANY_REQUESTS)
                .hasMessageContaining("1회");
        assertThat(registry.counter(HelpChatRateLimiter.REJECTION_METRIC).count()).isEqualTo(1.0);
    }
}
