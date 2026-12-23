package nuri.business.service.deptjob;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.deptjob.DeptJob;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.deptjob.DeptJobRepository.ReminderCandidate;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 마감이 오늘이나 내일인 미완료 업무를 담당자(공석이면 등록자)에게 업무마다 하루 한 번 알린다.
 *
 * <p>업무 하나를 트랜잭션 하나로 처리한다 — 받는 사람을 잠그고, 업무를 조건부로 표시하고, 표시한 업무의 지금 내용으로 알림을
 * 저장한다. 표시와 알림이 함께 저장되므로 중간에 멈추면 둘 다 남지 않고 다음 실행이 다시 시도한다. 표시 조건이 상태·마감일·
 * 담당자를 다시 보므로 고른 뒤에 완료하거나 담당자를 바꾼 업무는 보내지 않는다.</p>
 *
 * <p>여러 시각에 도는 이유: 첫 실행 때 서버가 멈춰 있던 날을 뒤의 실행이 채운다. 이미 보낸 업무는 표시가 막는다.
 * 알림 기능이 없는 구성에서는 발행한 알림을 받는 곳이 없어 아무에게도 가지 않는다.</p>
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.dept-job.deadline-reminder.enabled", havingValue = "true")
public class DeptJobDeadlineReminderScheduler {

    static final String LOCK_NAME = "dept-job-deadline-reminder";
    static final int BATCH_SIZE = 200;

    private final DeptJobRepository deptJobRepository;
    private final DeptJobPeople people;
    private final TransactionTemplate transactionTemplate;
    private final DistributedSchedulerLock schedulerLock;

    public DeptJobDeadlineReminderScheduler(DeptJobRepository deptJobRepository, UserRepository userRepository,
            ApplicationEventPublisher eventPublisher, PlatformTransactionManager transactionManager,
            DistributedSchedulerLock schedulerLock) {
        this.deptJobRepository = Objects.requireNonNull(deptJobRepository, "deptJobRepository");
        this.people = new DeptJobPeople(userRepository, eventPublisher);
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
    }

    /** 매일 09~12시 정각(한국 시각). */
    @Scheduled(cron = "${nuri.dept-job.deadline-reminder.cron:0 0 9-12 * * *}", zone = "Asia/Seoul")
    public void remindDeadlines() {
        schedulerLock.runExclusive(LOCK_NAME, lease -> remind(lease, ServiceTime.now()));
    }

    void remind(DistributedSchedulerLock.LockLease lease, LocalDateTime now) {
        LocalDate today = now.toLocalDate();
        Window window = new Window(today.format(DateTimeFormatter.BASIC_ISO_DATE),
                today.plusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE), today.atStartOfDay(), now);
        int sent = 0;
        int failed = 0;
        long afterSn = 0;
        List<ReminderCandidate> candidates;
        do {
            candidates = deptJobRepository.findReminderCandidates(window.today(), window.tomorrow(),
                    window.startOfToday(), afterSn, Limit.of(BATCH_SIZE));
            for (ReminderCandidate candidate : candidates) {
                afterSn = candidate.deptTaskSn();
                Outcome outcome = remindOne(lease, candidate, window);
                if (outcome == Outcome.LOCK_LOST) {
                    log.warn("[dept-job-reminder] 분산 잠금 세션 상실 또는 배리어 확보 실패 — 마감 알림을 중단 (보냄 {}건)", sent);
                    return;
                }
                sent += outcome == Outcome.SENT ? 1 : 0;
                failed += outcome == Outcome.FAILED ? 1 : 0;
            }
        } while (candidates.size() == BATCH_SIZE);
        log.info("[dept-job-reminder] 마감 알림 {}건 저장, 실패 {}건", sent, failed);
    }

    private Outcome remindOne(DistributedSchedulerLock.LockLease lease, ReminderCandidate candidate, Window window) {
        try {
            return transactionTemplate.execute(status -> {
                if (!lease.acquireTransactionBarrier(status)) {
                    return Outcome.LOCK_LOST;
                }
                return lockMarkAndNotify(candidate, window) ? Outcome.SENT : Outcome.SKIPPED;
            });
        } catch (RuntimeException failure) {
            // 한 업무의 실패가 뒤의 업무를 막지 않게 한다. 표시도 함께 취소돼 다음 실행이 다시 시도한다.
            log.warn("[dept-job-reminder] 업무 {} 의 마감 알림 저장 실패 (errorType={})",
                    candidate.deptTaskSn(), failure.getClass().getSimpleName());
            return Outcome.FAILED;
        }
    }

    private boolean lockMarkAndNotify(ReminderCandidate candidate, Window window) {
        String receiver = candidate.picId() != null ? candidate.picId()
                : people.registrarEsntlId(candidate.frstRgtrId()).orElse(null);
        if (receiver == null || !people.lockInOrder(Set.of(receiver)).isActive(receiver)) {
            return false;
        }
        if (deptJobRepository.markReminded(candidate.deptTaskSn(), candidate.picId(), window.today(), window.tomorrow(),
                window.startOfToday(), window.now()) == 0) {
            return false;
        }
        DeptJob deptJob = deptJobRepository.findById(candidate.deptTaskSn()).orElseThrow();
        people.notify(receiver, deptJob,
                window.today().equals(deptJob.getDdlnYmd()) ? "업무 마감일이 오늘입니다" : "업무 마감일이 내일입니다",
                DeptJobPeople.deadlineText(deptJob.getDdlnYmd()));
        return true;
    }

    private record Window(String today, String tomorrow, LocalDateTime startOfToday, LocalDateTime now) {
    }

    private enum Outcome { SENT, SKIPPED, FAILED, LOCK_LOST }
}
