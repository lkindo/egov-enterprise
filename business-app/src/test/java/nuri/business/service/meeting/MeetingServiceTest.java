package nuri.business.service.meeting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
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
import nuri.business.service.meeting.dto.MeetingSaveRequest.MeetingAgendaInput;
import nuri.business.service.meeting.dto.MeetingSaveRequest.MeetingTodoInput;
import nuri.business.service.meeting.dto.MeetingSummaryDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.mockito.MockedStatic;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.test.util.ReflectionTestUtils;

class MeetingServiceTest {

    private static final long MTG_SN = 50L;

    private final MeetingRepository meetings = mock(MeetingRepository.class);
    private final MeetingAttendeeRepository attendees = mock(MeetingAttendeeRepository.class);
    private final MeetingAgendaRepository agendas = mock(MeetingAgendaRepository.class);
    private final MeetingTodoRepository todos = mock(MeetingTodoRepository.class);
    private final MeetingChangeRepository changes = mock(MeetingChangeRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final DeptJobService deptJobs = mock(DeptJobService.class);
    private final AttachmentAssignmentPolicy attachments = mock(AttachmentAssignmentPolicy.class);
    private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);

    private MeetingService service;
    private MockedStatic<SecurityUtil> securityUtil;

    @BeforeEach
    void setUp() {
        securityUtil = mockStatic(SecurityUtil.class);
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_AUTHOR"));
        given(deptJobs.visibleStatuses(any())).willReturn(Map.of());
        doAnswer(call -> {
            Supplier<Long> supplier = call.getArgument(0);
            Runnable action = call.getArgument(1);
            supplier.get();
            action.run();
            return null;
        }).when(attachments).runWithPreparedDiscard(any(), any());
        service = new MeetingService(meetings, attendees, agendas, todos, changes, users, deptJobs, attachments, publisher);
    }

    @AfterEach
    void tearDown() {
        securityUtil.close();
    }

    @Test
    @DisplayName("회의록 목록과 내 할 일 조회는 전체 조회 권한·검색 이스케이프·연계 업무 상태를 반영한다")
    void listAndMyTodosRespectPermissionsAndEscaping() {
        given(meetings.search(eq(true), eq("U_AUTHOR"), eq("DRAFT"), eq("%a!%b!_c!!%"), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(new MeetingRepository.Row(
                        MTG_SN, "주간", "20261101", "1000", "1100", "회의실", "DRAFT", "U_AUTHOR", "홍길동"))));
        given(attendees.tally(List.of(MTG_SN)))
                .willReturn(List.of(new MeetingAttendeeRepository.Tally(MTG_SN, 2L, 1L)));

        Page<MeetingSummaryDto> result = service.getMeetings(true, MeetingFilter.DRAFT, " A%b_c! ", PageRequest.of(0, 10));

        securityUtil.verify(() -> SecurityUtil.assertPermission("MTG_READ_ALL"));
        assertThat(result.getContent()).singleElement().satisfies(dto -> {
            assertThat(dto.attendees()).isEqualTo(2L);
            assertThat(dto.acknowledged()).isEqualTo(1L);
        });

        given(todos.findMine(eq("U_AUTHOR"), eq("OPEN"), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(new MeetingTodoRepository.MyLine(
                        1L, "정리", "20261110", null, 99L, MTG_SN, "주간", "20261101", 1))));
        given(deptJobs.visibleStatuses(List.of(99L))).willReturn(Map.of(99L, Optional.of("DOING")));

        Page<MeetingMyTodoDto> myTodos = service.getMyTodos(MeetingTodoFilter.OPEN, PageRequest.of(0, 10));
        assertThat(myTodos.getContent()).singleElement().satisfies(dto -> {
            assertThat(dto.job().present()).isTrue();
            assertThat(dto.job().deptTaskSttsCd()).isEqualTo("DOING");
        });
    }

