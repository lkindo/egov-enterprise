package nuri.business.service.meeting;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Supplier;
import nuri.business.domain.meeting.Meeting;
import nuri.business.domain.meeting.MeetingAgenda;
import nuri.business.domain.meeting.MeetingAgendaRepository;
import nuri.business.domain.meeting.MeetingAttendee;
import nuri.business.domain.meeting.MeetingAttendeeRepository;
import nuri.business.domain.meeting.MeetingChangeRepository;
import nuri.business.domain.meeting.MeetingRepository;
import nuri.business.domain.meeting.MeetingTodo;
import nuri.business.domain.meeting.MeetingTodoRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.meeting.dto.MeetingDto;
import nuri.business.service.meeting.dto.MeetingDto.Action;
import nuri.business.service.meeting.dto.MeetingMyTodoDto;
import nuri.business.service.meeting.dto.MeetingSaveRequest;
import nuri.business.service.meeting.dto.MeetingSummaryDto;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 회의록 읽기와 저장(ADR-0087). 작성자와 참석자만 본다.
 *
 * <p>조회는 볼 수 있는지의 판정과 자료를 같은 시점으로 읽는다. 따로 읽으면 방금 참석자에서 빠진 사람이 그 뒤에 고친 안건을 받는다. 쓰기는 회의 행을
 * 기다린 뒤 방금 끝난 저장을 보아야 하므로 READ COMMITTED 다.</p>
 */
