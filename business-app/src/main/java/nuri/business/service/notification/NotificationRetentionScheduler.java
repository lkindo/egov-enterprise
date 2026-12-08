package nuri.business.service.notification;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.notification.NotificationRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;

/**
 * 읽은 알림({@code tb_user_noti}, {@code read_yn='Y'}) 보존·정리 스케줄러.
 *
 * <p>알림은 사용자 탈퇴 때만 일괄 정리되고({@code NotificationUserDeletionCleanupListener})
 * 읽은 알림도 영구 누적됐다(감사 D09-06). 로그 5종의 {@code LogRetentionScheduler} 와 같은 모양으로 파기 경로를
 * 두되, <b>기본 비활성</b>({@code nuri.notification.retention.enabled=false})이다 — 보존 개월 수치는 인수처가
 * 정하는 결정(PD-NOTE-003)이지 코드가 지어낼 값이 아니다.
 *
 * <p>안전 가드: {@code read-months} 가 {@value #MIN_MONTHS} 미만(미설정 0·음수)이면 켜져 있어도 삭제하지 않고
 * WARN 만 남긴다. 미설정 상태에서 cutoff 가 '지금' 이 되어 읽은 알림이 전량 파기되는 사고를 코드 레벨에서 막는다.
 * 읽지 않은 알림은 대상이 아니다 — 사용자가 아직 보지 못한 통지를 시간만으로 지우지 않는다.
 *
 * <p>정책 문서: {@code docs/04-operations/log-retention-policy.md} 의 '알림 보존' 절.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.notification.retention.enabled", havingValue = "true")
public class NotificationRetentionScheduler {
    static final String LOCK_NAME = "notification-retention";
    /** 이 미만의 보존월은 미설정으로 본다 — 삭제하지 않는다. */
    static final int MIN_MONTHS = 1;
    static final int BATCH_SIZE = 500;
    static final int MAX_BATCHES_PER_RUN = 20;

    private final NotificationRepository notificationRepository;
    private final TransactionTemplate transactionTemplate;
    private final DistributedSchedulerLock schedulerLock;

    @Value("${nuri.notification.retention.read-months:0}")
    private int readMonths;

    /**
     * 한 회차의 묶음 상한. 하루 유입이 상한(묶음 × 크기)을 넘으면 밀린 양이 늘어 보존기간이 지난 행을 제때 지우지 못하므로
     * {@code nuri.notification.retention.max-batches-per-run} 으로 올릴 수 있게 하고, 상한에 닿으면 WARN 으로 알린다.
     */
    @Value("${nuri.notification.retention.max-batches-per-run:" + MAX_BATCHES_PER_RUN + "}")
    private int maxBatchesPerRun = MAX_BATCHES_PER_RUN;

    @Autowired
    public NotificationRetentionScheduler(NotificationRepository notificationRepository,
            PlatformTransactionManager transactionManager,
            DistributedSchedulerLock schedulerLock) {
        this.notificationRepository = Objects.requireNonNull(notificationRepository, "notificationRepository");
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
    }

    public NotificationRetentionScheduler(NotificationRepository notificationRepository,
            PlatformTransactionManager transactionManager) {
        this(notificationRepository, transactionManager, DistributedSchedulerLock.inJvmOnly());
    }

    /**
     * 매일 04:30(Asia/Seoul) — 로그 파기(04:00) 뒤에 돈다. cron 은 {@code nuri.notification.retention.cron} 으로 재정의 가능.
     */
    @Scheduled(cron = "${nuri.notification.retention.cron:0 30 4 * * *}", zone = "Asia/Seoul")
    public void purgeReadNotifications() {
        if (readMonths < MIN_MONTHS) {
            log.warn("[notification-retention] read-months={} 가 {} 미만 → 읽은 알림 정리를 건너뜀(전량파기 방지)",
                    readMonths, MIN_MONTHS);
            return;
        }
        schedulerLock.runExclusive(LOCK_NAME, this::doPurgeReadNotifications);
    }

    private void doPurgeReadNotifications(DistributedSchedulerLock.LockLease lease) {
        LocalDateTime cutoff = ServiceTime.now().minusMonths(readMonths);
        Long afterId = null;
        int totalDeleted = 0;
        int limit = Math.max(1, maxBatchesPerRun);
        boolean capped = true;
        for (int batch = 0; batch < limit; batch++) {
            Long batchAfterId = afterId;
            BatchResult result = transactionTemplate.execute(status -> {
                if (!lease.acquireTransactionBarrier(status)) {
                    return null;
                }
                return deleteNextBatch(cutoff, batchAfterId);
            });
            if (result == null) {
                log.warn("[notification-retention] 분산 잠금 세션 상실 또는 배리어 확보 실패 — 읽은 알림 정리를 중단 (커밋 {}건)",
                        totalDeleted);
                return;
            }
            totalDeleted += result.deleted();
            if (result.selected() < BATCH_SIZE) {
                capped = false;
                break;
            }
            // 다른 경로에서 먼저 삭제된 행이 있어도 조회한 마지막 ID부터 계속한다.
            afterId = result.lastId();
        }
        log.info("[notification-retention] {} 이전에 생성된 읽은 알림 {}건 정리 (read-months={})",
                cutoff, totalDeleted, readMonths);
        if (capped) {
            log.warn("[notification-retention] 한 회차 상한({}묶음 × {}건)에 닿았다 — 남은 읽은 알림이 있으면 다음 실행에서 지운다 — 매일 닿으면 nuri.notification.retention.max-batches-per-run 을 올린다",
                    limit, BATCH_SIZE);
        }
    }

    private BatchResult deleteNextBatch(LocalDateTime cutoff, Long afterId) {
        List<Long> ids = notificationRepository.findExpiredReadIds(cutoff, afterId, PageRequest.of(0, BATCH_SIZE));
        if (ids.isEmpty()) {
            return new BatchResult(0, 0, null);
        }
        return new BatchResult(ids.size(), notificationRepository.deleteExpiredReadByIds(ids, cutoff), ids.getLast());
    }

    private record BatchResult(int selected, int deleted, Long lastId) {}
}
