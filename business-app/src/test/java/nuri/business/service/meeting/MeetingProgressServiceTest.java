package nuri.business.service.meeting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.verify;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import nuri.business.domain.meeting.Meeting;
import nuri.business.domain.meeting.MeetingAgendaRepository;
import nuri.business.domain.meeting.MeetingAttendee;
import nuri.business.domain.meeting.MeetingAttendeeId;
import nuri.business.domain.meeting.MeetingAttendeeRepository;
import nuri.business.domain.meeting.MeetingChange;
import nuri.business.domain.meeting.MeetingChangeRepository;
import nuri.business.domain.meeting.MeetingRepository;
import nuri.business.domain.meeting.MeetingTodo;
import nuri.business.domain.meeting.MeetingTodoRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingConfirmRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingReopenRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingRoundRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingTodoCompletionRequest;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.MockedStatic;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.test.util.ReflectionTestUtils;

class MeetingProgressServiceTest {

    private static final long MTG_SN = 50L;
    private static final long TODO_SN = 70L;

    private final MeetingRepository meetings = mock(MeetingRepository.class);
    private final MeetingAttendeeRepository attendees = mock(MeetingAttendeeRepository.class);
    private final MeetingAgendaRepository agendas = mock(MeetingAgendaRepository.class);
    private final MeetingTodoRepository todos = mock(MeetingTodoRepository.class);
    private final MeetingChangeRepository changes = mock(MeetingChangeRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final DeptJobService deptJobs = mock(DeptJobService.class);
    private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);

    private MeetingProgressService service;
    private MockedStatic<SecurityUtil> securityUtil;