    @Test
    @DisplayName("상세 조회는 비참석자에게 404 를 던지고, 전체 조회 권한자는 첨부 번호를 가린다")
    void getMeetingGuardsAttachmentAndBuildsActions() {
        Meeting meeting = meeting(0, 0, "DRAFT", 77L);
        given(meetings.findById(MTG_SN)).willReturn(Optional.of(meeting));
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_OUTSIDER"));
        given(meetings.isParty(MTG_SN, "U_OUTSIDER")).willReturn(false);
        securityUtil.when(() -> SecurityUtil.hasPermission("MTG_READ_ALL")).thenReturn(false);
        assertCode(() -> service.getMeeting(MTG_SN), CommonErrorCode.RESOURCE_NOT_FOUND);

        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_AUTHOR"));
        given(meetings.isParty(MTG_SN, "U_AUTHOR")).willReturn(false);
        given(attendees.findLines(MTG_SN)).willReturn(List.of(
                new MeetingAttendeeRepository.Line("U_PEER", "김철수", "개발팀", null)));
        given(agendas.findByMtgSnOrderBySortSeqAsc(MTG_SN)).willReturn(List.of());
        given(todos.findLines(MTG_SN)).willReturn(List.of());
        given(changes.findLines(MTG_SN)).willReturn(List.of());
        User author = user("U_AUTHOR", "P", "홍길동");
        given(users.findByEsntlId("U_AUTHOR")).willReturn(Optional.of(author));

        securityUtil.when(() -> SecurityUtil.hasPermission("MTG_READ_ALL")).thenReturn(true);
        MeetingDto readerView = service.getMeeting(MTG_SN);
        assertThat(readerView.attached()).isTrue();
        assertThat(readerView.atchFileSn()).isNull();

        given(meetings.isParty(MTG_SN, "U_AUTHOR")).willReturn(true);
        securityUtil.when(() -> SecurityUtil.hasPermission("MTG_UPDATE")).thenReturn(true);
        securityUtil.when(() -> SecurityUtil.hasPermission("MTG_DELETE")).thenReturn(true);
        MeetingDto draftView = service.getMeeting(MTG_SN);
        assertThat(draftView.atchFileSn()).isEqualTo(77L);
        assertThat(draftView.actions()).containsExactly(Action.EDIT, Action.CONFIRM, Action.DELETE);

        meeting.confirm(LocalDateTime.of(2026, 11, 2, 10, 0));
        securityUtil.when(() -> SecurityUtil.hasPermission("DEPT_JOB_CREATE")).thenReturn(true);
        MeetingDto confirmedView = service.getMeeting(MTG_SN);
        assertThat(confirmedView.actions()).containsExactly(Action.REOPEN, Action.MAKE_JOB);
    }

