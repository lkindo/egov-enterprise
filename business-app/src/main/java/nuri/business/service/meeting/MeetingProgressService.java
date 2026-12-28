package nuri.business.service.meeting;

import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import nuri.business.domain.meeting.Meeting;
import nuri.business.domain.meeting.MeetingAgendaRepository;
import nuri.business.domain.meeting.MeetingAttendeeId;
import nuri.business.domain.meeting.MeetingAttendeeRepository;
import nuri.business.domain.meeting.MeetingChange;
import nuri.business.domain.meeting.MeetingChangeRepository;
import nuri.business.domain.meeting.MeetingRepository;
import nuri.business.domain.meeting.MeetingTodo;
import nuri.business.domain.meeting.MeetingTodoRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingConfirmRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingReopenRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingRoundRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingTodoCompletionRequest;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 회의록의 확정과 다시 열기, 확정한 회의록에 남기는 확인·끝냄, 할 일을 부서 업무로 만들기(ADR-0087).
 *
 * <p>확인·끝냄·업무로 만들기는 버전 대신 화면이 본 확정 차수를 견주고 버전을 올리지 않는다. 여러 참석자가 함께 눌러도 서로 밀어내지 않는다.</p>
 */
@Service
@Transactional(readOnly = true)
public class MeetingProgressService {

    private static final String JOB_READ = "DEPT_JOB_READ";

    private final MeetingRepository meetings;
    private final MeetingAttendeeRepository attendees;
    private final MeetingAgendaRepository agendas;
    private final MeetingTodoRepository todos;
    private final MeetingChangeRepository changes;
    private final UserRepository users;
    private final DeptJobService deptJobs;
    private final MeetingAccess access;

    public MeetingProgressService(MeetingRepository meetings, MeetingAttendeeRepository attendees, MeetingAgendaRepository agendas,
                                  MeetingTodoRepository todos, MeetingChangeRepository changes, UserRepository users, DeptJobService deptJobs,
                                  ApplicationEventPublisher eventPublisher) {
        this.meetings = meetings;
        this.attendees = attendees;
        this.agendas = agendas;
        this.todos = todos;
        this.changes = changes;
        this.users = users;
        this.deptJobs = deptJobs;
        this.access = new MeetingAccess(meetings, users, eventPublisher);
    }

