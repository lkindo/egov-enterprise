package nuri.business.service.deptjob;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.stream.LongStream;
import nuri.business.domain.deptjob.DeptJob;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.deptjob.DeptJobRepository.ReminderCandidate;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

@DisplayName("업무 마감 알림")
class DeptJobDeadlineReminderSchedulerTest {

    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 31, 9, 0);
    private static final LocalDateTime START = LocalDateTime.of(2026, 12, 31, 0, 0);

    private final DeptJobRepository jobs = mock(DeptJobRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
    private final DeptJobDeadlineReminderScheduler scheduler = new DeptJobDeadlineReminderScheduler(
            jobs, users, events, transactions, DistributedSchedulerLock.inJvmOnly());

    @BeforeEach
    void setUp() {
        lenient().when(transactions.getTransaction(any())).thenAnswer(invocation -> new SimpleTransactionStatus());
        lenient().when(lease.acquireTransactionBarrier(any())).thenReturn(true);
        lenient().when(jobs.markReminded(any(), any(), any())).thenReturn(1);
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("DEPT_JOB_READ"), anyCollection()))
                .thenAnswer(invocation -> List.copyOf(invocation.<Collection<String>>getArgument(1)));
        givenUser("PIC", "P");
    }

    private static ReminderCandidate candidate(long sn) {
        return new ReminderCandidate(sn, "PIC", "registrar", "20261231");
    }

    private void givenUser(String esntlId, String status) {
        when(users.findByEsntlIdForUpdate(esntlId)).thenReturn(Optional.of(User.builder().userId(esntlId.toLowerCase())
                .pswd("x").esntlId(esntlId).userNm(esntlId).userSttsCd(status).build()));
    }

    private void givenCandidates(ReminderCandidate... candidates) {
        when(jobs.findReminderCandidates(eq("20261231"), eq("20270101"), eq(START), eq(0L), any(Limit.class)))
                .thenReturn(List.of(candidates));
    }

    private void givenJob(long sn, String name, String deadline) {
        when(jobs.findById(sn)).thenReturn(Optional.of(
                DeptJob.builder().deptTaskSn(sn).deptTaskNm(name).picId("PIC").ddlnYmd(deadline).build()));
    }

    private List<NotificationRequestedEvent> notices(int count) {
        ArgumentCaptor<Object> captured = ArgumentCaptor.forClass(Object.class);
        verify(events, times(count)).publishEvent(captured.capture());
        List<NotificationRequestedEvent> sent = captured.getAllValues().stream().map(NotificationRequestedEvent.class::cast).toList();
        assertThat(sent).allSatisfy(notice -> assertThat(notice.topic().code()).isEqualTo("JOB_DEADLINE"));
        return sent;
    }

    @Test
    @DisplayName("받는 사람을 잠그고 표시한 뒤, 표시 뒤에 읽은 업무명과 마감일로 오늘·내일을 가려 알린다")
    void locksMarksThenPublishesCurrentContent() {
        givenCandidates(candidate(1L), new ReminderCandidate(2L, "PIC", "registrar", "20270101"));
        givenJob(1L, "오늘 일", "20261231");
        givenJob(2L, "내일 일", "20270101");

        scheduler.remind(lease, NOW);

        InOrder order = inOrder(users, jobs, events);
        order.verify(users).findByEsntlIdForUpdate("PIC");
        order.verify(jobs).markReminded(candidate(1L), START, NOW);
        order.verify(jobs).findById(1L);
        order.verify(events).publishEvent(any(Object.class));
        assertThat(notices(2)).extracting(event -> event.receiverEsntlId() + "|" + event.title() + "|" + event.content())
                .containsExactly("PIC|업무 마감일이 오늘입니다|오늘 일 (마감일 2026-12-31)",
                        "PIC|업무 마감일이 내일입니다|내일 일 (마감일 2027-01-01)");
    }

    @Test
    @DisplayName("담당자가 비어 있으면 등록자의 로그인 ID 를 내부 번호로 바꿔 알린다")
    void vacantJobGoesToRegistrar() {
        var vacant = new ReminderCandidate(1L, null, "registrar", "20261231");
        var gone = new ReminderCandidate(2L, null, "gone", "20261231");
        givenCandidates(vacant, gone);
        givenJob(1L, "공석 업무", "20261231");
        when(users.findEsntlIdByUserId("registrar")).thenReturn(Optional.of("REGISTRAR"));
        when(users.findEsntlIdByUserId("gone")).thenReturn(Optional.empty());
        givenUser("REGISTRAR", "P");

        scheduler.remind(lease, NOW);

        assertThat(notices(1)).extracting(NotificationRequestedEvent::receiverEsntlId).containsExactly("REGISTRAR");
        verify(jobs).markReminded(vacant, START, NOW);
        verify(jobs, never()).markReminded(eq(gone), any(), any());
    }

    @Test
    @DisplayName("사용 중이 아닌 담당자의 업무는 표시하지 않는다 — 담당자를 바꾸면 다음 실행이 새 담당자에게 알린다")
    void inactiveReceiverIsNotMarked() {
        givenCandidates(candidate(1L));
        givenUser("PIC", "D");

        scheduler.remind(lease, NOW);

        verify(jobs, never()).markReminded(any(), any(), any());
        verifyNoInteractions(events);
    }

    @Test
    @DisplayName("업무 조회 권한을 회수한 담당자에게는 표시하지도 보내지도 않는다")
    void receiverWithoutReadPermissionIsNotMarked() {
        givenCandidates(candidate(1L));
        when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("DEPT_JOB_READ"), anyCollection())).thenReturn(List.of());

        scheduler.remind(lease, NOW);

        verify(jobs, never()).markReminded(any(), any(), any());
        verifyNoInteractions(events);
    }

    @Test
    @DisplayName("고른 뒤 완료되거나 담당자가 바뀌어 표시하지 못한 업무는 알리지 않는다")
    void unmarkedJobIsNotAnnounced() {
        givenCandidates(candidate(1L));
        when(jobs.markReminded(any(), any(), any())).thenReturn(0);

        scheduler.remind(lease, NOW);

        verifyNoInteractions(events);
    }

    @Test
    @DisplayName("한 업무의 저장 실패는 그 업무만 되돌리고 다음 업무를 이어서 알린다")
    void oneFailureDoesNotStopTheRest() {
        givenCandidates(candidate(1L), candidate(2L));
        givenJob(1L, "실패", "20261231");
        givenJob(2L, "성공", "20261231");
        doThrow(new IllegalStateException("저장 실패")).doNothing().when(events).publishEvent(any(Object.class));

        scheduler.remind(lease, NOW);

        assertThat(notices(2)).last().extracting(NotificationRequestedEvent::linkUrl).isEqualTo("/smart-toolkit/dept-job/2");
        verify(transactions, times(1)).rollback(any());
        verify(transactions, times(1)).commit(any());
    }

    @Test
    @DisplayName("분산 잠금을 잃으면 남은 업무를 처리하지 않는다")
    void stopsWhenLockIsLost() {
        givenCandidates(candidate(1L), candidate(2L));
        when(lease.acquireTransactionBarrier(any())).thenReturn(false);

        scheduler.remind(lease, NOW);

        verify(lease, times(1)).acquireTransactionBarrier(any());
        verifyNoInteractions(events);
    }

    @Test
    @DisplayName("한 묶음이 가득 차면 마지막 번호 다음부터 이어 읽는다")
    void continuesAfterFullBatch() {
        int size = DeptJobDeadlineReminderScheduler.BATCH_SIZE;
        var last = candidate(size + 1L);
        when(jobs.markReminded(any(), any(), any())).thenReturn(0);
        givenCandidates(LongStream.rangeClosed(1, size).mapToObj(DeptJobDeadlineReminderSchedulerTest::candidate)
                .toArray(ReminderCandidate[]::new));
        when(jobs.findReminderCandidates(anyString(), anyString(), any(), eq((long) size), any(Limit.class)))
                .thenReturn(List.of(last));

        scheduler.remind(lease, NOW);

        verify(jobs).markReminded(eq(last), any(), any());
        verify(jobs, times(2)).findReminderCandidates(any(), any(), any(), any(), any());
    }

    @Test
    @DisplayName("설정을 켠 구성에서만 예약 실행이 등록된다")
    void isRegisteredOnlyWhenEnabled() {
        ApplicationContextRunner context = new ApplicationContextRunner()
                .withUserConfiguration(DeptJobDeadlineReminderScheduler.class)
                .withBean(DeptJobRepository.class, () -> jobs)
                .withBean(UserRepository.class, () -> users)
                .withBean(PlatformTransactionManager.class, () -> transactions)
                .withBean(DistributedSchedulerLock.class, DistributedSchedulerLock::inJvmOnly);

        context.run(started -> assertThat(started).doesNotHaveBean(DeptJobDeadlineReminderScheduler.class));
        context.withPropertyValues("nuri.dept-job.deadline-reminder.enabled=true")
                .run(started -> assertThat(started).hasSingleBean(DeptJobDeadlineReminderScheduler.class));
    }

    @Test
    @DisplayName("예약 시각은 한국 시각 09~12시 정각이다")
    void runsInTheMorningKoreanTime() throws Exception {
        Scheduled scheduled = DeptJobDeadlineReminderScheduler.class.getMethod("remindDeadlines")
                .getAnnotation(Scheduled.class);

        assertThat(scheduled.zone()).isEqualTo("Asia/Seoul");
        assertThat(scheduled.cron()).isEqualTo("${nuri.dept-job.deadline-reminder.cron:0 0 9-12 * * *}");
    }
}
