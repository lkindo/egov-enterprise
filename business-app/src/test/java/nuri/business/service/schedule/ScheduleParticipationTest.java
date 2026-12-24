package nuri.business.service.schedule;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.IntStream;
import java.util.stream.StreamSupport;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleMapper;
import nuri.business.support.AuthorizationTestPrincipal;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import org.assertj.core.groups.Tuple;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InOrder;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

/** 일정의 시각·미리 알림·참석자를 저장할 때의 규칙. 등록자는 owner(OWNER), 참석자는 A·B·C 다. */
@DisplayName("일정의 시각·참석자·미리 알림 저장")
class ScheduleParticipationTest {

    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;

    private final ScheduleRepository schedules = mock(ScheduleRepository.class);
    private final ScheduleAttendeeRepository attendees = mock(ScheduleAttendeeRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final AttachmentAssignmentPolicy attachments = mock(AttachmentAssignmentPolicy.class);
    private final List<Object> events = new ArrayList<>();
    private final ApplicationEventPublisher publisher = events::add;
    private final ScheduleService service = new ScheduleService(schedules, mock(ScheduleMapper.class), users, attachments,
            attendees, publisher);

    /** 한 달 뒤의 일정이라 언제 돌려도 아직 끝나지 않았다. */
    private final LocalDate day = LocalDate.now(ServiceTime.clock()).plusDays(30);
    private Schedule schedule;

    @BeforeEach
    void setUp() {
        lenient().when(users.findEsntlIdByUserId("owner")).thenReturn(Optional.of("OWNER"));
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("SCHEDULE_READ"), anyCollection()))
                .thenAnswer(invocation -> List.copyOf(invocation.<Collection<String>>getArgument(1)));
        for (String id : List.of("OWNER", "A", "B", "C", "MANAGER")) {
            givenUser(id, "P");
        }
        schedule = Schedule.builder().schdlSn(1L).schdlNm("주간 회의").schdlSeCd("1").schdlBgngYmd(day.format(YMD))
                .schdlPlcNm("대회의실").schdlPicId("owner").build();
        schedule.setFrstRgtrId("owner");
        schedule.changeTimes("1400", "1500");
        ReflectionTestUtils.setField(schedule, "version", 3);
        lenient().when(schedules.findById(1L)).thenReturn(Optional.of(schedule));
        signIn("owner", "OWNER", "USER");
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static void signIn(String loginId, String esntlId, String role) {
        SecurityContextHolder.getContext().setAuthentication(AuthorizationTestPrincipal.authentication(loginId, esntlId, role));
    }

    private void givenUser(String esntlId, String status) {
        lenient().when(users.findByEsntlIdForUpdate(esntlId)).thenReturn(Optional.of(User.builder()
                .userId(esntlId.toLowerCase()).pswd("x").esntlId(esntlId).userNm("이름" + esntlId).userSttsCd(status).build()));
    }

    private List<ScheduleAttendee> givenAttendees(String... ids) {
        List<ScheduleAttendee> rows = List.of(ids).stream().map(id -> ScheduleAttendee.invite(1L, id)).toList();
        lenient().when(attendees.findAttendeeIds(1L)).thenReturn(List.of(ids));
        lenient().when(attendees.findAttendeeIdsIn(List.of(1L))).thenReturn(List.of(ids));
        lenient().when(attendees.findBySchedules(Set.of(1L))).thenReturn(rows);
        return rows;
    }

    /** 옛 화면의 저장 — 새 항목을 하나도 싣지 않는다. */
    private ScheduleDto.ScheduleDtoBuilder request() {
        return ScheduleDto.builder().schdlNm("주간 회의").schdlSeCd("1").schdlBgngYmd(day.format(YMD)).schdlPlcNm("대회의실").version(3);
    }

    private void update(ScheduleDto.ScheduleDtoBuilder request) {
        service.updateSchedule(1L, "owner", request.build());
    }