    @BeforeEach
    void setUp() {
        securityUtil = mockStatic(SecurityUtil.class);
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_AUTHOR"));
        securityUtil.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("author"));
        given(meetings.findReference(MTG_SN)).willReturn(Optional.of(new MeetingRepository.Reference(MTG_SN, 0, "U_AUTHOR", null)));
        User author = user("U_AUTHOR", "P");
        User peer = user("U_PEER", "P");
        User todoUser = user("U_TODO", "P");
        given(users.findByEsntlIdForUpdate("U_AUTHOR")).willReturn(Optional.of(author));
        given(users.findByEsntlIdForUpdate("U_PEER")).willReturn(Optional.of(peer));
        given(users.findByEsntlIdForUpdate("U_TODO")).willReturn(Optional.of(todoUser));
        service = new MeetingProgressService(meetings, attendees, agendas, todos, changes, users, deptJobs, publisher);
    }

    @AfterEach
    void tearDown() {
        securityUtil.close();
    }

    @Test
    @DisplayName("확정은 참석자·안건·열람 가능자를 검증하고 변경 기록과 역할별 알림을 발행한다")
    void confirmValidatesAndPublishesNotifications() {
        Meeting meeting = meeting(0, 0, "DRAFT");
        given(meetings.findByIdForUpdate(MTG_SN)).willReturn(Optional.of(meeting));
        given(attendees.findEsntlIds(MTG_SN)).willReturn(List.of());
        assertCode(() -> service.confirm(MTG_SN, new MeetingConfirmRequest(0)), CommonErrorCode.INVALID_INPUT_VALUE);

        given(attendees.findEsntlIds(MTG_SN)).willReturn(List.of("U_PEER", "U_TODO"));
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq(MeetingAccess.READ), any())).willReturn(List.of("U_PEER", "U_TODO"));
        given(agendas.countByMtgSn(MTG_SN)).willReturn(0L);
        assertCode(() -> service.confirm(MTG_SN, new MeetingConfirmRequest(0)), CommonErrorCode.INVALID_INPUT_VALUE);

        given(agendas.countByMtgSn(MTG_SN)).willReturn(1L);
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq(MeetingAccess.READ), any())).willReturn(List.of());
        assertCode(() -> service.confirm(MTG_SN, new MeetingConfirmRequest(0)), CommonErrorCode.INVALID_INPUT_VALUE);

        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq(MeetingAccess.READ), any())).willReturn(List.of("U_PEER", "U_TODO"));
        given(todos.findAssignees(MTG_SN)).willReturn(List.of("U_TODO"));

        service.confirm(MTG_SN, new MeetingConfirmRequest(0));

        assertThat(meeting.draft()).isFalse();
        assertThat(meeting.getCfmtnCycl()).isEqualTo(1);
        verify(changes).save(any(MeetingChange.class));
        ArgumentCaptor<NotificationRequestedEvent> eventCaptor = ArgumentCaptor.forClass(NotificationRequestedEvent.class);
        verify(publisher, org.mockito.Mockito.times(2)).publishEvent(eventCaptor.capture());
        assertThat(eventCaptor.getAllValues())
                .extracting(NotificationRequestedEvent::receiverEsntlId, event -> event.topic().code())
                .containsExactlyInAnyOrder(
                        org.assertj.core.groups.Tuple.tuple("U_TODO", "MTG_TODO"),
                        org.assertj.core.groups.Tuple.tuple("U_PEER", "MTG_CFMTN"));
    }

    @Test
    @DisplayName("다시 열기는 작성 중 문서를 거부하고, 확인 기록을 비운 뒤 알림을 보낸다")
    void reopenForgetsAcknowledgementsAndNotifies() {
        Meeting draft = meeting(0, 0, "DRAFT");
        given(meetings.findByIdForUpdate(MTG_SN)).willReturn(Optional.of(draft));
        assertCode(() -> service.reopen(MTG_SN, new MeetingReopenRequest(0, "수정")), CommonErrorCode.RESOURCE_IN_USE);

        Meeting confirmed = meeting(1, 1, "CFMTN");
        given(meetings.findByIdForUpdate(MTG_SN)).willReturn(Optional.of(confirmed));
        given(attendees.findEsntlIds(MTG_SN)).willReturn(List.of("U_PEER"));
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq(MeetingAccess.READ), any())).willReturn(List.of("U_PEER"));

        service.reopen(MTG_SN, new MeetingReopenRequest(1, " 안건 보완 "));

        assertThat(confirmed.draft()).isTrue();
        verify(changes).save(any(MeetingChange.class));
        verify(attendees).forgetAcknowledgements(eq(MTG_SN), eq("author"), any());
        ArgumentCaptor<NotificationRequestedEvent> reopenEvent = ArgumentCaptor.forClass(NotificationRequestedEvent.class);
        verify(publisher).publishEvent(reopenEvent.capture());
        assertThat(reopenEvent.getValue().receiverEsntlId()).isEqualTo("U_PEER");
        assertThat(reopenEvent.getValue().topic().code()).isEqualTo("MTG_REOPEN");
    }

    @Test
    @DisplayName("읽음 확인과 할 일 완료는 차수·참석·담당자·연계 업무 여부를 검사한다")
    void acknowledgeAndCompleteTodoValidateRoundAndOwner() {
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_PEER"));
        given(meetings.isParty(MTG_SN, "U_PEER")).willReturn(true);
        Meeting confirmed = meeting(1, 2, "CFMTN");
        given(meetings.findByIdForUpdate(MTG_SN)).willReturn(Optional.of(confirmed));

        MeetingAttendee attendee = MeetingAttendee.of(MTG_SN, "U_PEER");
        given(attendees.findById(new MeetingAttendeeId(MTG_SN, "U_PEER"))).willReturn(Optional.of(attendee));
        assertCode(() -> service.acknowledge(MTG_SN, new MeetingRoundRequest(1)), CommonErrorCode.CONCURRENT_MODIFICATION);
        service.acknowledge(MTG_SN, new MeetingRoundRequest(2));
        assertThat(attendee.getIdntyDt()).isNotNull();

        MeetingTodo otherTodo = MeetingTodo.of(MTG_SN, 1, "할일", "U_TODO", "20261110");
        given(todos.findByMtgTodoSnAndMtgSn(TODO_SN, MTG_SN)).willReturn(Optional.of(otherTodo));
        assertCode(() -> service.completeTodo(MTG_SN, TODO_SN, new MeetingTodoCompletionRequest(2, true)),
                CommonErrorCode.ACCESS_DENIED);

        MeetingTodo myTodo = MeetingTodo.of(MTG_SN, 1, "할일", "U_PEER", "20261110");
        given(todos.findByMtgTodoSnAndMtgSn(TODO_SN, MTG_SN)).willReturn(Optional.of(myTodo));
        service.completeTodo(MTG_SN, TODO_SN, new MeetingTodoCompletionRequest(2, true));
        assertThat(myTodo.getCmptnDt()).isNotNull();
        service.completeTodo(MTG_SN, TODO_SN, new MeetingTodoCompletionRequest(2, false));
        assertThat(myTodo.getCmptnDt()).isNull();

        myTodo.linkTo(99L);
        given(deptJobs.visibleStatuses(List.of(99L))).willReturn(Map.of(99L, Optional.of("DOING")));
        assertCode(() -> service.completeTodo(MTG_SN, TODO_SN, new MeetingTodoCompletionRequest(2, true)),
                CommonErrorCode.RESOURCE_IN_USE);
    }

    @Test
    @DisplayName("할 일의 부서 업무 전환은 권한·상태·담당자 자격을 검사한 뒤 업무를 연결한다")
    void createDeptJobValidatesAndLinksTask() {
        Meeting confirmed = meeting(1, 1, "CFMTN");
        given(meetings.findByIdForUpdate(MTG_SN)).willReturn(Optional.of(confirmed));
        MeetingTodo todo = MeetingTodo.of(MTG_SN, 1, "할일", "U_TODO", "20261110");
        given(todos.findByMtgTodoSnAndMtgSn(TODO_SN, MTG_SN)).willReturn(Optional.of(todo));
        given(todos.findAssignees(MTG_SN)).willReturn(List.of("U_TODO"));

        given(users.findActiveEsntlIdsHoldingPermissionAmong("DEPT_JOB_READ", List.of("U_TODO"))).willReturn(List.of());
        assertCode(() -> service.createDeptJob(MTG_SN, TODO_SN, new MeetingRoundRequest(1)),
                CommonErrorCode.RESOURCE_IN_USE);

        given(users.findActiveEsntlIdsHoldingPermissionAmong("DEPT_JOB_READ", List.of("U_TODO"))).willReturn(List.of("U_TODO"));
        given(deptJobs.createDeptJob(any(DeptJobDto.class))).willReturn(300L);

        assertThat(service.createDeptJob(MTG_SN, TODO_SN, new MeetingRoundRequest(1))).isEqualTo(300L);
        securityUtil.verify(() -> SecurityUtil.assertPermission("DEPT_JOB_CREATE"), org.mockito.Mockito.times(2));
        assertThat(todo.getDeptTaskSn()).isEqualTo(300L);

        todo.finish(LocalDateTime.of(2026, 11, 2, 10, 0));
        assertCode(() -> service.createDeptJob(MTG_SN, TODO_SN, new MeetingRoundRequest(1)),
                CommonErrorCode.RESOURCE_IN_USE);
    }

    private static Meeting meeting(int version, int round, String status) {
        Meeting meeting = Meeting.start("U_AUTHOR", new Meeting.Basics("주간", "20261101", "1000", "1100", "3층", null));
        ReflectionTestUtils.setField(meeting, "mtgSn", MTG_SN);
        ReflectionTestUtils.setField(meeting, "version", version);
        ReflectionTestUtils.setField(meeting, "cfmtnCycl", round);
        ReflectionTestUtils.setField(meeting, "mtgSttsCd", status);
        return meeting;
    }

    private static User user(String esntlId, String status) {
        User user = mock(User.class);
        given(user.getEsntlId()).willReturn(esntlId);
        given(user.getUserSttsCd()).willReturn(status);
        given(user.getUserNm()).willReturn("이름-" + esntlId);
        return user;
    }

    private static void assertCode(Runnable action, CommonErrorCode expected) {
        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", expected);
    }
}