    @Test
    @DisplayName("회의록 생성은 종료 시각 역전과 비참석 담당자를 거부하고 정상 흐름에서 첨부→사용자 순으로 잠근다")
    void createMeetingValidatesAndLocksInOrder() {
        assertCode(() -> service.createMeeting(saveRequest(null, "1100", "1000", null, List.of("U_PEER"), List.of())),
                CommonErrorCode.INVALID_INPUT_VALUE);

        User author = user("U_AUTHOR", "P", "홍길동");
        User peer = user("U_PEER", "P", "김철수");
        given(users.findByEsntlIdForUpdate("U_AUTHOR")).willReturn(Optional.of(author));
        given(users.findByEsntlIdForUpdate("U_PEER")).willReturn(Optional.of(peer));
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq(MeetingAccess.READ), any())).willReturn(List.of("U_PEER"));
        given(meetings.saveAndFlush(any(Meeting.class))).willAnswer(call -> {
            Meeting saved = call.getArgument(0);
            ReflectionTestUtils.setField(saved, "mtgSn", MTG_SN);
            return saved;
        });

        assertCode(() -> service.createMeeting(saveRequest(null, "1000", "1100", 77L, List.of("U_PEER"),
                List.of(new MeetingTodoInput(null, "업무", "U_STRANGER", "20261110")))), CommonErrorCode.INVALID_INPUT_VALUE);

        Long id = service.createMeeting(saveRequest(null, "1000", "1100", 77L, List.of("U_AUTHOR", "U_PEER"),
                List.of(new MeetingTodoInput(null, "업무", "U_PEER", "20261110"))));

        assertThat(id).isEqualTo(MTG_SN);
        InOrder order = inOrder(attachments, users, meetings, attendees, agendas, todos);
        order.verify(attachments).assertAssignable(77L);
        order.verify(attachments).lockMastersInOrder(null, 77L);
        order.verify(users).findByEsntlIdForUpdate("U_AUTHOR");
        order.verify(users).findByEsntlIdForUpdate("U_PEER");
        order.verify(attachments).assertLockedAssignable(77L);
        order.verify(attachments).assertLockedUnused(77L);
        order.verify(meetings).saveAndFlush(any(Meeting.class));
        order.verify(attendees).saveAll(any());
        order.verify(agendas).saveAll(any());
        order.verify(todos).saveAll(any());
    }

    @Test
    @DisplayName("회의록 수정은 구버전·업무 연결 할 일 변경을 막고, 첨부 교체 시 이전 묶음을 해제한다")
    void updateMeetingGuardsVersionLinkedTodosAndSwapsAttachment() {
        given(meetings.findReference(MTG_SN)).willReturn(Optional.of(
                new MeetingRepository.Reference(MTG_SN, 1, "U_AUTHOR", 77L)));

        assertCode(() -> service.updateMeeting(MTG_SN, saveRequest(0, "1000", "1100", 77L, List.of(), List.of())),
                CommonErrorCode.CONCURRENT_MODIFICATION);

        User author = user("U_AUTHOR", "P", "홍길동");
        given(users.findByEsntlIdForUpdate("U_AUTHOR")).willReturn(Optional.of(author));
        Meeting meeting = meeting(1, 0, "DRAFT", 77L);
        given(meetings.findByIdForUpdate(MTG_SN))
                .willReturn(Optional.of(meeting(1, 0, "DRAFT", 77L)))
                .willReturn(Optional.of(meeting(1, 0, "DRAFT", 77L)))
                .willReturn(Optional.of(meeting));
        given(attendees.findEsntlIds(MTG_SN)).willReturn(List.of("U_INACTIVE"));
        given(agendas.findByMtgSnOrderBySortSeqAsc(MTG_SN)).willReturn(List.of(MeetingAgenda.of(MTG_SN, 1, "기존안건", null)));

        MeetingTodo linked = MeetingTodo.of(MTG_SN, 1, "고정할일", "U_AUTHOR", "20261110");
        ReflectionTestUtils.setField(linked, "mtgTodoSn", 500L);
        linked.linkTo(99L);
        given(todos.findByMtgSnOrderBySortSeqAsc(MTG_SN)).willReturn(List.of(linked));
        given(deptJobs.visibleStatuses(List.of(99L))).willReturn(Map.of(99L, Optional.of("DOING")));

        assertCode(() -> service.updateMeeting(MTG_SN, saveRequest(1, "1000", "1100", 88L, List.of("U_INACTIVE"),
                List.of(new MeetingTodoInput(500L, "수정시도", "U_AUTHOR", "20261110")))), CommonErrorCode.INVALID_INPUT_VALUE);

        assertCode(() -> service.updateMeeting(MTG_SN, saveRequest(1, "1000", "1100", 88L, List.of("U_INACTIVE"), List.of())),
                CommonErrorCode.RESOURCE_IN_USE);

        service.updateMeeting(MTG_SN, saveRequest(1, "1000", "1100", 88L, List.of("U_INACTIVE"),
                List.of(new MeetingTodoInput(500L, "고정할일", "U_AUTHOR", "20261110"))));

        verify(meetings).touch(meeting);
        verify(attachments).releaseIfUnreferenced(77L);
        verify(users, never()).findActiveEsntlIdsHoldingPermissionAmong(eq(MeetingAccess.READ), any());
    }

    @Test
    @DisplayName("회의록 삭제는 확정 이력이 있으면 거부하고, 없으면 하위 행과 첨부를 함께 정리한다")
    void deleteMeetingBlocksConfirmedHistoryAndReleasesAttachment() {
        given(meetings.findReference(MTG_SN)).willReturn(Optional.of(
                new MeetingRepository.Reference(MTG_SN, 0, "U_AUTHOR", 77L)));
        User author = user("U_AUTHOR", "P", "홍길동");
        given(users.findByEsntlIdForUpdate("U_AUTHOR")).willReturn(Optional.of(author));

        Meeting confirmedOnce = meeting(0, 1, "DRAFT", 77L);
        given(meetings.findByIdForUpdate(MTG_SN)).willReturn(Optional.of(confirmedOnce));
        assertCode(() -> service.deleteMeeting(MTG_SN, 0), CommonErrorCode.RESOURCE_IN_USE);
        verify(meetings, never()).delete(any());

        Meeting neverConfirmed = meeting(0, 0, "DRAFT", 77L);
        given(meetings.findByIdForUpdate(MTG_SN)).willReturn(Optional.of(neverConfirmed));
        service.deleteMeeting(MTG_SN, 0);

        verify(attendees).removeAll(MTG_SN);
        verify(agendas).removeAll(MTG_SN);
        verify(todos).removeAll(MTG_SN);
        verify(meetings).delete(neverConfirmed);
        verify(attachments).releaseIfUnreferenced(77L);
    }

    private static MeetingSaveRequest saveRequest(Integer version, String begin, String end, Long file,
                                                  List<String> attendees, List<MeetingTodoInput> todos) {
        return new MeetingSaveRequest(version, " 주간회의 ", "20261101", begin, end, " 3층 ", file,
                attendees, List.of(new MeetingAgendaInput(" 안건1 ", " 내용 ")), todos);
    }

    private static Meeting meeting(int version, int round, String status, Long file) {
        Meeting meeting = Meeting.start("U_AUTHOR", new Meeting.Basics("주간", "20261101", "1000", "1100", "3층", file));
        ReflectionTestUtils.setField(meeting, "mtgSn", MTG_SN);
        ReflectionTestUtils.setField(meeting, "version", version);
        ReflectionTestUtils.setField(meeting, "cfmtnCycl", round);
        ReflectionTestUtils.setField(meeting, "mtgSttsCd", status);
        return meeting;
    }

    private static User user(String esntlId, String status, String name) {
        User user = mock(User.class);
        given(user.getEsntlId()).willReturn(esntlId);
        given(user.getUserSttsCd()).willReturn(status);
        given(user.getUserNm()).willReturn(name);
        return user;
    }

    private static void assertCode(Runnable action, CommonErrorCode expected) {
        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", expected);
    }
}