    @Transactional
    public void confirm(Long mtgSn, MeetingConfirmRequest input) {
        String me = access.mine(mtgSn).userInsdIdntfr();
        LockedUsers locked = lockEveryone(mtgSn, me);
        Meeting meeting = access.lockMine(mtgSn);
        EntityVersions.assertCurrent(input.version(), meeting.getVersion());
        if (!meeting.draft()) {
            throw MeetingAccess.conflict("이미 확정한 회의록입니다.");
        }
        List<String> people = attendees.findEsntlIds(mtgSn);
        if (people.isEmpty() || agendas.countByMtgSn(mtgSn) == 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "참석자와 안건을 하나 이상 적어야 확정할 수 있습니다.");
        }
        if (!access.anyoneReads(people, locked)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "지금 회의록을 볼 수 있는 참석자가 없습니다. 참석자를 더한 뒤 확정해 주세요.");
        }
        meeting.confirm(ServiceTime.now());
        changes.save(MeetingChange.of(meeting, MeetingChange.Type.CFMTN, me, null));
        Set<String> assigned = new HashSet<>(todos.findAssignees(mtgSn));
        access.tell(MeetingNotificationTopics.TODO, assigned, locked, "회의에서 맡은 할 일이 있습니다", "회의록이 확정되었습니다. 맡은 할 일과 기한을 확인해 주세요.", mtgSn);
        access.tell(MeetingNotificationTopics.CONFIRMED, people.stream().filter(id -> !assigned.contains(id)).toList(), locked,
                "참석한 회의의 회의록이 확정되었습니다", "내용을 읽고 확인을 눌러 주세요.", mtgSn);
    }

    @Transactional
    public void reopen(Long mtgSn, MeetingReopenRequest input) {
        String me = access.mine(mtgSn).userInsdIdntfr();
        LockedUsers locked = lockEveryone(mtgSn, me);
        Meeting meeting = access.lockMine(mtgSn);
        EntityVersions.assertCurrent(input.version(), meeting.getVersion());
        if (meeting.draft()) {
            throw MeetingAccess.conflict("작성 중인 회의록입니다.");
        }
        List<String> people = attendees.findEsntlIds(mtgSn);
        changes.save(MeetingChange.of(meeting, MeetingChange.Type.REOPEN, me, input.chgRsn().strip()));
        meeting.reopen();
        meetings.flush();
        attendees.forgetAcknowledgements(mtgSn, SecurityUtil.getCurrentLoginId().orElse("SYSTEM"), ServiceTime.now());
        access.tell(MeetingNotificationTopics.REOPENED, people, locked, "참석한 회의의 회의록이 다시 열렸습니다", "고친 뒤 다시 확정하면 알려 드립니다.", mtgSn);
    }

    /** 참석자가 읽었음을 남긴다. 처음 누른 때를 남기고 다시 눌러도 그대로다. */
    @Transactional
    public void acknowledge(Long mtgSn, MeetingRoundRequest input) {
        String me = MeetingAccess.currentUser();
        access.assertParty(mtgSn, me);
        access.lock(List.of(), me);
        Meeting meeting = access.lockMeeting(mtgSn);
        var attendee = attendees.findById(new MeetingAttendeeId(mtgSn, me)).orElseThrow(MeetingAccess::missing);
        MeetingAccess.assertRound(meeting, input.cfmtnCycl());
        attendee.acknowledge(ServiceTime.now());
    }

    /** 맡은 사람이 할 일을 끝냈다고 적거나 되돌린다. 업무로 만든 할 일은 그 업무에서 끝낸다. */
    @Transactional
    public void completeTodo(Long mtgSn, Long mtgTodoSn, MeetingTodoCompletionRequest input) {
        String me = MeetingAccess.currentUser();
        access.assertParty(mtgSn, me);
        access.lock(List.of(), me);
        Meeting meeting = access.lockMeeting(mtgSn);
        access.assertParty(mtgSn, me);
        MeetingTodo todo = todoOf(mtgSn, mtgTodoSn);
        MeetingAccess.assertRound(meeting, input.cfmtnCycl());
        if (!me.equals(todo.getPicId())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
        if (jobPresent(todo)) {
            throw MeetingAccess.conflict("업무로 만든 할 일입니다. 부서 업무에서 완료해 주세요.");
        }
        LocalDateTime now = ServiceTime.now();
        if (!Boolean.TRUE.equals(input.done())) {
            todo.resume();
        } else if (todo.getCmptnDt() == null) {
            todo.finish(now);
        }
    }

    /**
     * 할 일 하나를 부서 업무로 만든다. 부서 업무는 회의에 오지 않은 사람에게도 보이므로 논의 내용은 옮기지 않는다. 업무 등록 API 가 보는 권한을 여기서
     * 직접 본다 — 서비스를 바로 부르면 그 확인을 지나친다.
     */
    @Transactional
    public Long createDeptJob(Long mtgSn, Long mtgTodoSn, MeetingRoundRequest input) {
        SecurityUtil.assertPermission("DEPT_JOB_CREATE");
        String me = access.mine(mtgSn).userInsdIdntfr();
        LockedUsers locked = lockEveryone(mtgSn, me);
        Meeting meeting = access.lockMine(mtgSn);
        MeetingAccess.assertRound(meeting, input.cfmtnCycl());
        MeetingTodo todo = todoOf(mtgSn, mtgTodoSn);
        if (jobPresent(todo)) {
            throw MeetingAccess.conflict("이미 업무로 만든 할 일입니다.");
        }
        if (todo.getCmptnDt() != null) {
            throw MeetingAccess.conflict("이미 끝낸 할 일입니다.");
        }
        String assignee = todo.getPicId();
        if (assignee == null || !locked.isActive(assignee) || !users.findActiveEsntlIdsHoldingPermissionAmong(JOB_READ, List.of(assignee)).contains(assignee)) {
            throw MeetingAccess.conflict("담당자가 부서 업무를 쓸 수 없는 사람입니다. 회의록을 다시 열어 담당자를 바꿔 주세요.");
        }
        Long deptTaskSn = deptJobs.createDeptJob(DeptJobDto.builder().deptTaskNm(todo.getTodoNm()).deptTaskCn(originOf(meeting)).picId(assignee)
                .ddlnYmd(Objects.requireNonNullElse(todo.getDdlnYmd(), "")).build());
        todo.linkTo(deptTaskSn);
        return deptTaskSn;
    }

    private LockedUsers lockEveryone(Long mtgSn, String me) {
        Set<String> people = new HashSet<>(attendees.findEsntlIds(mtgSn));
        people.addAll(todos.findAssignees(mtgSn));
        return access.lock(people, me);
    }

    private MeetingTodo todoOf(Long mtgSn, Long mtgTodoSn) {
        return todos.findByMtgTodoSnAndMtgSn(Objects.requireNonNull(mtgTodoSn), mtgSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "할 일을 찾을 수 없습니다."));
    }

    private boolean jobPresent(MeetingTodo todo) {
        return todo.getDeptTaskSn() != null && MeetingJobs.of(deptJobs, List.of(todo.getDeptTaskSn())).present(todo.getDeptTaskSn());
    }

    private static String originOf(Meeting meeting) {
        String ymd = meeting.getMtgYmd();
        return "회의 ‘" + meeting.getMtgNm() + "’(" + ymd.substring(0, 4) + "-" + ymd.substring(4, 6) + "-" + ymd.substring(6) + ")에서 정한 일입니다.";
    }
}
