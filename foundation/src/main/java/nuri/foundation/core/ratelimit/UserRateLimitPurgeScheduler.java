package nuri.foundation.core.ratelimit;

import java.time.Clock;
import java.util.Objects;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 공유 발송 한도 원장({@code tb_sys_rate_lmt})의 만료 행을 정리한다.
 *
 * <p>예약 경로는 같은 사용자 키의 만료 행만 지운다. 다시 발송하지 않는 사용자의 행은 그대로 남아 원장이 계속 자라므로
 * 한 시간마다 만료 시각이 지난 행을 지운다. 집계는 만료되지 않은 행만 세므로 지워도 한도 판정은 바뀌지 않는다.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.rate-limit.store", havingValue = "database")
public class UserRateLimitPurgeScheduler {

    static final String LOCK_NAME = "user-rate-limit-purge";

    private final JdbcUserRateLimitStore store;
    private final DistributedSchedulerLock schedulerLock;
    private final Clock clock;

    @Autowired
    public UserRateLimitPurgeScheduler(JdbcUserRateLimitStore store, DistributedSchedulerLock schedulerLock) {
        this(store, schedulerLock, ServiceTime.clock());
    }

    UserRateLimitPurgeScheduler(JdbcUserRateLimitStore store, DistributedSchedulerLock schedulerLock, Clock clock) {
        this.store = Objects.requireNonNull(store, "store");
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    @Scheduled(cron = "${nuri.rate-limit.purge-cron:0 17 * * * *}", zone = "Asia/Seoul")
    public void purgeExpired() {
        schedulerLock.runExclusive(LOCK_NAME, () -> {
            int deleted = store.purgeExpiredBefore(clock.instant());
            if (deleted > 0) {
                log.info("[user-rate-limit] 만료된 한도 원장 행 {}건을 정리했다", deleted);
            }
        });
    }
}
