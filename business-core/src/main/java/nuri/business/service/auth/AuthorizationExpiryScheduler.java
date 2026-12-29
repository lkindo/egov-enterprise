package nuri.business.service.auth;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 종료일이 지난 권한 배정을 지운다(ADR-0083). 끝난 권한은 조회할 때 이미 빠지므로 이 일은 권한을 막는 일이 아니라, 받아 둔 세션을 끊고
 * 변경 이력을 남기고 표를 비우는 일이다. 서버가 멈춰 있었으면 다음 정각 5분에 이어서 한다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AuthorizationExpiryScheduler {

    static final String LOCK_NAME = "authorization-expiry";
    /** 권한 관리와 사용자 관리가 함께 기다리는 잠금을 쥐고 지우므로 조금씩 나눠 확정한다. */
    static final int BATCH_SIZE = 100;

    private final AuthorizationAdministrationService administration;
    private final DistributedSchedulerLock schedulerLock;

    @Scheduled(cron = "${nuri.authorization.expiry-cron:0 5 * * * *}", zone = "Asia/Seoul")
    public void removeExpired() {
        schedulerLock.runExclusive(LOCK_NAME, lease -> {
            int total = 0;
            int removed;
            do {
                removed = administration.removeExpiredMemberships(BATCH_SIZE);
                total += removed;
            } while (removed == BATCH_SIZE && lease.isHeld());
            if (total > 0) log.info("[authorization-expiry] 종료일이 지난 권한 배정 {}건 정리", total);
        });
    }
}
