package nuri.foundation.core.ratelimit;

import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

class UserRateLimitPurgeSchedulerTest {

    @Test
    @DisplayName("정기 정리는 지금 시각 이전에 만료된 원장 행을 지운다")
    void purgesRowsExpiredBeforeNow() {
        JdbcUserRateLimitStore store = mock(JdbcUserRateLimitStore.class);
        Instant now = Instant.parse("2026-12-07T03:17:00Z");
        var scheduler = new UserRateLimitPurgeScheduler(store, DistributedSchedulerLock.inJvmOnly(),
                Clock.fixed(now, ZoneId.of("Asia/Seoul")));

        scheduler.purgeExpired();

        verify(store).purgeExpiredBefore(now);
    }

    @Test
    @DisplayName("정리는 예약 작업으로 등록된다 — 부르는 곳이 없던 정리 메서드로 되돌아가지 않게")
    void purgeIsRegisteredAsScheduledWork() throws NoSuchMethodException {
        Scheduled scheduled = UserRateLimitPurgeScheduler.class.getMethod("purgeExpired").getAnnotation(Scheduled.class);

        assertThat(scheduled).isNotNull();
        assertThat(scheduled.cron()).isEqualTo("${nuri.rate-limit.purge-cron:0 17 * * * *}");
        assertThat(scheduled.zone()).isEqualTo("Asia/Seoul");
        ConditionalOnProperty condition = UserRateLimitPurgeScheduler.class.getAnnotation(ConditionalOnProperty.class);
        assertThat(condition.name()).containsExactly("nuri.rate-limit.store");
        assertThat(condition.havingValue()).isEqualTo("database");
    }
}
