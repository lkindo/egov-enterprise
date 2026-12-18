package nuri.business.service.mail;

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
import nuri.business.domain.mail.SentMailRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;

/**
 * 메일 발송 이력({@code tb_email_dsptch_manage}) 보존·파기 스케줄러.
 *
 * <p>발송 이력에는 수신자 이름·사용자 키와 본문(최대 4000자)이 남는다. SMS 발송 이력 정리({@code SmsRetentionScheduler})와
 * 같은 모양이며 <b>기본 비활성</b>({@code nuri.mail.retention.enabled=false})이다 — 보존 기간은 도입 기관이 개인정보
 * 처리방침으로 정할 값이다.
 *
 * <p>결과가 확정된(S·F) 발송만 지운다. 대기(Q)·결과 미확정(P·U)은 내구 작업이나 재발송이 아직 그 행을 쓸 수 있어 남기며,
 * 재발송으로 결과가 확정되면 그 마지막 시도로부터 보존 기간이 지난 뒤 지운다. 첨부가 있는 발송은 지우지 않는다 — 그 행이 첨부를 보낸 사람만 열게 하는
 * 개인 참조라, 지우면 전체 파일 열람 관리자가 첨부를 열 수 있게 된다. 첨부와 그 발송 이력은 기관
 * {@code attachment-operations} 통제에서 함께 처분한다(GAP-FILE-001).
 *
 * <p>안전 가드: {@code months} 가 {@value #MIN_MONTHS} 미만(미설정 0·음수)이면 켜져 있어도 지우지 않고 WARN 만 남긴다.
 * 한 묶음({@value #BATCH_SIZE}건)마다 따로 커밋하고 한 번에 {@value #MAX_BATCHES_PER_RUN}묶음까지만 지워 긴 트랜잭션·잠금을
 * 만들지 않는다(남은 것은 다음 실행이 이어 지운다).
 *
 * <p>정책 문서: {@code docs/04-operations/log-retention-policy.md} 의 '메일 발송 이력 보존' 절.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.mail.retention.enabled", havingValue = "true")
public class MailRetentionScheduler {
    static final String LOCK_NAME = "mail-retention";
    /** 이 미만의 보존월은 미설정으로 본다 — 지우지 않는다. */
    static final int MIN_MONTHS = 1;
    static final int BATCH_SIZE = 500;
    static final int MAX_BATCHES_PER_RUN = 20;

    private final SentMailRepository mailRepository;
    private final TransactionTemplate transaction;
    private final DistributedSchedulerLock schedulerLock;

    @Value("${nuri.mail.retention.months:0}")
    private int months;

    /**
     * 한 회차의 묶음 상한. 하루 유입이 상한(묶음 × 크기)을 넘으면 밀린 양이 늘어 보존기간이 지난 행을 제때 지우지 못하므로
     * {@code nuri.mail.retention.max-batches-per-run} 으로 올릴 수 있게 하고, 상한에 닿으면 WARN 으로 알린다.
     */
    @Value("${nuri.mail.retention.max-batches-per-run:" + MAX_BATCHES_PER_RUN + "}")
    private int maxBatchesPerRun = MAX_BATCHES_PER_RUN;

    @Autowired
    public MailRetentionScheduler(SentMailRepository mailRepository, PlatformTransactionManager transactionManager,
                                  DistributedSchedulerLock schedulerLock) {
        this.mailRepository = mailRepository;
        this.transaction = new TransactionTemplate(transactionManager);
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
    }

    public MailRetentionScheduler(SentMailRepository mailRepository, PlatformTransactionManager transactionManager) {
        this(mailRepository, transactionManager, DistributedSchedulerLock.inJvmOnly());
    }

    /** 매일 05:15(Asia/Seoul) — 내구 작업 정리(05:00) 뒤에 돈다. */
    @Scheduled(cron = "${nuri.mail.retention.cron:0 15 5 * * *}", zone = "Asia/Seoul")
    public void purgeExpiredHistory() {
        if (months < MIN_MONTHS) {
            log.warn("[mail-retention] months={} 가 {} 미만 → 메일 발송 이력 정리를 건너뜀(전량파기 방지)", months, MIN_MONTHS);
            return;
        }
        schedulerLock.runExclusive(LOCK_NAME, this::doPurgeExpiredHistory);
    }

    private void doPurgeExpiredHistory(DistributedSchedulerLock.LockLease lease) {
        LocalDateTime cutoff = ServiceTime.now().minusMonths(months);
        long deletedTotal = 0;
        int limit = Math.max(1, maxBatchesPerRun);
        boolean capped = true;
        for (int batch = 0; batch < limit; batch++) {
            Batch result = transaction.execute(status -> {
                if (!lease.acquireTransactionBarrier(status)) {
                    return null;
                }
                return purgeBatch(cutoff);
            });
            if (result == null) {
                log.warn("[mail-retention] 분산 잠금 세션 상실 또는 배리어 확보 실패 — 남은 메일 이력 정리를 중단");
                capped = false;
                break;
            }
            deletedTotal += result.deleted();
            // 끝은 읽은 건수로 판정한다 — 읽은 뒤 재발송으로 빠진 행 때문에 지운 건수가 적어도 다음 묶음이 남았을 수 있다.
            if (result.read() < BATCH_SIZE) {
                capped = false;
                break;
            }
        }
        log.info("[mail-retention] {} 이전 메일 발송 {}건 정리 (months={})", cutoff, deletedTotal, months);
        if (capped) {
            log.warn("[mail-retention] 한 회차 상한({}묶음 × {}건)에 닿았다 — 남은 메일 이력이 있으면 다음 실행에서 지운다 — 매일 닿으면 nuri.mail.retention.max-batches-per-run 을 올린다",
                    limit, BATCH_SIZE);
        }
    }

    private Batch purgeBatch(LocalDateTime cutoff) {
        List<Long> ids = mailRepository.findFinishedIdsBefore(cutoff, PageRequest.of(0, BATCH_SIZE));
        if (ids.isEmpty()) {
            return new Batch(0, 0);
        }
        return new Batch(ids.size(), mailRepository.deleteFinishedByIdIn(ids, cutoff));
    }

    private record Batch(int read, int deleted) {
    }
}
