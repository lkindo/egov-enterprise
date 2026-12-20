package nuri.foundation.core.ratelimit;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.MeterBinder;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/** 발송 한도에 실제로 주입된 저장소를 알린다. 사용자별 키와 잔여량은 수집하지 않는다. */
@Component
@RequiredArgsConstructor
class DispatchQuotaMetrics implements MeterBinder {
    private final UserRateLimitStore store;

    @Override
    public void bindTo(MeterRegistry registry) {
        Gauge.builder("nuri.dispatch.quota.jdbc", store, selected -> selected instanceof JdbcUserRateLimitStore ? 1 : 0)
                .description("Whether this API instance uses the built-in JDBC dispatch quota store")
                .register(registry);
    }
}
