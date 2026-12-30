package nuri.api.schema;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.notification.NotificationRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.deptjob.DeptJobCommentService;
import nuri.business.service.deptjob.DeptJobDeadlineReminderScheduler;
import nuri.business.service.deptjob.DeptJobDueFilter;
import nuri.business.service.deptjob.DeptJobListFilter;
import nuri.business.service.deptjob.DeptJobListStatus;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.deptjob.dto.DeptJobCommentDto;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.assertj.core.groups.Tuple;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

/**
 * 부서 업무의 상태·마감 알림·댓글을 실제 PostgreSQL 에서 돌린다.
 *
 * <p>목록 순서(없는 값의 자리·같은 값의 순서), 조건부 표시가 기다린 뒤 다시 보는 값, 외래키 검사가 거는 행 잠금은 저장소를 대신하는
 * 단위 시험이 보지 못한다. 알림 행까지 함께 보므로 알림 기능이 있는 구성에만 남는다.</p>
 */
@Tag("schema-validation")
@DisplayName("부서 업무의 상태·마감 알림·댓글")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@ExtendWith(OutputCaptureExtension.class)
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class DeptJobWorkflowIntegrationTest {

    private static final List<String> USER_PERMISSIONS =
            List.of("DEPT_JOB_READ", "DEPT_JOB_CREATE", "DEPT_JOB_UPDATE", "DEPT_JOB_DELETE");

    @Autowired private DeptJobService service;
    @Autowired private DeptJobCommentService comments;
    @Autowired private DeptJobRepository jobs;
    @Autowired private UserRepository users;
    @Autowired private NotificationRepository userNotifications;
    @Autowired private ApplicationEventPublisher events;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private DistributedSchedulerLock schedulerLock;
    @Autowired private JdbcTemplate jdbc;
    @PersistenceContext private EntityManager entityManager;

    private String fixture;
    /** 세 사람의 번호는 assignee &lt; other &lt; registrar 순이다 — 교착 시험이 이 순서에 기댄다. */
    private String assignee;
    private String other;
    private String registrar;
    private String registrarLogin;
    private long task;

    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "DW" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        assignee = fixture + "A";
        other = fixture + "B";
        registrar = fixture + "R";
        registrarLogin = fixture + "L";
        insertUser(assignee, assignee);
        insertUser(other, other);
        insertUser(registrar, registrarLogin);
        grantRead(assignee, other, registrar);
        task = insertTask("업무", assignee, null, "TODO", null);
    }

    @AfterEach
    void removeOnlyOwnFixturesInReferenceOrder() {
        SecurityContextHolder.clearContext();
        jdbc.update(VendorTestSql.sql(jdbc, """
                DELETE FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY'
                  AND job_cn::jsonb->>'receiver' IN (?, ?, ?)
                """), assignee, other, registrar);
        jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?)", assignee, other, registrar);
        jdbc.update("DELETE FROM tb_dept_task_info WHERE frst_rgtr_id=?", registrarLogin);
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE authrt_cd=?", fixture);
        jdbc.update("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd=?", fixture);
        jdbc.update("DELETE FROM tb_authrt_info WHERE authrt_cd=?", fixture);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?, ?)", assignee, other, registrar);
    }

    @Test
    @DisplayName("미완료는 마감이 빠른 순, 완료는 최근에 끝낸 순이며 값이 같거나 없어도 쪽 사이에 겹치거나 빠지지 않는다")
    void statusListsKeepOneOrderAcrossPages() {
        LocalDateTime noon = LocalDateTime.of(2026, 1, 5, 12, 0);
        long late = insertTask("늦은 마감", registrar, "20260110", "TODO", null);
        long noDeadline = insertTask("마감 없음", registrar, null, "DOING", null);
        long sameDayFirst = insertTask("같은 날 먼저", registrar, "20260105", "TODO", null);
        long sameDaySecond = insertTask("같은 날 나중", registrar, "20260105", "DOING", null);
        long doneUnknown = insertTask("완료일시 모름", registrar, "20260101", "DONE", null);
        long doneEarlier = insertTask("먼저 완료", registrar, null, "DONE", noon);
        long doneLaterFirst = insertTask("나중 완료 하나", registrar, null, "DONE", noon.plusHours(1));
        long doneLaterSecond = insertTask("나중 완료 둘", registrar, null, "DONE", noon.plusHours(1));

        signIn(registrar, registrarLogin);

        assertThat(minePages(DeptJobListStatus.OPEN)).containsExactly(sameDaySecond, sameDayFirst, late, noDeadline);
        assertThat(minePages(DeptJobListStatus.DONE))
                .containsExactly(doneLaterSecond, doneLaterFirst, doneEarlier, doneUnknown);
        assertThat(minePages(DeptJobListStatus.ALL)).containsExactly(doneLaterSecond, doneLaterFirst, doneEarlier,
                doneUnknown, sameDaySecond, sameDayFirst, noDeadline, late);
    }

    @Test
    @DisplayName("실제 PostgreSQL 에서 우선순위·기한(URGENT)·세부 상태 필터와 마감일 정렬이 동작한다")
    void extendedFiltersAndDeadlineSortWorkOnRealSchema() {
        LocalDate today = LocalDate.now(ServiceTime.clock());
        long overdueHigh = insertTask("지남 높음", registrar, ymd(today.minusDays(1)), "DOING", null);
        long tomorrowNormal = insertTask("내일 보통", registrar, ymd(today.plusDays(1)), "DOING", null);
        long nextWeekHigh = insertTask("다음주 높음", registrar, ymd(today.plusDays(7)), "TODO", null);
        long noDeadlineDoing = insertTask("마감없음 진행", registrar, null, "DOING", null);
        long doneUrgentHigh = insertTask("완료 오늘 높음", registrar, ymd(today), "DONE", LocalDateTime.of(2026, 1, 5, 12, 0));
        jdbc.update("UPDATE tb_dept_task_info SET prrty_rnk = 1 WHERE dept_task_sn IN (?, ?, ?)",
                overdueHigh, nextWeekHigh, doneUrgentHigh);
        jdbc.update("UPDATE tb_dept_task_info SET prrty_rnk = 2 WHERE dept_task_sn = ?", tomorrowNormal);
        jdbc.update("UPDATE tb_dept_task_info SET prrty_rnk = 3 WHERE dept_task_sn = ?", noDeadlineDoing);

        signIn(registrar, registrarLogin);

        var byPriority = service.getDeptJobList(
                DeptJobListFilter.of(null, null, false, "0", null, true, DeptJobListStatus.OPEN, null, "1", null),
                PageRequest.of(0, 10));
        assertThat(byPriority.getContent()).extracting(DeptJobDto::getDeptTaskSn)
                .containsExactly(overdueHigh, nextWeekHigh);

        var urgentDoing = service.getDeptJobList(
                DeptJobListFilter.of(null, null, false, "0", null, true, DeptJobListStatus.OPEN,
                        DeptJobDueFilter.URGENT, null, "DOING"),
                PageRequest.of(0, 10));
        assertThat(urgentDoing.getContent()).extracting(DeptJobDto::getDeptTaskSn)
                .containsExactly(overdueHigh, tomorrowNormal);

        var ascDeadline = service.getDeptJobList(
                DeptJobListFilter.of(null, null, false, "0", null, true, DeptJobListStatus.OPEN, null, null, null),
                PageRequest.of(0, 10, Sort.by(Sort.Order.asc("ddlnYmd").nullsLast(), Sort.Order.desc("deptTaskSn"))));
        assertThat(ascDeadline.getContent()).extracting(DeptJobDto::getDeptTaskSn)
                .containsExactly(overdueHigh, tomorrowNormal, nextWeekHigh, noDeadlineDoing);

        var descDeadline = service.getDeptJobList(
                DeptJobListFilter.of(null, null, false, "0", null, true, DeptJobListStatus.OPEN, null, null, null),
                PageRequest.of(0, 10, Sort.by(Sort.Order.desc("ddlnYmd").nullsLast(), Sort.Order.desc("deptTaskSn"))));
        assertThat(descDeadline.getContent()).extracting(DeptJobDto::getDeptTaskSn)
                .containsExactly(nextWeekHigh, tomorrowNormal, overdueHigh, noDeadlineDoing);
    }

    @Test
    @DisplayName("완료하면 완료일시가 남고 취소하면 지워지며, 그때마다 등록자에게만 알린다")
    void completionTimeFollowsTheStatus() {
        signIn(assignee, assignee);

        service.changeDeptJobStatus(task, "DONE", 0);
        assertThat(storedTask(task)).containsEntry("dept_task_stts_cd", "DONE").containsEntry("version", 1L);
        assertThat(storedTask(task).get("cmptn_dt")).isNotNull();

        assertThatThrownBy(() -> service.changeDeptJobStatus(task, "TODO", 0))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        service.changeDeptJobStatus(task, "DOING", 1);
        assertThat(storedTask(task)).containsEntry("dept_task_stts_cd", "DOING").containsEntry("version", 2L)
                .containsEntry("cmptn_dt", null);
        assertThat(notifications()).containsExactly(
                tuple(registrar, "업무가 완료되었습니다", fixture + " 업무"),
                tuple(registrar, "업무 완료가 취소되었습니다", fixture + " 업무"));
    }

    @Test
    @DisplayName("오늘·내일 마감인 미완료 업무만 하루 한 번 알리고, 열어 둔 화면의 저장을 막지 않는다")
    void reminderIsSentOncePerDayWithoutMovingTheVersion() {
        LocalDate today = LocalDate.now(ServiceTime.clock());
        long dueToday = insertTask("오늘", assignee, ymd(today), "TODO", null);
        long dueTomorrow = insertTask("내일", null, ymd(today.plusDays(1)), "DOING", null);
        insertTask("지남", assignee, ymd(today.minusDays(1)), "TODO", null);
        insertTask("모레", assignee, ymd(today.plusDays(2)), "TODO", null);
        insertTask("완료", assignee, ymd(today), "DONE", null);
        Map<String, Object> before = storedTask(dueToday);

        scheduler(events).remindDeadlines();

        assertThat(notifications()).containsExactly(
                tuple(assignee, "업무 마감일이 오늘입니다", fixture + " 오늘 (마감일 " + today + ")"),
                tuple(registrar, "업무 마감일이 내일입니다", fixture + " 내일 (마감일 " + today.plusDays(1) + ")"));
        Map<String, Object> marked = storedTask(dueToday);
        assertThat(marked.get("noti_dt")).isNotNull();
        assertThat(marked).containsEntry("version", before.get("version")).containsEntry("mdfcn_dt", before.get("mdfcn_dt"));

        scheduler(events).remindDeadlines();
        assertThat(notifications()).as("같은 날 다시 돌아도 보내지 않는다").hasSize(2);

        // 알림을 보내기 전에 연 화면이 그대로 저장된다. 저장은 보낸 표시를 지우지 않는다.
        signIn(assignee, assignee);
        service.updateDeptJob(dueToday, DeptJobDto.builder().deptTaskNm(fixture + " 오늘").deptTaskCn("고침")
                .version(0).build());
        assertThat(storedTask(dueToday)).containsEntry("noti_dt", marked.get("noti_dt")).containsEntry("version", 1L);
        scheduler(events).remindDeadlines();
        assertThat(notifications()).hasSize(2);

        jdbc.update("UPDATE tb_dept_task_info SET noti_dt=? WHERE dept_task_sn IN (?, ?)",
                today.atStartOfDay().minusMinutes(1), dueToday, dueTomorrow);
        scheduler(events).remindDeadlines();
        assertThat(notifications()).as("어제 보낸 업무는 오늘 다시 보낸다").hasSize(4);
    }

    @Test
    @DisplayName("한 업무의 알림 저장이 실패하면 그 업무의 표시도 남지 않고 다음 업무는 보낸다")
    void failedReminderLeavesNoMarkAndDoesNotStopTheNextTask() {
        LocalDate today = LocalDate.now(ServiceTime.clock());
        long failing = insertTask("실패", assignee, ymd(today), "TODO", null);
        long following = insertTask("다음", assignee, ymd(today), "TODO", null);
        ApplicationEventPublisher failsForOneTask = event -> {
            events.publishEvent(event);
            if (event instanceof NotificationRequestedEvent request && request.linkUrl().endsWith("/" + failing)) {
                throw new IllegalStateException("알림을 저장한 뒤의 실패");
            }
        };

        scheduler(failsForOneTask).remindDeadlines();

        assertThat(storedTask(failing)).containsEntry("noti_dt", null);
        assertThat(storedTask(following).get("noti_dt")).isNotNull();
        assertThat(notifications()).containsExactly(
                tuple(assignee, "업무 마감일이 오늘입니다", fixture + " 다음 (마감일 " + today + ")"));

        scheduler(events).remindDeadlines();
        assertThat(storedTask(failing).get("noti_dt")).isNotNull();
        assertThat(notifications()).hasSize(2);
    }

    @Test
    @DisplayName("업무 조회 권한을 회수한 사람에게는 마감·완료 알림을 보내지 않고, 권한을 되돌리면 그날 다시 보낸다")
    void revokedReaderGetsNoNotice() {
        long due = insertTask("회수", registrar, ymd(LocalDate.now(ServiceTime.clock())), "TODO", null);
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id=? AND authrt_cd=?", registrar, fixture);

        scheduler(events).remindDeadlines();
        signIn(assignee, assignee);
        service.changeDeptJobStatus(task, "DONE", 0);

        assertThat(storedTask(due)).containsEntry("noti_dt", null);
        assertThat(notifications()).isEmpty();

        assignToGroup(registrar);
        scheduler(events).remindDeadlines();
        assertThat(notifications()).extracting(row -> row.toList().getFirst()).containsExactly(registrar);
    }

    @ParameterizedTest
    @ValueSource(strings = {"complete", "reassign", "deadline"})
    @DisplayName("고른 뒤에 완료하거나 담당자·마감일을 바꾼 업무는 마감 알림을 보내지 않는다")
    void reminderRechecksWhatChangedWhileItWaited(String change, CapturedOutput output) throws Exception {
        LocalDate today = LocalDate.now(ServiceTime.clock());
        long due = insertTask("바뀌는 업무", assignee, ymd(today), "TODO", null);

        RuntimeException outcome = whileOtherTransactionHolds(
                () -> {
                    switch (change) {
                        case "complete" -> {
                            signIn(assignee, assignee);
                            service.changeDeptJobStatus(due, "DONE", 0);
                        }
                        case "reassign" -> {
                            signIn(registrar, registrarLogin);
                            service.reassignDeptJob(due, other, 0);
                        }
                        default -> {
                            signIn(assignee, assignee);
                            service.updateDeptJob(due, DeptJobDto.builder().deptTaskNm(fixture + " 바뀌는 업무")
                                    .deptTaskCn("내용").ddlnYmd(ymd(today.plusDays(1))).version(0).build());
                        }
                    }
                    entityManager.flush();
                }, () -> { },
                // 담당자를 바꾸는 쪽은 받는 사람의 행을 잡고, 나머지는 업무 행만 잡는다.
                "reassign".equals(change) ? "tb_user_info" : "tb_dept_task_info",
                () -> scheduler(events).remindDeadlines());

        assertThat(outcome).isNull();
        assertThat(output).as("실패해서 보내지 않은 것이 아니다").doesNotContain("마감 알림 저장 실패");
        assertThat(storedTask(due)).containsEntry("noti_dt", null).containsEntry("version", 1L);
        assertThat(notifications()).extracting(row -> row.toList().get(1))
                .doesNotContain("업무 마감일이 오늘입니다", "업무 마감일이 내일입니다");
    }

    @Test
    @DisplayName("담당자 계정을 지우는 중에 도는 마감 알림은 기다렸다가 건너뛰고, 다음 실행이 등록자에게 보낸다")
    void reminderWaitsForAccountDeletionAndThenFallsBackToTheRegistrar(CapturedOutput output) throws Exception {
        long due = insertTask("담당자 삭제", assignee, ymd(LocalDate.now(ServiceTime.clock())), "TODO", null);

        RuntimeException outcome = whileOtherTransactionHolds(
                () -> users.lockForDeletion(assignee), () -> deleteAccounts(List.of(assignee)),
                "tb_user_info", () -> scheduler(events).remindDeadlines());

        assertThat(outcome).isNull();
        assertThat(output).as("실패해서 보내지 않은 것이 아니다").doesNotContain("마감 알림 저장 실패");
        assertThat(storedTask(due)).containsEntry("pic_id", null).containsEntry("noti_dt", null);
        assertThat(notifications()).isEmpty();

        scheduler(events).remindDeadlines();
        assertThat(notifications()).extracting(row -> row.toList().getFirst()).containsExactly(registrar);
    }

    @Test
    @DisplayName("댓글은 업무의 버전을 올리지 않고 최근 것부터 읽히며, 업무를 지우면 함께 지워진다")
    void commentsLeaveTheVersionAloneAndGoWithTheTask() {
        signIn(registrar, registrarLogin);
        Long first = comments.createComment(task, "첫 댓글");
        Long second = comments.createComment(task, "둘째 댓글");

        assertThat(storedTask(task)).containsEntry("version", 0L);
        assertThat(comments.getComments(task, PageRequest.of(0, 1)).getContent())
                .extracting(DeptJobCommentDto::deptTaskCmntSn).containsExactly(second);
        assertThat(comments.getComments(task, PageRequest.of(1, 1)).getContent())
                .extracting(DeptJobCommentDto::deptTaskCmntSn).containsExactly(first);
        assertThat(notifications()).as("댓글 본문은 알림에 싣지 않는다").containsExactly(
                tuple(assignee, "업무에 댓글이 등록되었습니다", fixture + " 업무"),
                tuple(assignee, "업무에 댓글이 등록되었습니다", fixture + " 업무"));

        signIn(assignee, assignee);
        service.changeDeptJobStatus(task, "DOING", 0);
        assertThatThrownBy(() -> service.deleteDeptJob(task, 0)).as("화면이 읽은 뒤 바뀐 업무는 지우지 않는다")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(commentCount()).isEqualTo(2);
        service.deleteDeptJob(task, 1);
        assertThat(commentCount()).isZero();
    }

    @Test
    @DisplayName("댓글을 읽는 사이 담당에서 빠진 사람은 그 뒤에 달린 댓글을 받지 않는다")
    void commentsAreReadAtTheMomentAccessWasChecked() throws Exception {
        signIn(registrar, registrarLogin);
        Long before = comments.createComment(task, "바뀌기 전 댓글");
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            // 열람 판정이 끝나고 댓글을 읽기 직전에 다른 트랜잭션이 담당자를 바꾸고 댓글을 단다.
            Runnable handOver = () -> {
                try {
                    executor.submit(() -> {
                        signIn(registrar, registrarLogin);
                        service.reassignDeptJob(task, other, 0);
                        signIn(other, other);
                        comments.createComment(task, "새 담당자의 댓글");
                        SecurityContextHolder.clearContext();
                    }).get(20, TimeUnit.SECONDS);
                } catch (Exception failure) {
                    throw new IllegalStateException(failure);
                }
            };
            signIn(assignee, assignee);

            assertThat(comments.getComments(task, new HandOverBeforeRead(handOver)).getContent())
                    .extracting(DeptJobCommentDto::deptTaskCmntSn).containsExactly(before);
        } finally {
            executor.shutdownNow();
        }

        assertThat(commentCount()).as("읽는 동안 새 댓글이 커밋됐다").isEqualTo(2);
        assertThatThrownBy(() -> comments.getComments(task, PageRequest.of(0, 20)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    /** 저장소가 쪽 크기를 처음 물을 때 한 번 {@code action} 을 돌린다. */
    private static final class HandOverBeforeRead extends PageRequest {
        private Runnable action;

        private HandOverBeforeRead(Runnable action) {
            super(0, 20, Sort.unsorted());
            this.action = action;
        }

        @Override
        public int getPageSize() {
            if (action != null) {
                Runnable once = action;
                action = null;
                once.run();
            }
            return super.getPageSize();
        }
    }

    @Test
    @DisplayName("업무를 지우는 중에 단 댓글은 없는 업무로 알리고 댓글과 알림을 남기지 않는다")
    void commentOnTaskBeingDeletedIsReportedAsMissing() throws Exception {
        RuntimeException outcome = whileOtherTransactionHolds(
                () -> {
                    jobs.deleteById(task);
                    entityManager.flush();
                }, () -> { },
                "tb_dept_task_cmnt", () -> {
                    signIn(registrar, registrarLogin);
                    comments.createComment(task, "늦은 댓글");
                });

        assertThat(outcome).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(commentCount()).isZero();
        assertThat(notifications()).isEmpty();
    }

    @Test
    @DisplayName("댓글을 쓰는 사람과 받는 사람을 함께 지우는 처리와 서로 기다리다 멈추지 않는다")
    void commentAndAccountDeletionDoNotDeadlock() throws Exception {
        // 삭제가 쓴 사람(번호가 작다)을 먼저 잡고 멈춘다. 댓글이 받는 사람만 먼저 잠그면 외래키 검사에서 서로 기다린다.
        RuntimeException outcome = whileOtherTransactionHolds(
                () -> users.lockForDeletion(assignee),
                () -> {
                    users.lockForDeletion(registrar);
                    deleteAccounts(List.of(assignee));
                },
                "tb_user_info", () -> {
                    signIn(assignee, assignee);
                    comments.createComment(task, "지워지는 사람의 댓글");
                });

        assertThat(outcome).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThat(commentCount()).isZero();
        assertThat(notifications()).isEmpty();
    }

    @Test
    @DisplayName("계정을 지워도 그 사람의 댓글은 쓴 사람 없이 남는다")
    void deletedAccountLeavesItsCommentWithoutAnAuthor() {
        signIn(assignee, assignee);
        Long comment = comments.createComment(task, "남을 댓글");

        new TransactionTemplate(transactionManager).executeWithoutResult(status -> deleteAccounts(List.of(assignee)));

        assertThat(VendorTestSql.row(jdbc, "SELECT * FROM tb_dept_task_cmnt WHERE dept_task_cmnt_sn=?", comment))
                .containsEntry("user_insd_idntfr", null).containsEntry("cmnt_cn", "남을 댓글");
        signIn(registrar, registrarLogin);
        assertThat(comments.getComments(task, PageRequest.of(0, 20)).getContent()).singleElement()
                .satisfies(row -> {
                    assertThat(row.userNm()).isNull();
                    assertThat(row.deletable()).isFalse();
                });
    }

    /**
     * 한 트랜잭션이 {@code hold} 로 행을 잡은 동안 {@code waiter} 를 돌려, 그 세션을 기다리는 것을 확인한 뒤 {@code finish} 를 하고
     * 커밋한다. {@code waiter} 가 던진 예외를 돌려준다.
     */
    private RuntimeException whileOtherTransactionHolds(Runnable hold, Runnable finish, String table, Runnable waiter)
            throws Exception {
        AtomicInteger holder = new AtomicInteger();
        var held = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> {
                var transaction = new TransactionTemplate(transactionManager);
                transaction.setTimeout(25);
                transaction.executeWithoutResult(status -> {
                    holder.set(VendorTestSql.sessionId(jdbc));
                    hold.run();
                    held.countDown();
                    await(resume);
                    finish.run();
                });
            }));
            if (!held.await(15, TimeUnit.SECONDS)) {
                resume.countDown();
                throw new AssertionError("먼저 잡는 트랜잭션이 행을 잡지 못했다", holding.get(20, TimeUnit.SECONDS));
            }
            Future<RuntimeException> waiting = executor.submit(() -> outcomeOf(waiter));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (!VendorTestSql.waitsOn(jdbc, "%", holder.get(), table)) {
                if (waiting.isDone()) {
                    throw new AssertionError(table + " 의 행을 기다리지 않고 끝났다", waiting.get());
                }
                assertThat(System.nanoTime()).as("%s 의 행을 기다리는 세션이 보이지 않는다", table).isLessThan(deadline);
                Thread.sleep(20);
            }
            resume.countDown();
            assertThat(holding.get(20, TimeUnit.SECONDS)).as("먼저 잡은 트랜잭션은 커밋한다").isNull();
            return waiting.get(20, TimeUnit.SECONDS);
        } finally {
            resume.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS)).as("행을 지우기 전에 두 작업이 끝난다").isTrue();
        }
    }

    private static RuntimeException outcomeOf(Runnable work) {
        try {
            work.run();
            return null;
        } catch (RuntimeException failure) {
            return failure;
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(20, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(failure);
        }
    }

    /** 사용자 삭제(UserService#cleanupDependentsAndDelete)에서 업무와 만나는 부분. 관리자 인가는 이 시험의 대상이 아니다. */
    private void deleteAccounts(List<String> esntlIds) {
        esntlIds.forEach(users::lockForDeletion);
        jobs.releasePicByPicIdIn(esntlIds);
        events.publishEvent(new UserDeletionEvent(esntlIds));
        esntlIds.forEach(id -> {
            jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id=?", id);
            jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", id);
        });
    }

    private DeptJobDeadlineReminderScheduler scheduler(ApplicationEventPublisher publisher) {
        return new DeptJobDeadlineReminderScheduler(jobs, users, publisher, transactionManager, schedulerLock);
    }

    /** 한 쪽에 세 건씩 끝까지 넘기며 읽은 내 업무 번호. */
    private List<Long> minePages(DeptJobListStatus status) {
        List<Long> read = new ArrayList<>();
        int page = 0;
        boolean more;
        do {
            var slice = service.getDeptJobList(null, null, null, null, true, status, PageRequest.of(page++, 3));
            slice.forEach(row -> read.add(row.getDeptTaskSn()));
            more = slice.hasNext();
        } while (more);
        return read;
    }

    private List<Tuple> notifications() {
        return userNotifications.findAll(Sort.by("notiSn")).stream()
                .filter(row -> List.of(assignee, other, registrar).contains(row.getRcvrId()))
                .map(row -> tuple(row.getRcvrId(), row.getNotiTtlNm(), row.getNotiCn())).toList();
    }

    private Long commentCount() {
        return jdbc.queryForObject("SELECT count(*) FROM tb_dept_task_cmnt WHERE dept_task_sn=?", Long.class, task);
    }

    private Map<String, Object> storedTask(long deptTaskSn) {
        return VendorTestSql.row(jdbc, "SELECT * FROM tb_dept_task_info WHERE dept_task_sn=?", deptTaskSn);
    }

    private long insertTask(String name, String picId, String ddlnYmd, String status, LocalDateTime completedAt) {
        return VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_dept_task_info
                    (dept_task_nm, dept_task_cn, pic_id, ddln_ymd, dept_task_stts_cd, cmptn_dt,
                     frst_rgtr_id, last_mdfr_id, crt_dt, mdfcn_dt)
                VALUES (?, '내용', ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, "dept_task_sn", fixture + " " + name, picId, ddlnYmd, status, completedAt, registrarLogin, registrarLogin);
    }

    private void insertUser(String id, String login) {
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', '시험 계정', 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, login);
    }

    /** 알림을 받을 자격은 서비스가 실제 그룹 배정에서 읽는다. */
    private void grantRead(String... esntlIds) {
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_authrt_info(authrt_cd, authrt_nm, authrt_crt_ymd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, '부서 업무 시험', to_char(CURRENT_DATE, 'YYYYMMDD'), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """), fixture);
        jdbc.update("""
                INSERT INTO tb_authrt_grnt_map(authrt_cd, authrt_type_cd, authrt_grnt_cd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, 'OPERATION', 'DEPT_JOB_READ', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """, fixture);
        for (String esntlId : esntlIds) {
            assignToGroup(esntlId);
        }
    }

    private void assignToGroup(String esntlId) {
        jdbc.update("""
                INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, ?, 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """, esntlId, fixture);
    }

    private static String ymd(LocalDate date) {
        return date.format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    private static void signIn(String esntlId, String login) {
        var principal = CustomUserDetails.builder().userId(login).esntlId(esntlId)
                .enabled(true).permissions(USER_PERMISSIONS).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