@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class MeetingService {

    private static final Sort NEWEST = Sort.by(Sort.Direction.DESC, "mtgYmd", "mtgBgngHm", "mtgSn");

    private final MeetingRepository meetings;
    private final MeetingAttendeeRepository attendees;
    private final MeetingAgendaRepository agendas;
    private final MeetingTodoRepository todos;
    private final MeetingChangeRepository changes;
    private final UserRepository users;
    private final DeptJobService deptJobs;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final MeetingAccess access;

    public MeetingService(MeetingRepository meetings, MeetingAttendeeRepository attendees, MeetingAgendaRepository agendas, MeetingTodoRepository todos,
                          MeetingChangeRepository changes, UserRepository users, DeptJobService deptJobs, AttachmentAssignmentPolicy attachmentAssignmentPolicy,
                          ApplicationEventPublisher eventPublisher) {
        this.meetings = meetings;
        this.attendees = attendees;
        this.agendas = agendas;
        this.todos = todos;
        this.changes = changes;
        this.users = users;
        this.deptJobs = deptJobs;
        this.attachmentAssignmentPolicy = attachmentAssignmentPolicy;
        this.access = new MeetingAccess(meetings, users, eventPublisher);
    }

    /** @param everyone 내가 가지 않은 회의까지. 전체 조회 권한이 있어야 한다 */
    public Page<MeetingSummaryDto> getMeetings(boolean everyone, MeetingFilter status, String keyword, Pageable pageable) {
        if (everyone) {
            SecurityUtil.assertPermission("MTG_READ_ALL");
        }
        String me = MeetingAccess.currentUser();
        Page<MeetingRepository.Row> page = meetings.search(everyone, me, status.code(), likePattern(keyword),
                PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), NEWEST));
        List<Long> mtgSns = page.getContent().stream().map(MeetingRepository.Row::mtgSn).toList();
        Map<Long, MeetingAttendeeRepository.Tally> tallies = new HashMap<>();
        if (!mtgSns.isEmpty()) {
            attendees.tally(mtgSns).forEach(tally -> tallies.put(tally.mtgSn(), tally));
        }
        return page.map(row -> MeetingSummaryDto.of(row, me, tallies.get(row.mtgSn())));
    }

    /** 확정한 회의록에서 내가 맡은 할 일. 기한이 이른 것부터 보인다. */
    public Page<MeetingMyTodoDto> getMyTodos(MeetingTodoFilter state, Pageable pageable) {
        Page<MeetingTodoRepository.MyLine> found = todos.findMine(MeetingAccess.currentUser(), state.name(), PageRequest.of(pageable.getPageNumber(), pageable.getPageSize()));
        MeetingJobs jobs = MeetingJobs.of(deptJobs, found.map(MeetingTodoRepository.MyLine::deptTaskSn).toList());
        return found.map(line -> new MeetingMyTodoDto(line.mtgTodoSn(), line.todoNm(), line.ddlnYmd(), line.cmptnDt(), jobs.describe(line.deptTaskSn()),
                line.mtgSn(), line.mtgNm(), line.mtgYmd(), line.cfmtnCycl()));
    }

    public MeetingDto getMeeting(Long mtgSn) {
        String me = MeetingAccess.currentUser();
        boolean party = meetings.isParty(Objects.requireNonNull(mtgSn), me);
        if (!party && !SecurityUtil.hasPermission("MTG_READ_ALL")) {
            throw MeetingAccess.missing();
        }
        Meeting meeting = meetings.findById(mtgSn).orElseThrow(MeetingAccess::missing);
        List<MeetingAttendeeRepository.Line> people = attendees.findLines(mtgSn);
        List<MeetingAgenda> agendaRows = agendas.findByMtgSnOrderBySortSeqAsc(mtgSn);
        List<MeetingTodoRepository.Line> todoLines = todos.findLines(mtgSn);
        MeetingJobs jobs = MeetingJobs.of(deptJobs, todoLines.stream().map(MeetingTodoRepository.Line::deptTaskSn).filter(Objects::nonNull).toList());
        String author = meeting.getUserInsdIdntfr();
        return new MeetingDto(mtgSn, meeting.getVersion(), meeting.getMtgNm(), meeting.getMtgYmd(), meeting.getMtgBgngHm(), meeting.getMtgEndHm(),
                meeting.getMtgPlcNm(), party ? meeting.getAtchFileSn() : null, meeting.getAtchFileSn() != null, meeting.getMtgSttsCd(),
                meeting.getCfmtnCycl(), meeting.getCfmtnDt(), author, author == null ? null : users.findByEsntlId(author).map(User::getUserNm).orElse(null),
                people.stream().map(line -> new MeetingDto.MeetingAttendeeDto(line.esntlId(), line.userNm(), line.ognzNm(), line.idntyDt())).toList(),
                agendaRows.stream().map(row -> new MeetingDto.MeetingAgendaDto(row.getAgndNm(), row.getAgndCn())).toList(),
                todoLines.stream().map(line -> new MeetingDto.MeetingTodoDto(line.mtgTodoSn(), line.todoNm(), line.picId(), line.picNm(), line.ddlnYmd(), line.cmptnDt(),
                        party && me.equals(line.picId()), jobs.describe(line.deptTaskSn()))).toList(),
                changes.findLines(mtgSn).stream().map(line -> new MeetingDto.MeetingChangeDto(line.chgTypeCd(), line.cfmtnCycl(), line.actorNm(), line.chgRsn(), line.crtDt())).toList(),
                actionsOf(meeting, me, people));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Long createMeeting(MeetingSaveRequest input) {
        String me = MeetingAccess.currentUser();
        Long file = input.atchFileSn();
        Meeting.Basics basics = basicsOf(input, file);
        Set<String> chosen = attendeesOf(input, me);
        LockedUsers locked = lockFilesAndPeople(null, file, () -> access.lock(chosen, me));
        access.assertAttendable(chosen, locked);
        Meeting meeting = meetings.saveAndFlush(Meeting.start(me, basics));
        Long mtgSn = meeting.getMtgSn();
        writeAttendees(mtgSn, chosen);
        writeAgendas(mtgSn, input.agendas());
        access.assertAssignable(writeTodos(mtgSn, input.todos(), chosen, me), locked);
        return mtgSn;
    }

    /** 작성 중인 내 회의록을 고친다. 참석자·안건·할 일은 보낸 목록으로 맞춘다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void updateMeeting(Long mtgSn, MeetingSaveRequest input) {
        Long file = input.atchFileSn();
        Meeting.Basics basics = basicsOf(input, file);
        String me = MeetingAccess.currentUser();
        Set<String> chosen = attendeesOf(input, me);
        discardingFile(() -> {
            Long previous = access.mine(mtgSn).atchFileSn();
            return Objects.equals(previous, file) ? null : previous;
        }, () -> {
            // 첨부를 보기 전에 버전부터 견준다. 다른 화면이 첨부를 바꾼 뒤면 옛 묶음이 지워져 없는 첨부로 보인다.
            MeetingRepository.Reference read = access.mine(mtgSn);
            EntityVersions.assertCurrent(input.version(), read.version());
            Long previous = read.atchFileSn();
            LockedUsers locked = lockFilesAndPeople(previous, file, () -> access.lock(chosen, me));
            Meeting meeting = openDraft(mtgSn, input.version());
            if (!Objects.equals(previous, meeting.getAtchFileSn())) {
                throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, EntityVersions.STALE_VERSION_MESSAGE);
            }
            // 이미 적힌 참석자는 계정이 쉬거나 권한을 잃어도 기록으로 남길 수 있다. 새로 넣는 사람만 본다.
            List<String> present = attendees.findEsntlIds(mtgSn);
            access.assertAttendable(chosen.stream().filter(id -> !present.contains(id)).toList(), locked);
            meeting.edit(basics);
            meetings.touch(meeting);
            writeAttendees(mtgSn, chosen);
            writeAgendas(mtgSn, input.agendas());
            access.assertAssignable(writeTodos(mtgSn, input.todos(), chosen, me), locked);
            meetings.flush();
            if (previous != null && !previous.equals(file)) {
                attachmentAssignmentPolicy.releaseIfUnreferenced(previous);
            }
        });
    }

    /** 한 번도 확정하지 않은 내 회의록을 지운다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void deleteMeeting(Long mtgSn, Integer version) {
        discardingFile(() -> access.mine(mtgSn).atchFileSn(), () -> {
            Long file = access.mine(mtgSn).atchFileSn();
            lockFilesAndPeople(file, null, () -> access.lock(List.of(), MeetingAccess.currentUser()));
            Meeting meeting = openDraft(mtgSn, version);
            if (meeting.getCfmtnCycl() > 0) {
                throw MeetingAccess.conflict("한 번이라도 확정한 회의록은 지울 수 없습니다.");
            }
            attendees.removeAll(mtgSn);
            agendas.removeAll(mtgSn);
            todos.removeAll(mtgSn);
            Long attached = meeting.getAtchFileSn();
            meetings.delete(meeting);
            meetings.flush();
            if (attached != null) {
                attachmentAssignmentPolicy.releaseIfUnreferenced(attached);
            }
        });
    }

    private void discardingFile(Supplier<Long> released, Runnable action) {
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(released, action);
            return;
        }
        action.run();
    }

    private Meeting openDraft(Long mtgSn, Integer version) {
        Meeting meeting = access.lockMine(mtgSn);
        EntityVersions.assertCurrent(version, meeting.getVersion());
        if (!meeting.draft()) {
            throw MeetingAccess.conflict("확정한 회의록은 고칠 수 없습니다. 고치려면 먼저 다시 열어 주세요.");
        }
        return meeting;
    }

    /** 첨부 묶음을 사용자 행보다 먼저 잠그고, 붙일 묶음은 잠근 행으로 다시 본다. 회의록의 묶음은 그 회의록만 쓴다. */
    private LockedUsers lockFilesAndPeople(Long previous, Long next, Supplier<LockedUsers> lockPeople) {
        boolean attached = next != null && !next.equals(previous);
        if (attached) {
            attachmentAssignmentPolicy.assertAssignable(next);
        }
        if (!Objects.equals(previous, next)) {
            attachmentAssignmentPolicy.lockMastersInOrder(previous, next);
        }
        LockedUsers locked = lockPeople.get();
        if (attached) {
            attachmentAssignmentPolicy.assertLockedAssignable(next);
            attachmentAssignmentPolicy.assertLockedUnused(next);
        }
        return locked;
    }

    private void writeAttendees(Long mtgSn, Set<String> chosen) {
        List<String> before = attendees.findEsntlIds(mtgSn);
        List<String> removed = before.stream().filter(id -> !chosen.contains(id)).toList();
        if (!removed.isEmpty()) {
            attendees.removeFrom(mtgSn, removed);
        }
        attendees.saveAll(chosen.stream().filter(id -> !before.contains(id)).map(id -> MeetingAttendee.of(mtgSn, id)).toList());
    }

    private void writeAgendas(Long mtgSn, List<MeetingSaveRequest.MeetingAgendaInput> wanted) {
        List<MeetingAgenda> before = agendas.findByMtgSnOrderBySortSeqAsc(mtgSn);
        List<MeetingAgenda> added = new ArrayList<>();
        for (int index = 0; index < wanted.size(); index++) {
            String name = wanted.get(index).agndNm().strip();
            String content = blankToNull(wanted.get(index).agndCn());
            if (index < before.size()) {
                before.get(index).write(name, content);
            } else {
                added.add(MeetingAgenda.of(mtgSn, index + 1, name, content));
            }
        }
        agendas.saveAll(added);
        if (before.size() > wanted.size()) {
            agendas.deleteAll(before.subList(wanted.size(), before.size()));
        }
    }

    /**
     * 할 일을 보낸 목록으로 맞춘다. 업무로 만든 할 일은 그 업무가 있는 동안 고치거나 빼지 못한다.
     *
     * @return 새로 일을 맡은 사람. 작성자는 뺀다
     */
    private Set<String> writeTodos(Long mtgSn, List<MeetingSaveRequest.MeetingTodoInput> wanted, Set<String> chosen, String author) {
        Map<Long, MeetingTodo> before = new HashMap<>();
        todos.findByMtgSnOrderBySortSeqAsc(mtgSn).forEach(todo -> before.put(todo.getMtgTodoSn(), todo));
        MeetingJobs jobs = MeetingJobs.of(deptJobs, before.values().stream().map(MeetingTodo::getDeptTaskSn).filter(Objects::nonNull).toList());
        List<MeetingTodo> added = new ArrayList<>();
        Set<String> assigned = new HashSet<>();
        for (int index = 0; index < wanted.size(); index++) {
            MeetingSaveRequest.MeetingTodoInput todo = wanted.get(index);
            String field = "todos[" + index + "].";
            String name = todo.todoNm().strip();
            String assignee = blankToNull(todo.picId());
            String due = blankToNull(todo.ddlnYmd());
            MeetingTodo kept = todo.mtgTodoSn() == null ? null : before.remove(todo.mtgTodoSn());
            if (todo.mtgTodoSn() != null && kept == null) {
                throw MeetingAccess.invalid(field + "todoNm", "이 회의록에 없는 할 일입니다. 화면을 새로 고친 뒤 다시 저장해 주세요.");
            }
            boolean unchanged = kept != null && kept.says(name, assignee, due);
            if (kept != null && !unchanged && jobs.present(kept.getDeptTaskSn())) {
                throw MeetingAccess.invalid(field + "todoNm", "업무로 만든 할 일은 고칠 수 없습니다. 부서 업무에서 고쳐 주세요.");
            }
            if (assignee == null && !unchanged) {
                throw MeetingAccess.invalid(field + "picId", "할 일의 담당자를 골라 주세요.");
            }
            if (assignee != null && !assignee.equals(author) && !chosen.contains(assignee)) {
                throw MeetingAccess.invalid(field + "picId", "할 일은 작성자나 참석자에게만 맡길 수 있습니다.");
            }
            if (assignee != null && !assignee.equals(author) && (kept == null || !assignee.equals(kept.getPicId()))) {
                assigned.add(assignee);
            }
            if (kept == null) {
                added.add(MeetingTodo.of(mtgSn, index + 1, name, assignee, due));
            } else {
                kept.moveTo(index + 1);
                if (!unchanged) {
                    kept.rewrite(name, assignee, due);
                }
            }
        }
        if (before.values().stream().anyMatch(todo -> jobs.present(todo.getDeptTaskSn()))) {
            throw MeetingAccess.conflict("업무로 만든 할 일은 뺄 수 없습니다. 필요 없으면 부서 업무를 먼저 지워 주세요.");
        }
        todos.deleteAll(before.values());
        todos.saveAll(added);
        return assigned;
    }

    private static Set<String> attendeesOf(MeetingSaveRequest input, String author) {
        Set<String> chosen = new HashSet<>(input.attendeeIds());
        chosen.remove(author);
        return chosen;
    }

    private static Meeting.Basics basicsOf(MeetingSaveRequest input, Long file) {
        if (input.mtgEndHm().compareTo(input.mtgBgngHm()) <= 0) {
            throw MeetingAccess.invalid("mtgEndHm", "종료 시각은 시작 시각보다 늦어야 합니다.");
        }
        return new Meeting.Basics(input.mtgNm().strip(), input.mtgYmd(), input.mtgBgngHm(), input.mtgEndHm(), blankToNull(input.mtgPlcNm()), file);
    }

    /** 화면에 보일 단추. 저장할 때 같은 조건을 다시 본다. */
    private static List<Action> actionsOf(Meeting meeting, String me, List<MeetingAttendeeRepository.Line> people) {
        List<Action> actions = new ArrayList<>();
        boolean author = me.equals(meeting.getUserInsdIdntfr());
        boolean writes = author && SecurityUtil.hasPermission("MTG_UPDATE");
        if (writes && meeting.draft()) {
            actions.add(Action.EDIT);
            actions.add(Action.CONFIRM);
        }
        if (author && meeting.draft() && meeting.getCfmtnCycl() == 0 && SecurityUtil.hasPermission("MTG_DELETE")) {
            actions.add(Action.DELETE);
        }
        if (writes && !meeting.draft()) {
            actions.add(Action.REOPEN);
            if (SecurityUtil.hasPermission("DEPT_JOB_CREATE")) {
                actions.add(Action.MAKE_JOB);
            }
        }
        if (!meeting.draft() && people.stream().anyMatch(line -> line.esntlId().equals(me) && line.idntyDt() == null)) {
            actions.add(Action.ACKNOWLEDGE);
        }
        return actions;
    }

    private static String likePattern(String keyword) {
        String text = keyword == null ? "" : keyword.strip().toLowerCase(Locale.ROOT);
        return text.isEmpty() ? null : "%" + text.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }

    private static String blankToNull(String value) {
        return StringUtils.hasText(value) ? value.strip() : null;
    }
}