    private List<Tuple> notices() {
        assertThat(events).allSatisfy(event -> assertThat(((NotificationRequestedEvent) event).topic().code()).isEqualTo("SCHDL_CHANGE"));
        return events.stream().map(NotificationRequestedEvent.class::cast)
                .map(event -> tuple(event.receiverEsntlId(), event.title(), event.content(), event.linkUrl())).toList();
    }

    private String at(String times) {
        return " (" + day + " " + times + ")";
    }

    private static void assertRejected(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, String message) {
        assertThatThrownBy(call).isInstanceOf(BusinessException.class).hasMessageContaining(message)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("옛 화면의 저장은 시각·미리 알림·참석자를 그대로 둔다")
    void omittedValuesAreKept() {
        List<ScheduleAttendee> rows = givenAttendees("A");
        rows.getFirst().respond("ACCEPT", LocalDateTime.of(2026, 1, 1, 9, 0));
        LocalDateTime due = day.atTime(13, 30);
        schedule.changeReminder("MIN30", due);

        update(request().schdlNm("이름만 고침").schdlEndYmd(day.format(YMD)));

        assertThat(schedule.getSchdlNm()).isEqualTo("이름만 고침");
        assertThat(schedule).extracting(Schedule::getSchdlBgngHm, Schedule::getSchdlEndHm, Schedule::getBfhdNotiSeCd,
                Schedule::getNotiPrnmntDt).containsExactly("1400", "1500", "MIN30", due);
        assertThat(rows.getFirst().getAtndRspnsCd()).as("비어 있던 종료일을 채워 보낸 것은 기간 변경이 아니다").isEqualTo("ACCEPT");
        verify(attendees).deleteAll(List.of());
        assertThat(events).as("이름만 고치면 알리지 않는다").isEmpty();
    }

    @Test
    @DisplayName("빈 문자열은 종일로 바꾸고 미리 알림을 끈다")
    void emptyValuesClear() {
        schedule.changeReminder("MIN30", day.atTime(13, 30));

        update(request().schdlBgngHm("").schdlEndHm("").bfhdNotiSeCd(""));

        assertThat(schedule).extracting(Schedule::getSchdlBgngHm, Schedule::getSchdlEndHm, Schedule::getBfhdNotiSeCd,
                Schedule::getNotiPrnmntDt).containsOnlyNulls();
    }

    @ParameterizedTest
    @CsvSource(nullValues = "NULL", value = {"1400, 1400", "1400, 1300", "1400, ''", "'', 1500", "2400, 2500"})
    @DisplayName("한쪽만 있는 시각, 시작보다 늦지 않은 종료, 없는 시각은 400 이고 일정을 바꾸지 않는다")
    void rejectsWrongTimes(String beginHm, String endHm) {
        assertThatThrownBy(() -> update(request().schdlNm("바뀌면 안 됨").schdlBgngHm(beginHm).schdlEndHm(endHm)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(schedule.getSchdlNm()).isEqualTo("주간 회의");
        verify(schedules, never()).refreshForUpdate(any());
    }

    @Test
    @DisplayName("종일로 바꾸면서 몇 분 전 알림을 남기면 400 이다")
    void allDayCannotKeepMinutesBefore() {
        schedule.changeReminder("MIN10", day.atTime(13, 50));

        assertRejected(() -> update(request().schdlBgngHm("").schdlEndHm("")), "종일 일정의 미리 알림");
    }

    @ParameterizedTest
    @ValueSource(strings = {"1", "2"})
    @DisplayName("참석자가 있는 일정을 개인으로 저장할 때 참석자 목록이 없으면 400 이다 — 이미 개인이던 일정의 내용만 고쳐도 같다")
    void privateScheduleRequiresTheAttendeeList(String storedScope) {
        givenAttendees("A");
        ReflectionTestUtils.setField(schedule, "schdlSeCd", storedScope);

        assertRejected(() -> update(request().schdlSeCd("2").schdlCn("혼자 보는 줄 알고 쓴 내용")), "참석자가 있는 개인 일정");

        assertThat(schedule.getSchdlCn()).isNull();
        assertThat(schedule.getSchdlSeCd()).isEqualTo(storedScope);
        verify(schedules, never()).refreshForUpdate(any());
    }

    @Test
    @DisplayName("참석자가 없는 개인 일정은 옛 화면에서도 저장되고, 목록을 보내면 참석자가 있어도 저장된다")
    void privateScheduleSavesWhenNobodyIsExposedUnknowingly() {
        update(request().schdlSeCd("2").schdlCn("혼자"));
        assertThat(schedule.getSchdlCn()).isEqualTo("혼자");

        givenAttendees("A");
        update(request().schdlSeCd("2").schdlCn("함께").attendeeIds(List.of("A")));
        assertThat(schedule.getSchdlCn()).isEqualTo("함께");
    }

    @Test
    @DisplayName("새 일정은 중복과 등록자를 뺀 참석자를 초대하고, 받을 수 있는 사람에게만 알린다")
    void createInvitesDistinctAttendees() {
        when(schedules.save(any())).thenAnswer(invocation -> {
            Schedule saved = invocation.getArgument(0);
            ReflectionTestUtils.setField(saved, "schdlSn", 7L);
            saved.setFrstRgtrId("owner");
            return saved;
        });

        service.createSchedule("owner", request().schdlBgngHm("1400").schdlEndHm("1500")
                .attendeeIds(List.of("B", "OWNER", "A", "B")).build());

        verify(attendees).saveAll(org.mockito.ArgumentMatchers.<Iterable<ScheduleAttendee>>argThat(rows ->
                StreamSupport.stream(rows.spliterator(), false).map(ScheduleAttendee::esntlId).toList().equals(List.of("B", "A"))));
        assertThat(notices()).containsExactly(
                tuple("B", "일정에 초대되었습니다", "주간 회의" + at("14:00~15:00"), "/smart-toolkit/schedule/7"),
                tuple("A", "일정에 초대되었습니다", "주간 회의" + at("14:00~15:00"), "/smart-toolkit/schedule/7"));
    }

    @Test
    @DisplayName("51명, 없는 계정, 사용 중이 아닌 계정, 일정을 볼 권한이 없는 계정은 참석자로 넣지 못한다")
    void rejectsAttendeesWhoCannotTakePart() {
        givenAttendees();
        assertRejected(() -> update(request().attendeeIds(IntStream.rangeClosed(1, 51).mapToObj(i -> "U" + i).toList())), "50명");
        assertRejected(() -> update(request().attendeeIds(List.of("GONE"))), "지정할 수 없는 사용자");
        givenUser("A", "D");
        assertRejected(() -> update(request().attendeeIds(List.of("A"))), "사용 중이 아닌 계정은 참석자로 지정할 수 없습니다: 이름A");
        when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("SCHEDULE_READ"), anyCollection())).thenReturn(List.of());
        assertRejected(() -> update(request().attendeeIds(List.of("B"))), "일정을 볼 권한이 없는 사용자는 참석자로 지정할 수 없습니다: 이름B");
        verify(attendees, never()).saveAll(any());
    }

    @Test
    @DisplayName("이미 참석자인 사람이 사용 중지돼도 일정은 고칠 수 있고, 그 사람에게는 알리지 않는다")
    void existingAttendeeIsNotCheckedAgain() {
        givenAttendees("A", "B");
        givenUser("A", "D");

        update(request().schdlPlcNm("소회의실").attendeeIds(List.of("A", "B")));

        assertThat(notices()).containsExactly(
                tuple("B", "일정의 장소가 바뀌었습니다", "주간 회의" + at("14:00~15:00"), "/smart-toolkit/schedule/1"));
    }

    @Test
    @DisplayName("날짜나 시각이 바뀌면 남은 참석자의 응답을 지우고 불참한 사람까지 모두에게 알린다")
    void periodChangeAsksEveryoneAgain() {
        List<ScheduleAttendee> rows = givenAttendees("A", "B");
        rows.get(0).respond("ACCEPT", LocalDateTime.of(2026, 1, 1, 9, 0));
        rows.get(1).respond("DECLINE", LocalDateTime.of(2026, 1, 1, 9, 0));

        update(request().schdlBgngHm("1600").schdlEndHm("1700"));

        assertThat(rows).allSatisfy(row -> {
            assertThat(row.getAtndRspnsCd()).isEqualTo("WAIT");
            assertThat(row.getRspnsDt()).isNull();
        });
        assertThat(notices()).extracting(notice -> notice.toList().getFirst()).containsExactly("A", "B");
        assertThat(notices().getFirst()).isEqualTo(
                tuple("A", "일정의 날짜나 시각이 바뀌었습니다", "주간 회의" + at("16:00~17:00"), "/smart-toolkit/schedule/1"));
    }

    @Test
    @DisplayName("장소만 바뀌면 응답을 지키고 불참한 사람에게는 알리지 않는다")
    void placeChangeKeepsResponses() {
        List<ScheduleAttendee> rows = givenAttendees("A", "B");
        rows.get(1).respond("DECLINE", LocalDateTime.of(2026, 1, 1, 9, 0));

        update(request().schdlPlcNm("소회의실"));

        assertThat(rows.get(1).getAtndRspnsCd()).isEqualTo("DECLINE");
        assertThat(notices()).extracting(notice -> notice.toList().getFirst()).containsExactly("A");
    }

    @Test
    @DisplayName("뺀 사람에게는 고치기 전의 제목과 시각만 알리고, 새로 넣은 사람은 초대만 받는다")
    void removedAttendeeSeesOnlyTheOldContent() {
        List<ScheduleAttendee> rows = givenAttendees("A", "B");

        update(request().schdlNm("비공개로 바뀐 제목").schdlBgngHm("1600").schdlEndHm("1700").attendeeIds(List.of("B", "C")));

        verify(attendees).deleteAll(List.of(rows.getFirst()));
        assertThat(notices()).containsExactlyInAnyOrder(
                tuple("B", "일정의 날짜나 시각이 바뀌었습니다", "비공개로 바뀐 제목" + at("16:00~17:00"), "/smart-toolkit/schedule/1"),
                tuple("C", "일정에 초대되었습니다", "비공개로 바뀐 제목" + at("16:00~17:00"), "/smart-toolkit/schedule/1"),
                tuple("A", "일정 참석자에서 제외되었습니다", "주간 회의" + at("14:00~15:00"), "/smart-toolkit/schedule"));
    }

    @Test
    @DisplayName("참석자만 바꿔도 일정이 바뀐 것으로 표시해 버전이 오르게 한다")
    void attendeeOnlyChangeTouchesTheSchedule() {
        givenAttendees("A");
        update(request().attendeeIds(List.of("A")));
        assertThat(schedule.getMdfcnDt()).as("같은 참석자면 표시하지 않는다").isNull();

        update(request().attendeeIds(List.of("A", "B")));
        assertThat(schedule.getMdfcnDt()).isNotNull();
    }

    @Test
    @DisplayName("대행자가 시각을 바꾸거나 지우면 등록자에게도 알리고, 등록자가 한 일은 등록자에게 알리지 않는다")
    void delegateChangesReachTheRegistrar() {
        givenAttendees("A");
        signIn("manager", "MANAGER", "ADMIN");

        service.updateSchedule(1L, "manager", request().schdlBgngHm("1600").schdlEndHm("1700").build());
        assertThat(notices()).extracting(notice -> notice.toList().getFirst()).containsExactly("A", "OWNER");

        events.clear();
        service.deleteSchedule(1L, "manager", 3);
        assertThat(notices()).extracting(notice -> notice.toList().get(1)).containsOnly("일정이 취소되었습니다");
        assertThat(notices()).extracting(notice -> notice.toList().getFirst()).containsExactly("A", "OWNER");

        events.clear();
        signIn("owner", "OWNER", "USER");
        service.deleteSchedule(1L, "owner", 3);
        assertThat(notices()).containsExactly(
                tuple("A", "일정이 취소되었습니다", "주간 회의" + at("16:00~17:00"), "/smart-toolkit/schedule"));
    }

    @Test
    @DisplayName("이미 끝난 일정을 고치거나 지울 때는 알리지 않는다")
    void pastSchedulesAreQuiet() {
        givenAttendees("A");
        String past = LocalDate.now(ServiceTime.clock()).minusDays(3).format(YMD);
        ReflectionTestUtils.setField(schedule, "schdlBgngYmd", past);

        update(request().schdlBgngYmd(past).schdlPlcNm("소회의실").attendeeIds(List.of("B")));
        service.deleteSchedule(1L, "owner", 3);

        assertThat(events).isEmpty();
    }

    @Test
    @DisplayName("미리 알림은 시작이나 고른 때가 바뀐 저장만 다시 계산하고, 지난 시각이면 보내지 않는다")
    void reminderIsRecalculatedOnlyWhenTheStartMoves() {
        update(request().bfhdNotiSeCd("MIN30"));
        assertThat(schedule.getNotiPrnmntDt()).isEqualTo(day.atTime(13, 30));

        // 보낼 때가 지났는데 아직 보내지 못한 알림. 종료만 늘린 저장이 지우면 안 된다.
        LocalDateTime waiting = LocalDateTime.of(2026, 1, 1, 9, 0);
        schedule.changeReminder("MIN30", waiting);
        update(request().schdlBgngHm("1400").schdlEndHm("1800"));
        assertThat(schedule.getNotiPrnmntDt()).isEqualTo(waiting);

        update(request().schdlBgngHm("1500").schdlEndHm("1800"));
        assertThat(schedule.getNotiPrnmntDt()).isEqualTo(day.atTime(14, 30));

        update(request().schdlBgngYmd(LocalDate.now(ServiceTime.clock()).minusDays(1).format(YMD)));
        assertThat(schedule.getNotiPrnmntDt()).as("이미 지난 시각").isNull();
        assertThat(schedule.getBfhdNotiSeCd()).isEqualTo("MIN30");
    }

    @Test
    @DisplayName("첨부 → 사용자(번호 순) → 일정 순으로 잠그고, 참석자 행은 일정을 잠근 뒤에만 읽는다")
    void locksInTheAgreedOrder() {
        givenAttendees("B");

        update(request().atchFileSn(9L).attendeeIds(List.of("C", "B", "A")));

        InOrder order = inOrder(attachments, users, schedules, attendees);
        order.verify(attachments).lockMastersInOrder(9L);
        order.verify(users).findByEsntlIdForUpdate("A");
        order.verify(users).findByEsntlIdForUpdate("B");
        order.verify(users).findByEsntlIdForUpdate("C");
        order.verify(schedules).refreshForUpdate(schedule);
        order.verify(attendees).findBySchedules(Set.of(1L));
    }

    @Test
    @DisplayName("잠그는 사이 다른 저장이 끼어들면 409 이고 아무것도 바꾸지 않는다")
    void versionIsCheckedAgainAfterLocking() {
        givenAttendees("A");
        doAnswer(invocation -> {
            ReflectionTestUtils.setField(schedule, "version", 4);
            return null;
        }).when(schedules).refreshForUpdate(schedule);

        assertThatThrownBy(() -> update(request().schdlNm("늦은 저장").attendeeIds(List.of("B"))))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(schedule.getSchdlNm()).isEqualTo("주간 회의");
        verify(attendees, never()).deleteAll(any());
        assertThat(events).isEmpty();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @DisplayName("참석자 없이 만든 일정은 사용자 행을 잠그지 않는다")
    void createWithoutAttendeesLocksNobody(List<String> attendeeIds) {
        when(schedules.save(any())).thenAnswer(invocation -> invocation.getArgument(0));

        service.createSchedule("owner", request().attendeeIds(attendeeIds).build());

        verify(users, never()).findByEsntlIdForUpdate(any());
        verifyNoInteractions(attendees);
    }
}
