package nuri.api.schema;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.AttachmentReferenceResolver;
import nuri.business.service.meeting.MeetingFilter;
import nuri.business.service.meeting.MeetingProgressService;
import nuri.business.service.meeting.MeetingService;
import nuri.business.service.meeting.MeetingTodoFilter;
import nuri.business.service.meeting.dto.MeetingDto;
import nuri.business.service.meeting.dto.MeetingDto.Action;
import nuri.business.service.meeting.dto.MeetingMyTodoDto;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingConfirmRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingReopenRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingRoundRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingTodoCompletionRequest;
import nuri.business.service.meeting.dto.MeetingSaveRequest;
import nuri.business.service.meeting.dto.MeetingSaveRequest.MeetingAgendaInput;
import nuri.business.service.meeting.dto.MeetingSaveRequest.MeetingTodoInput;
import nuri.business.service.meeting.dto.MeetingSummaryDto;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.context.SecurityContextImpl;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

/**
 * 회의록을 실제 PostgreSQL 에서 돌린다.
 *
 * <p>겹친 저장이 잠금 순서대로 갈리는지, 열람 판정과 자료를 같은 시점으로 읽는지, 계정 삭제와 서로 기다리다 멈추지 않는지, 첨부 판정의 SQL 이 참석자
 * 명단을 따르는지는 저장소를 대신하는 단위 시험이 보지 못한다.</p>
 */
