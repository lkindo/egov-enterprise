package nuri.business.service.auth;

import java.time.LocalDateTime;
import java.util.List;
import java.util.function.Function;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.auth.AccessReview;
import nuri.business.domain.auth.AccessReviewRepository;
import nuri.business.domain.auth.AccessReviewTargetRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.persistence.DistributedSchedulerLock.LockLease;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 끝난 지 오래된 정기 점검을 지우고, 시작만 하고 버려진 점검을 취소한다(ADR-0084). 점검에는 사람의 이름과 로그인 ID 가 들어 있어 기한 없이 두지
 * 않는다. 버려진 점검은 끝난 때가 없어 그대로 두면 지울 날이 오지 않는다.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.log.retention.enabled", havingValue = "true")
public class AccessReviewRetentionScheduler {

    static final String LOCK_NAME = "access-review-retention";
    /** 이보다 짧은 설정은 실수로 보고 지우지 않는다. */
    static final int MIN_MONTHS = 36;
    static final int ABANDONED_DAYS = 180;
    static final int BATCH_SIZE = 20;

    private final AccessReviewRepository reviews;
    private final AccessReviewTargetRepository targets;
    private final TransactionTemplate transaction;
    private final DistributedSchedulerLock schedulerLock;
    private final int months;

    public AccessReviewRetentionScheduler(AccessReviewRepository reviews, AccessReviewTargetRepository targets,
                                          PlatformTransactionManager transactionManager, DistributedSchedulerLock schedulerLock,
                                          @Value("${nuri.log.retention.review-months:36}") int months) {
        this.reviews = reviews;
        this.targets = targets;
        this.transaction = new TransactionTemplate(transactionManager);
        this.schedulerLock = schedulerLock;
        this.months = months;
    }

    /** 로그 정리(04:00) 뒤에 돈다. */
    @Scheduled(cron = "${nuri.log.retention.review-cron:0 20 4 * * *}", zone = "Asia/Seoul")
    public void clean() {
        schedulerLock.runExclusive(LOCK_NAME, lease -> {
            LocalDateTime now = ServiceTime.now();
            repeat(lease, "시작만 한 점검 취소", ignored -> cancelAbandoned(now));
            if (months < MIN_MONTHS) {
                log.warn("[access-review] 보존 개월 {} 이 최저 {} 보다 짧아 지우지 않음", months, MIN_MONTHS);
                return;
            }
            repeat(lease, "보존기간이 지난 점검 삭제", ignored -> deleteFinished(now.minusMonths(months)));
        });
    }

    private void repeat(LockLease lease, String work, Function<Object, Integer> batch) {
        int total = 0;
        Integer done;
        do {
            done = transaction.execute(status -> lease.acquireTransactionBarrier(status) ? batch.apply(status) : null);
            total += done == null ? 0 : done;
        } while (done != null && done == BATCH_SIZE);
        if (total > 0) log.info("[access-review] {} {}건", work, total);
    }

    private int cancelAbandoned(LocalDateTime now) {
        List<Long> ids = reviews.findOpenStartedBefore(now.minusDays(ABANDONED_DAYS), Limit.of(BATCH_SIZE));
        for (Long id : ids) {
            reviews.findByIdForUpdate(id).filter(AccessReview::open)
                    .ifPresent(review -> review.cancel("시작한 뒤 " + ABANDONED_DAYS + "일 동안 끝내지 않아 자동으로 취소했습니다.", now));
        }
        return ids.size();
    }

    private int deleteFinished(LocalDateTime cutoff) {
        List<Long> ids = reviews.findFinishedBefore(cutoff, Limit.of(BATCH_SIZE));
        if (ids.isEmpty()) return 0;
        targets.deleteByReviews(ids);
        reviews.deleteAllByIdInBatch(ids);
        return ids.size();
    }
}
