package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.SchedulePeriod;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.schedule.ScheduleRepository.ReminderCandidate;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 보낼 시각이 되면 불참하지 않은 참석자에게 한 번 알린다. 개인 주관인 경우 등록자도 받는다.
 *
 * <p>일정 하나를 트랜잭션 하나로 처리한다 — 받을 사람을 잠그고, 보낼 시각을 조건부로 비우고, 지금 내용으로 알림을 저장한다. 비우는 일과
 * 알림이 함께 저장되므로 중간에 멈추면 둘 다 남지 않고 다음 실행이 다시 시도한다. 서버가 멈춰 있었으면 시작 전까지는 늦게라도 보내고,
 * 그 뒤에는 보내지 않고 비운다.</p>
 *
 * <p>알림 기능이 없는 구성에서는 발행한 알림을 받는 곳이 없어 아무에게도 가지 않는다.</p>
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.schedule.reminder.enabled", havingValue = "true")
public class ScheduleReminderScheduler {

    static final String LOCK_NAME = "schedule-reminder";
    static final int BATCH_SIZE = 200;

    private final ScheduleRepository scheduleRepository;
    private final ScheduleAttendeeRepository attendeeRepository;
    private final ScheduleAttendees attendees;
    private final TransactionTemplate transactionTemplate;
    private final DistributedSchedulerLock schedulerLock;

    public ScheduleReminderScheduler(ScheduleRepository scheduleRepository, ScheduleAttendeeRepository attendeeRepository,
            UserRepository userRepository, ApplicationEventPublisher eventPublisher,
            PlatformTransactionManager transactionManager, DistributedSchedulerLock schedulerLock) {
        this.scheduleRepository = Objects.requireNonNull(scheduleRepository, "scheduleRepository");
        this.attendeeRepository = Objects.requireNonNull(attendeeRepository, "attendeeRepository");
        this.attendees = new ScheduleAttendees(attendeeRepository, userRepository, eventPublisher);
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
    }

    /** 1분마다. 보낼 일정이 있을 때만 여러 서버가 겹치지 않게 하는 잠금을 잡는다. */
    @Scheduled(cron = "${nuri.schedule.reminder.cron:0 * * * * *}", zone = "Asia/Seoul")
    public void remindUpcoming() {
        if (scheduleRepository.existsByNotiPrnmntDtLessThanEqual(ServiceTime.now())) {
            schedulerLock.runExclusive(LOCK_NAME, lease -> remind(lease, ServiceTime::now));
        }
    }

    void remind(DistributedSchedulerLock.LockLease lease, Supplier<LocalDateTime> clock) {
        LocalDateTime now = clock.get();
        int sent = 0;
        int failed = 0;
        long afterSn = 0;
        List<ReminderCandidate> candidates;
        do {
            candidates = scheduleRepository.findReminderCandidates(now, afterSn, Limit.of(BATCH_SIZE));
            for (ReminderCandidate candidate : candidates) {
                afterSn = candidate.schdlSn();
                Outcome outcome = remindOne(lease, candidate, clock);
                if (outcome == Outcome.LOCK_LOST) {
                    log.warn("[schedule-reminder] 분산 잠금 세션 상실 또는 배리어 확보 실패 — 미리 알림을 중단 (보냄 {}건)", sent);
                    return;
                }
                sent += outcome == Outcome.SENT ? 1 : 0;
                failed += outcome == Outcome.FAILED ? 1 : 0;
            }
        } while (candidates.size() == BATCH_SIZE);
        log.info("[schedule-reminder] 미리 알림 일정 {}건 처리, 실패 {}건", sent, failed);
    }

    private Outcome remindOne(DistributedSchedulerLock.LockLease lease, ReminderCandidate candidate, Supplier<LocalDateTime> clock) {
        try {
            return transactionTemplate.execute(status -> {
                if (!lease.acquireTransactionBarrier(status)) {
                    return Outcome.LOCK_LOST;
                }
                return lockClearAndNotify(candidate, clock, status);
            });
        } catch (RuntimeException failure) {
            // 한 일정의 실패가 뒤의 일정을 막지 않게 한다. 보낼 시각도 그대로 남아 다음 실행이 다시 시도한다.
            log.warn("[schedule-reminder] 일정 {} 의 미리 알림 저장 실패 (errorType={})",
                    candidate.schdlSn(), failure.getClass().getSimpleName());
            return Outcome.FAILED;
        }
    }

    private Outcome lockClearAndNotify(ReminderCandidate candidate, Supplier<LocalDateTime> clock, TransactionStatus status) {
        Optional<String> registrar = attendees.registrarOf(candidate.frstRgtrId());
        Set<String> people = new HashSet<>(attendees.idsOf(candidate.schdlSn()));
        registrar.ifPresent(people::add);
        LockedUsers lockedUsers = attendees.lock(people);
        if (scheduleRepository.clearReminder(candidate.schdlSn(), candidate.notiPrnmntDt()) == 0) {
            return Outcome.SKIPPED;
        }
        Schedule schedule = scheduleRepository.findById(candidate.schdlSn()).orElseThrow();
        SchedulePeriod period = schedule.period();
        // 앞의 일정을 처리하거나 잠금을 기다리는 사이 시작했을 수 있어 시각을 다시 읽는다.
        if (period == null || period.tooLateToRemind(clock.get())) {
            return Outcome.SKIPPED;
        }
        List<String> receivers = new ArrayList<>(attendeeRepository.findBySchedule(candidate.schdlSn()).stream()
                .filter(attendee -> !attendee.declined()).map(ScheduleAttendee::esntlId).toList());
        if (!schedule.isOfficial()) {
            registrar.ifPresent(receivers::add);
        }
        if (!people.containsAll(receivers)) {
            // 읽은 뒤 참석자가 늘었다. 잠그지 않은 사람에게 알림을 저장하면 계정 삭제와 서로 기다릴 수 있어 다음 실행에 맡긴다.
            status.setRollbackOnly();
            return Outcome.SKIPPED;
        }
        attendees.remind(schedule, receivers, lockedUsers);
        return Outcome.SENT;
    }

    private enum Outcome { SENT, SKIPPED, FAILED, LOCK_LOST }
}