@Tag("schema-validation")
@DisplayName("회의록의 동시성과 열람")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class MeetingIntegrationTest {

    private static final String[] MEMBER = {"MTG_READ", "MTG_CREATE", "MTG_UPDATE", "MTG_DELETE", "FILE_READ", "DEPT_JOB_READ", "DEPT_JOB_CREATE", "DEPT_JOB_DELETE"};
    private static final PageRequest PAGE = PageRequest.of(0, 20);

    @Autowired private MeetingService meetings;
    @Autowired private MeetingProgressService progress;
    @Autowired private DeptJobService deptJobs;
    @Autowired private UserRepository users;
    @Autowired private AttachmentReferenceResolver attachments;
    @Autowired private AttachmentAssignmentPolicy assignments;
    @Autowired private ApplicationEventPublisher publisher;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private String fixture;
    private String author;
    private String first;
    private String second;
    private String outsider;
    private Long sn;
    /** 시험이 만든 묶음과 그 안의 파일. */
    private final Map<Long, String> files = new HashMap<>();

    /** author 가 first·second 와 한 회의의 회의록을 적고 있다. 할 일은 first 가 맡았다. */
    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "MT" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        author = person("W");
        first = person("A");
        second = person("B");
        outsider = person("X");
        signIn(author, MEMBER);
        sn = meetings.createMeeting(draft(null, List.of(first, second), null, todo(null, "견적 받기", first, "20270110")));
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        String mine = "(SELECT mtg_sn FROM tb_mtg_info WHERE mtg_nm LIKE '" + fixture + "%')";
        for (String table : List.of("tb_mtg_chg_hstry", "tb_mtg_todo", "tb_mtg_agnd", "tb_mtg_atd", "tb_mtg_info")) {
            jdbc.update("DELETE FROM " + table + " WHERE mtg_sn IN " + mine);
        }
        jdbc.update("DELETE FROM tb_dept_task_info WHERE frst_rgtr_id LIKE ?", fixture.toLowerCase() + "%");
        if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id LIKE ?", fixture + "%");
        }
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id LIKE ?", fixture + "%");
        files.forEach((bundle, id) -> {
            jdbc.update("DELETE FROM tb_sys_job WHERE job_se_nm = 'FILE_DELETE' AND job_mng_no = ?", id);
            jdbc.update("DELETE FROM tb_file_detail WHERE atch_file_sn = ?", bundle);
        });
        jdbc.update("DELETE FROM tb_file_master WHERE frst_rgtr_id LIKE ?", fixture.toLowerCase() + "%");
    }

    @Test
    @DisplayName("작성자와 참석자만 보고, 참석자에서 빠지면 상세·목록·내 할 일에서 바로 사라진다")
    void onlyPeopleInTheMeetingSeeIt() {
        confirm();
        for (String party : List.of(author, first, second)) {
            signIn(party, MEMBER);
            assertThat(meetings.getMeeting(sn).mtgNm()).startsWith(fixture);
            assertThat(own(false)).containsExactly(sn);
        }
        signIn(outsider, MEMBER);
        assertThatThrownBy(() -> meetings.getMeeting(sn)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(own(false)).isEmpty();
        assertThatThrownBy(() -> own(true)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        signIn(outsider, "MTG_READ", "MTG_READ_ALL");
        assertThat(own(true)).containsExactly(sn);
        assertThat(own(false)).isEmpty();
        assertThat(meetings.getMeeting(sn).actions()).isEmpty();

        signIn(first, MEMBER);
        assertThat(meetings.getMyTodos(MeetingTodoFilter.OPEN, PAGE).getContent()).extracting(MeetingMyTodoDto::todoNm, MeetingMyTodoDto::ddlnYmd).containsExactly(tuple("견적 받기", "20270110"));
        reopen(1);
        signIn(author, MEMBER);
        meetings.updateMeeting(sn, draft(2, List.of(second), null, todo(todoSn(), "견적 받기", second, "20270110")));
        confirm();
        signIn(first, MEMBER);
        assertThat(meetings.getMyTodos(MeetingTodoFilter.ALL, PAGE)).isEmpty();
        assertThat(own(false)).isEmpty();
        assertThatThrownBy(() -> meetings.getMeeting(sn)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("상세·목록·내 할 일은 한 시점의 자료로 읽는다")
    void readsAtOnePointInTime() {
        List<Integer> levels = new ArrayList<>();
        SecurityContextHolder.setContext(new SecurityContextImpl(authentication(first, MEMBER)) {
            @Override
            public Authentication getAuthentication() {
                levels.add(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel());
                return super.getAuthentication();
            }
        });
        meetings.getMeeting(sn);
        meetings.getMeetings(false, MeetingFilter.ALL, fixture, PAGE);
        meetings.getMyTodos(MeetingTodoFilter.ALL, PAGE);
        // 판정과 자료를 따로 읽으면 방금 참석자에서 빠진 사람이 그 뒤에 고친 안건을 받는다.
        assertThat(levels).isNotEmpty().containsOnly(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    @Test
    @DisplayName("참석자와 안건이 있어야 확정하고, 확정하면 고치거나 지울 수 없으며, 다시 열면 확인이 모두 지워진다")
    void confirmationAndReopening() {
        Long empty = meetings.createMeeting(new MeetingSaveRequest(null, fixture + "빈 회의", "20270105", "0900", "1000", null, null, List.of(), List.of(), List.of()));
        assertThatThrownBy(() -> progress.confirm(empty, new MeetingConfirmRequest(0))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        meetings.deleteMeeting(empty, 0);
        assertThatThrownBy(() -> meetings.getMeeting(empty)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        confirm();
        assertThat(meetings.getMeeting(sn).actions()).containsExactly(Action.REOPEN, Action.MAKE_JOB);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(1, List.of(first), null))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        signIn(first, MEMBER);
        assertThat(meetings.getMeeting(sn).actions()).containsExactly(Action.ACKNOWLEDGE);
        progress.acknowledge(sn, new MeetingRoundRequest(1));
        progress.acknowledge(sn, new MeetingRoundRequest(1));
        assertThat(acknowledged()).containsExactly(first);
        assertThatThrownBy(() -> progress.reopen(sn, new MeetingReopenRequest(1, "참석자가 연다"))).as("참석자는 열지 못한다")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        reopen(1);
        assertThat(acknowledged()).isEmpty();
        signIn(author, MEMBER);
        assertThat(meetings.getMeeting(sn).actions()).as("한 번이라도 확정했으면 지울 수 없다").containsExactly(Action.EDIT, Action.CONFIRM);
        assertThatThrownBy(() -> meetings.deleteMeeting(sn, 2)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        confirm();
        signIn(first, MEMBER);
        assertThatThrownBy(() -> progress.acknowledge(sn, new MeetingRoundRequest(1))).as("앞 차수를 보던 화면")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(meetings.getMeeting(sn).changes()).extracting(MeetingDto.MeetingChangeDto::chgTypeCd, MeetingDto.MeetingChangeDto::cfmtnCycl, MeetingDto.MeetingChangeDto::chgRsn)
                .containsExactly(tuple("CFMTN", 2, null), tuple("REOPEN", 1, "금액 고침"), tuple("CFMTN", 1, null));
    }

    @Test
    @DisplayName("다시 여는 저장을 기다린 확인은 남지 않는다")
    void acknowledgementsDoNotOutliveTheRound() throws Exception {
        confirm();
        assertCode(whileFirstIsSaving("tb_mtg_info|tb_user_info", () -> reopen(1), () -> {
            signIn(first, MEMBER);
            progress.acknowledge(sn, new MeetingRoundRequest(1));
        }), CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(acknowledged()).isEmpty();
    }

    @Test
    @DisplayName("업무로 만들기를 겹쳐 눌러도 업무는 하나이고, 업무에는 논의 내용이 실리지 않는다")
    void oneTodoBecomesOneJob() throws Exception {
        confirm();
        assertCode(whileFirstIsSaving("tb_mtg_info|tb_user_info", this::makeJob, this::makeJob), CommonErrorCode.RESOURCE_IN_USE);
        var job = jdbc.queryForMap("SELECT * FROM tb_dept_task_info WHERE frst_rgtr_id = ?", author.toLowerCase());
        assertThat(job).containsEntry("dept_task_nm", "견적 받기").containsEntry("pic_id", first).containsEntry("ddln_ymd", "20270110");
        assertThat((String) job.get("dept_task_cn")).contains(fixture + "주간", "2027-01-05").doesNotContain("논의한 내용");

        signIn(first, MEMBER);
        assertThatThrownBy(() -> progress.completeTodo(sn, todoSn(), new MeetingTodoCompletionRequest(1, true))).as("업무에서 끝낸다")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThat(meetings.getMeeting(sn).todos().getFirst().job()).extracting(MeetingDto.MeetingTodoJob::present, MeetingDto.MeetingTodoJob::deptTaskSttsCd).containsExactly(true, "TODO");
        signIn(second, MEMBER);
        assertThat(meetings.getMeeting(sn).todos().getFirst().job()).as("볼 수 없는 업무는 있다는 사실만").isEqualTo(new MeetingDto.MeetingTodoJob(true, null, null));
    }

    @Test
    @DisplayName("업무로 만든 할 일은 다시 열어도 고치거나 뺄 수 없고, 업무를 지우면 다시 만들 수 있다")
    void linkedTodosStayUntilTheJobIsGone() {
        confirm();
        makeJob();
        reopen(1);
        signIn(author, MEMBER);
        Long linked = todoSn();
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(2, List.of(first, second), null, todo(linked, "견적 다시 받기", first, "20270110"))))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(2, List.of(first, second), null))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        meetings.updateMeeting(sn, draft(2, List.of(first, second), null, todo(null, "회의실 잡기", second, null), todo(linked, "견적 받기", first, "20270110")));
        assertThat(meetings.getMeeting(sn).todos()).extracting(MeetingDto.MeetingTodoDto::todoNm).containsExactly("회의실 잡기", "견적 받기");
        assertThat(todoOf("견적 받기").job().present()).isTrue();

        signIn(first, MEMBER);
        deptJobs.deleteDeptJob(jdbc.queryForObject("SELECT dept_task_sn FROM tb_mtg_todo WHERE mtg_todo_sn = ?", Long.class, linked), 0);
        assertThat(todoOf("견적 받기").job()).isEqualTo(new MeetingDto.MeetingTodoJob(false, null, null));
        confirm();
        Long again = progress.createDeptJob(sn, linked, new MeetingRoundRequest(2));
        assertThat(todoOf("견적 받기").job().deptTaskSn()).isEqualTo(again);
    }

    @Test
    @DisplayName("업무 등록 권한이 없는 작성자와 업무를 쓸 수 없는 담당자의 할 일은 업무가 되지 않는다")
    void jobsNeedBothPeopleToUseThem() {
        confirm();
        signIn(author, "MTG_READ", "MTG_UPDATE");
        assertThat(meetings.getMeeting(sn).actions()).containsExactly(Action.REOPEN);
        assertThatThrownBy(() -> progress.createDeptJob(sn, todoSn(), new MeetingRoundRequest(1))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", first);
        assertThatThrownBy(this::makeJob).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE).hasMessageContaining("담당자가");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_dept_task_info WHERE frst_rgtr_id = ?", Long.class, author.toLowerCase())).isZero();
    }

    @Test
    @DisplayName("끝냄은 맡은 사람만 적고, 끝낸 할 일은 업무로 만들 수 없다")
    void onlyTheAssigneeCompletesTheTodo() {
        assertThatThrownBy(() -> complete(first, true, 1)).as("작성 중").hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        confirm();
        assertThatThrownBy(() -> complete(second, true, 1)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThatThrownBy(() -> complete(outsider, true, 1)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        complete(first, true, 1);
        assertThat(meetings.getMyTodos(MeetingTodoFilter.DONE, PAGE)).hasSize(1);
        assertThat(meetings.getMyTodos(MeetingTodoFilter.OPEN, PAGE)).isEmpty();
        assertThatThrownBy(this::makeJob).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        complete(first, false, 1);
        assertThat(meetings.getMyTodos(MeetingTodoFilter.OPEN, PAGE)).hasSize(1);
    }

    @Test
    @DisplayName("참석자에는 회의록을 볼 수 있는 사람만 넣고, 할 일은 회의에 온 사람에게만 맡긴다")
    void peopleMustBeAbleToRead() {
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", outsider);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(0, List.of(first, outsider), null))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(0, List.of(second), null, todo(todoSn(), "견적 받기", first, null))))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(5, List.of(first), null))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(meetings.getMeeting(sn)).extracting(MeetingDto::version).as("거절된 저장은 아무것도 남기지 않는다").isEqualTo(0);
        assertThat(meetings.getMeeting(sn).attendees()).hasSize(2);
        meetings.updateMeeting(sn, draft(0, List.of(first, author), null, todo(null, "내가 할 일", author, null)));
        assertThat(meetings.getMeeting(sn).attendees()).as("작성자는 참석자 명단에 넣지 않는다").extracting(MeetingDto.MeetingAttendeeDto::esntlId).containsExactly(first);
        assertThat(meetings.getMeeting(sn).version()).isEqualTo(1);
    }

    @Test
    @DisplayName("계정을 지우면 회의록과 정한 일은 남고 사람만 비우며, 확인과 겹쳐도 서로 기다리다 멈추지 않는다")
    void meetingsOutliveAccounts() throws Exception {
        confirm();
        RuntimeException outcome = whileFirstIsSaving("tb_user_info", () -> delete(first), () -> {
            signIn(first, MEMBER);
            progress.acknowledge(sn, new MeetingRoundRequest(1));
        });
        assertThat(outcome).isInstanceOf(BusinessException.class);
        signIn(second, MEMBER);
        assertThat(meetings.getMeeting(sn).attendees()).extracting(MeetingDto.MeetingAttendeeDto::esntlId).containsExactly(second);
        assertThat(meetings.getMeeting(sn).todos().getFirst()).extracting(MeetingDto.MeetingTodoDto::todoNm, MeetingDto.MeetingTodoDto::picId).containsExactly("견적 받기", null);

        delete(author);
        signIn(second, MEMBER);
        MeetingDto left = meetings.getMeeting(sn);
        assertThat(left).extracting(MeetingDto::authorId, MeetingDto::authorNm).containsExactly(null, null);
        assertThat(left.changes()).extracting(MeetingDto.MeetingChangeDto::actorNm).containsOnlyNulls();
        assertThat(own(false)).containsExactly(sn);
    }

    @Test
    @DisplayName("계정이 쉬는 참석자는 기록으로 남길 수 있지만 새로 넣지 못하고, 볼 수 있는 참석자가 없으면 확정하지 못한다")
    void peopleWhoStoppedWorkingStayOnTheRecord() {
        confirm();
        makeJob();
        reopen(version());
        jdbc.update("UPDATE tb_user_info SET user_stts_cd = 'D' WHERE esntl_id IN (?, ?)", first, outsider);
        signIn(author, MEMBER);
        // first 가 맡은 할 일은 업무로 만들어 고칠 수 없다. 그래도 회의록은 고칠 수 있어야 한다.
        MeetingTodoInput kept = todo(todoSn(), "견적 받기", first, "20270110");
        meetings.updateMeeting(sn, draft(version(), List.of(first), null, kept));
        assertThat(meetings.getMeeting(sn).attendees()).extracting(MeetingDto.MeetingAttendeeDto::esntlId).containsExactly(first);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(version(), List.of(first, outsider), null, kept)))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(version(), List.of(first), null, kept, todo(null, "새 일", first, null)))).as("쉬는 참석자에게 새 일")
                .hasMessageContaining("할 일의 담당자로");
        assertThatThrownBy(this::confirm).hasMessageContaining("볼 수 있는 참석자가 없습니다");
        meetings.updateMeeting(sn, draft(version(), List.of(first, second), null, kept));
        confirm();
        assertThat(meetings.getMeeting(sn).cfmtnCycl()).isEqualTo(2);
    }

    @Test
    @DisplayName("부서 업무로 만든 할 일은 남은 일도 끝낸 일도 아닌 부서 업무로 나뉘고, 그 업무가 지워지면 남은 일로 돌아온다")
    void linkedTodosAreListedApart() {
        confirm();
        makeJob();
        assertThat(mineBy(MeetingTodoFilter.OPEN)).isEmpty();
        assertThat(mineBy(MeetingTodoFilter.DONE)).isEmpty();
        assertThat(mineBy(MeetingTodoFilter.JOB)).containsExactly("견적 받기");
        jdbc.update("DELETE FROM tb_dept_task_info WHERE dept_task_sn = (SELECT dept_task_sn FROM tb_mtg_todo WHERE mtg_todo_sn = ?)", todoSn());
        assertThat(mineBy(MeetingTodoFilter.JOB)).isEmpty();
        assertThat(mineBy(MeetingTodoFilter.OPEN)).containsExactly("견적 받기");
    }

    @Test
    @DisplayName("다른 화면이 첨부를 바꾼 뒤 옛 첨부로 저장하면 없는 첨부가 아니라 먼저 저장된 것으로 답한다")
    void staleSaveWithAReplacedFileIsAConflict() {
        signIn(author, MEMBER);
        Long old = bundle();
        meetings.updateMeeting(sn, draft(version(), List.of(first), old));
        Integer seen = version();
        meetings.updateMeeting(sn, draft(seen, List.of(first), bundle()));
        assertThat(exists(old)).as("바꾼 묶음은 지운다").isFalse();
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(seen, List.of(first), old))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
    }

    @Test
    @DisplayName("첨부는 작성자와 참석자만 열고, 다른 업무에 붙이거나 파일을 더할 수 없다")
    void attachmentsFollowTheAttendees() {
        Long bundle = bundle();
        signIn(author, MEMBER);
        meetings.updateMeeting(sn, draft(0, List.of(first), bundle));
        assertThat(attachments.frozen(bundle)).as("작성 중이어도 붙인 묶음에 파일을 더하지 못한다").isTrue();
        assertThatThrownBy(() -> assignments.assertAssignable(bundle)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> meetings.createMeeting(draft(null, List.of(second), bundle))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        Long foreign = bundle();
        jdbc.update("UPDATE tb_file_master SET frst_rgtr_id = ? WHERE atch_file_sn = ?", first.toLowerCase(), foreign);
        assertThatThrownBy(() -> meetings.updateMeeting(sn, draft(version(), List.of(first), foreign))).as("남이 올린 묶음")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);

        assertThat(grants(bundle, author, MEMBER)).containsExactly(true, false, true);
        assertThat(grants(bundle, first, MEMBER)).containsExactly(false, true, true);
        assertThat(grants(bundle, first, "FILE_READ")).as("조회 권한이 없으면 참석자도 열지 못한다").containsExactly(false, true, false);
        assertThat(grants(bundle, second, MEMBER)).as("참석자에서 빠진 사람").containsExactly(false, false, false);
        assertThat(grants(bundle, outsider, "FILE_READ", "FILE_READ_ALL", "MTG_READ", "MTG_READ_ALL")).containsExactly(false, false, false);
        signIn(outsider, "MTG_READ", "MTG_READ_ALL");
        assertThat(meetings.getMeeting(sn)).extracting(MeetingDto::attached, MeetingDto::atchFileSn).containsExactly(true, null);

        Long other = bundle();
        signIn(author, MEMBER);
        meetings.updateMeeting(sn, draft(version(), List.of(first), other));
        assertThat(exists(bundle)).as("바꾼 묶음은 지운다").isFalse();
        assertThat(deletionQueued(bundle)).as("저장소의 파일을 지우는 일을 맡긴다").isTrue();
        assertThat(deletionQueued(other)).isFalse();
        assertThat(attachments.exclusive(other)).isTrue();
        meetings.deleteMeeting(sn, version());
        assertThat(exists(other)).isFalse();
        assertThat(deletionQueued(other)).isTrue();
    }

    // ---- 도우미

    private String person(String role) {
        String id = fixture + role;
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', ?, 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, id.toLowerCase(), "시험 " + role);
        jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt)"
                + " VALUES (?, 'ROLE_USER', 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", id);
        return id;
    }

    private MeetingSaveRequest draft(Integer version, List<String> attendees, Long file, MeetingTodoInput... todos) {
        return new MeetingSaveRequest(version, fixture + "주간", "20270105", "1000", "1100", "회의실", file, attendees, List.of(new MeetingAgendaInput("일정", "논의한 내용")), List.of(todos));
    }

    private static MeetingTodoInput todo(Long sn, String name, String assignee, String due) {
        return new MeetingTodoInput(sn, name, assignee, due);
    }

    private Integer version() {
        return jdbc.queryForObject("SELECT version FROM tb_mtg_info WHERE mtg_sn = ?", Integer.class, sn);
    }

    private void confirm() {
        signIn(author, MEMBER);
        progress.confirm(sn, new MeetingConfirmRequest(meetings.getMeeting(sn).version()));
    }

    private void reopen(int version) {
        signIn(author, MEMBER);
        progress.reopen(sn, new MeetingReopenRequest(version, "금액 고침"));
    }

    private void makeJob() {
        signIn(author, MEMBER);
        progress.createDeptJob(sn, todoSn(), new MeetingRoundRequest(1));
    }

    private void complete(String who, boolean done, int round) {
        signIn(who, MEMBER);
        progress.completeTodo(sn, todoSn(), new MeetingTodoCompletionRequest(round, done));
    }

    private Long todoSn() {
        return jdbc.queryForObject("SELECT mtg_todo_sn FROM tb_mtg_todo WHERE mtg_sn = ? AND todo_nm = '견적 받기'", Long.class, sn);
    }

    private MeetingDto.MeetingTodoDto todoOf(String name) {
        return meetings.getMeeting(sn).todos().stream().filter(todo -> todo.todoNm().equals(name)).findFirst().orElseThrow();
    }

    private List<String> acknowledged() {
        return jdbc.queryForList("SELECT user_insd_idntfr FROM tb_mtg_atd WHERE mtg_sn = ? AND idnty_dt IS NOT NULL", String.class, sn);
    }

    private List<Long> own(boolean everyone) {
        return meetings.getMeetings(everyone, MeetingFilter.ALL, fixture, PAGE).getContent().stream().map(MeetingSummaryDto::mtgSn).toList();
    }

    /** 계정 삭제가 하는 순서대로 사람을 먼저 잠그고, 기능들이 정리한 뒤 행을 지운다. */
    private void delete(String esntlId) {
        inTransaction(() -> {
            users.lockForDeletion(esntlId);
            jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", esntlId);
            publisher.publishEvent(new UserDeletionEvent(List.of(esntlId)));
            assertThat(jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", esntlId)).isOne();
        });
    }

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }

    private List<String> mineBy(MeetingTodoFilter state) {
        signIn(first, MEMBER);
        return meetings.getMyTodos(state, PAGE).getContent().stream().map(MeetingMyTodoDto::todoNm).toList();
    }

    private boolean exists(Long bundle) {
        return Integer.valueOf(1).equals(jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE atch_file_sn = ?", Integer.class, bundle));
    }

    private boolean deletionQueued(Long bundle) {
        return Integer.valueOf(1).equals(jdbc.queryForObject("SELECT count(*) FROM tb_sys_job WHERE job_se_nm = 'FILE_DELETE' AND job_mng_no = ?", Integer.class, files.get(bundle)));
    }

    /** 파일 하나가 든 묶음. */
    private Long bundle() {
        Long bundle = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_file_master (use_yn) VALUES ('Y')", "atch_file_sn");
        jdbc.update("UPDATE tb_file_master SET frst_rgtr_id = ? WHERE atch_file_sn = ?", author.toLowerCase(), bundle);
        files.put(bundle, VendorTestSql.insertTextKey(jdbc, "INSERT INTO tb_file_detail (atch_file_sn, atch_file_seq, file_sz, strg_file_nm, orgnl_file_nm, file_strg_path, file_estn)"
                + " VALUES (?, 1, 10, ?, '메모.txt', 'general/meeting-it', 'txt')", "file_detail_id", bundle, "meeting-it-" + bundle + ".txt"));
        return bundle;
    }

    /** 소유자인가, 열람 전용 당사자인가, 본문을 읽을 권한까지 있는가. */
    private List<Boolean> grants(Long bundle, String who, String... permissions) {
        signIn(who, permissions);
        var grants = attachments.resolve(bundle, who.toLowerCase(), who);
        assertThat(grants.personalReference()).isTrue();
        assertThat(grants.sharedGrant()).isFalse();
        return List.of(grants.personalOwnerGrant(), grants.personalReaderGrant(), !grants.bodyReadDenied());
    }

    private static void assertCode(RuntimeException outcome, CommonErrorCode code) {
        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }

    /** 앞 작업이 행을 쥔 채 멈춘 동안 뒤 작업을 시작해, 그 표의 행을 기다리는 것을 확인한 뒤 앞 작업을 커밋한다. 뒤 작업의 예외를 돌려준다. */
    private RuntimeException whileFirstIsSaving(String tables, Runnable first, Runnable second) throws Exception {
        CountDownLatch saved = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holder = new AtomicInteger();
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> inTransaction(() -> {
                holder.set(VendorTestSql.sessionId(jdbc));
                first.run();
                saved.countDown();
                await(release);
            })));
            if (!saved.await(15, TimeUnit.SECONDS)) {
                release.countDown();
                throw new AssertionError("먼저 시작한 저장이 끝나지 않았다", holding.get(20, TimeUnit.SECONDS));
            }
            Future<RuntimeException> waiting = executor.submit(() -> outcomeOf(second));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (Stream.of(tables.split("\\|")).noneMatch(table -> VendorTestSql.waitsOn(jdbc, "%", holder.get(), table))) {
                if (waiting.isDone()) {
                    throw new AssertionError(tables + " 행을 기다리지 않고 끝났다", waiting.get());
                }
                assertThat(System.nanoTime()).as(tables + " 행을 기다리는 세션이 보이지 않는다").isLessThan(deadline);
                Thread.sleep(20);
            }
            release.countDown();
            assertThat(holding.get(20, TimeUnit.SECONDS)).as("먼저 시작한 저장은 커밋한다").isNull();
            return waiting.get(20, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS)).as("행을 지우기 전에 두 작업이 끝난다").isTrue();
        }
    }

    private static RuntimeException outcomeOf(Runnable work) {
        try {
            work.run();
            return null;
        } catch (RuntimeException outcome) {
            return outcome;
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(20, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    private static Authentication authentication(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        return new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities());
    }

    private static void signIn(String esntlId, String... permissions) {
        SecurityContextHolder.getContext().setAuthentication(authentication(esntlId, permissions));
    }
}
