package nuri.business.service.schedule;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.schedule.ScheduleRepository.ReminderCandidate;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

@DisplayName("일정 미리 알림")
class ScheduleReminderSchedulerTest {

    private static final LocalDateTime DUE = LocalDateTime.of(2026, 12, 24, 13, 30);
    private static final ReminderCandidate CANDIDATE = new ReminderCandidate(1L, DUE, "owner");

    private final ScheduleRepository schedules = mock(ScheduleRepository.class);
    private final ScheduleAttendeeRepository attendees = mock(ScheduleAttendeeRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
    private final List<NotificationRequestedEvent> sent = new ArrayList<>();
    private boolean failing;
    private final ApplicationEventPublisher publisher = event -> {
        if (failing) {
            throw new IllegalStateException("저장 실패");
        }
        sent.add((NotificationRequestedEvent) event);
    };
    private final ScheduleReminderScheduler scheduler = new ScheduleReminderScheduler(
            schedules, attendees, users, publisher, transactions, DistributedSchedulerLock.inJvmOnly());

    @BeforeEach
    void setUp() {
        lenient().when(transactions.getTransaction(any())).thenAnswer(invocation -> new SimpleTransactionStatus());
        lenient().when(lease.acquireTransactionBarrier(any())).thenReturn(true);
        lenient().when(users.findEsntlIdByUserId("owner")).thenReturn(Optional.of("OWNER"));
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("SCHEDULE_READ"), anyCollection()))
                .thenAnswer(invocation -> List.copyOf(invocation.<Collection<String>>getArgument(1)));
        for (String id : List.of("OWNER", "A", "B")) {
            lenient().when(users.findByEsntlIdForUpdate(id)).thenReturn(Optional.of(User.builder().userId(id.toLowerCase())
                    .pswd("x").esntlId(id).userNm(id).userSttsCd("P").build()));
        }
        lenient().when(schedules.findReminderCandidates(any(), eq(0L), any(Limit.class))).thenReturn(List.of(CANDIDATE));
        lenient().when(schedules.clearReminder(1L, DUE)).thenReturn(1);
        Schedule schedule = Schedule.builder().schdlSn(1L).schdlNm("주간 회의").schdlBgngYmd("20261224").build();
        schedule.changeTimes("1400", "1500");
        lenient().when(schedules.findById(1L)).thenReturn(Optional.of(schedule));
        givenAttendees(List.of("A", "B"), ScheduleAttendee.invite(1L, "A"), declined("B"));
    }

    private static ScheduleAttendee declined(String esntlId) {
        ScheduleAttendee attendee = ScheduleAttendee.invite(1L, esntlId);
        attendee.respond("DECLINE", DUE.minusDays(1));
        return attendee;
    }

    private void givenAttendees(List<String> idsBeforeLock, ScheduleAttendee... rowsAfterLock) {
        when(attendees.findAttendeeIds(1L)).thenReturn(idsBeforeLock);
        when(attendees.findBySchedule(1L)).thenReturn(List.of(rowsAfterLock));
    }

    @Test
    @DisplayName("사람을 잠그고 보낼 시각을 비운 뒤, 불참하지 않은 참석자와 등록자에게 알린다")
    void clearsThenTellsEveryoneComing() {
        scheduler.remind(lease, () -> DUE.plusSeconds(5));

        InOrder order = inOrder(users, schedules, attendees);
        order.verify(users).findByEsntlIdForUpdate("OWNER");
        order.verify(schedules).clearReminder(1L, DUE);
        order.verify(attendees).findBySchedule(1L);
        assertThat(sent).extracting(NotificationRequestedEvent::receiverEsntlId).containsExactly("A", "OWNER");
        assertThat(sent.getFirst().content()).isEqualTo("주간 회의 (2026-12-24 14:00~15:00)");
        assertThat(sent.getFirst().topic().code()).isEqualTo("SCHDL_REMIND");
        verify(transactions).commit(any());
    }

    @Test
    @DisplayName("보낼 시각이 그 사이 바뀌었거나 이미 보냈으면 보내지 않는다")
    void changedReminderIsSkipped() {
        when(schedules.clearReminder(1L, DUE)).thenReturn(0);

        scheduler.remind(lease, () -> DUE);

        assertThat(sent).isEmpty();
    }

    @Test
    @DisplayName("시작한 뒤에는 보내지 않고 보낼 시각만 비운다")
    void lateReminderIsDropped() {
        scheduler.remind(lease, () -> LocalDateTime.of(2026, 12, 24, 13, 59));
        assertThat(sent).hasSize(2);

        sent.clear();
        scheduler.remind(lease, () -> LocalDateTime.of(2026, 12, 24, 14, 0));
        assertThat(sent).isEmpty();
        verify(schedules, times(2)).clearReminder(1L, DUE);
        verify(transactions, never()).rollback(any());
    }

    @Test
    @DisplayName("앞의 일정을 처리하는 사이 시작한 일정은 보내지 않는다")
    void readsTheClockAgainForEachSchedule() {
        when(schedules.findReminderCandidates(any(), eq(0L), any(Limit.class)))
                .thenReturn(List.of(CANDIDATE, new ReminderCandidate(2L, DUE, "owner")));
        when(schedules.clearReminder(2L, DUE)).thenReturn(1);
        Schedule next = Schedule.builder().schdlSn(2L).schdlNm("이어지는 회의").schdlBgngYmd("20261224").build();
        next.changeTimes("1400", "1500");
        when(schedules.findById(2L)).thenReturn(Optional.of(next));
        AtomicReference<LocalDateTime> clock = new AtomicReference<>(LocalDateTime.of(2026, 12, 24, 13, 59));
        ApplicationEventPublisher slow = event -> {
            sent.add((NotificationRequestedEvent) event);
            clock.set(LocalDateTime.of(2026, 12, 24, 14, 0));
        };

        new ScheduleReminderScheduler(schedules, attendees, users, slow, transactions, DistributedSchedulerLock.inJvmOnly())
                .remind(lease, clock::get);

        assertThat(sent).extracting(NotificationRequestedEvent::linkUrl).containsOnly("/smart-toolkit/schedule/1").hasSize(2);
        verify(schedules).clearReminder(2L, DUE);
    }

    @Test
    @DisplayName("읽은 뒤 늘어난 참석자가 있으면 취소하고 다음 실행에 맡긴다")
    void attendeeAddedMeanwhileIsLeftToTheNextRun() {
        givenAttendees(List.of("A"), ScheduleAttendee.invite(1L, "A"), ScheduleAttendee.invite(1L, "B"));
        SimpleTransactionStatus status = new SimpleTransactionStatus();
        when(transactions.getTransaction(any())).thenReturn(status);

        scheduler.remind(lease, () -> DUE);

        assertThat(sent).isEmpty();
        assertThat(status.isRollbackOnly()).isTrue();
    }

    @Test
    @DisplayName("저장이 실패하면 되돌려 보낼 시각이 남고, 뒤의 일정은 이어서 처리한다")
    void failureKeepsTheReminder() {
        failing = true;
        when(schedules.findReminderCandidates(any(), eq(0L), any(Limit.class)))
                .thenReturn(List.of(CANDIDATE, new ReminderCandidate(2L, DUE, "owner")));

        scheduler.remind(lease, () -> DUE);

        verify(transactions).rollback(any());
        verify(schedules).clearReminder(2L, DUE);
    }

    @Test
    @DisplayName("분산 잠금을 잃으면 남은 일정을 처리하지 않는다")
    void stopsWhenTheLockIsLost() {
        when(lease.acquireTransactionBarrier(any())).thenReturn(false);

        scheduler.remind(lease, () -> DUE);

        verify(schedules, never()).clearReminder(anyLong(), any());
    }

    @Test
    @DisplayName("보낼 일정이 없으면 잠금도 잡지 않고, 있으면 잡고 처리한다")
    void takesTheLockOnlyWhenNeeded() {
        when(schedules.existsByNotiPrnmntDtLessThanEqual(any())).thenReturn(false);
        scheduler.remindUpcoming();
        verify(schedules, never()).findReminderCandidates(any(), any(), any());

        when(schedules.existsByNotiPrnmntDtLessThanEqual(any())).thenReturn(true);
        when(schedules.findReminderCandidates(any(), any(), any())).thenReturn(List.of());
        scheduler.remindUpcoming();
        verify(schedules).findReminderCandidates(any(), any(), any());
    }

    @Test
    @DisplayName("설정을 켠 구성에서만 등록되고 한국 시각으로 1분마다 돈다")
    void runsEveryMinuteWhenEnabled() throws Exception {
        ApplicationContextRunner context = new ApplicationContextRunner()
                .withUserConfiguration(ScheduleReminderScheduler.class)
                .withBean(ScheduleRepository.class, () -> schedules)
                .withBean(ScheduleAttendeeRepository.class, () -> attendees)
                .withBean(UserRepository.class, () -> users)
                .withBean(PlatformTransactionManager.class, () -> transactions)
                .withBean(DistributedSchedulerLock.class, DistributedSchedulerLock::inJvmOnly);
        context.run(started -> assertThat(started).doesNotHaveBean(ScheduleReminderScheduler.class));
        context.withPropertyValues("nuri.schedule.reminder.enabled=true")
                .run(started -> assertThat(started).hasSingleBean(ScheduleReminderScheduler.class));

        Scheduled scheduled = ScheduleReminderScheduler.class.getMethod("remindUpcoming").getAnnotation(Scheduled.class);
        assertThat(scheduled.zone()).isEqualTo("Asia/Seoul");
        assertThat(scheduled.cron()).isEqualTo("${nuri.schedule.reminder.cron:0 * * * * *}");
    }
}
