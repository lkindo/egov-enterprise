package nuri.business.service.schedule;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.CALLS_REAL_METHODS;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.LongStream;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeId;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleAttendeeRepository.AttendeeOf;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleFollowingDto;
import nuri.business.service.schedule.dto.ScheduleInvitationDto;
import nuri.business.service.schedule.dto.ScheduleMapper;
import nuri.business.service.schedule.dto.ScheduleMapperImpl;
import nuri.business.service.schedule.dto.ScheduleOccurrenceDto;
import nuri.business.service.schedule.dto.ScheduleRepeatDto;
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
import org.mockito.InOrder;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

/** 반복 등록과 이후 회차를 함께 고치고 지우고 답하기. 매주 반복 네 회차(1~4)를 owner 가 등록했고 참석자는 A·B 다. */
@DisplayName("반복 일정")
class ScheduleRepeatServiceTest {

    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;

    private final ScheduleRepository schedules = mock(ScheduleRepository.class);
    private final ScheduleAttendeeRepository attendees = mock(ScheduleAttendeeRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final AttachmentAssignmentPolicy attachments = mock(AttachmentAssignmentPolicy.class);
    private final List<Object> events = new ArrayList<>();
    private final ScheduleMapper mapper = new ScheduleMapperImpl();
    private final ScheduleService service = new ScheduleService(schedules, mapper, users, attachments, attendees, events::add);
    private final ScheduleAttendanceService attendance = new ScheduleAttendanceService(schedules, attendees, users, events::add);

    /** 다음 달 어느 월요일이라 언제 돌려도 아직 끝나지 않았다. */
    private final LocalDate monday = LocalDate.now(ServiceTime.clock()).plusDays(30)
            .with(java.time.temporal.TemporalAdjusters.next(DayOfWeek.MONDAY));
    private final Map<Long, Schedule> rows = new TreeMap<>();
    private final Map<Long, List<ScheduleAttendee>> invited = new TreeMap<>();

    @BeforeEach
    void setUp() {
        lenient().when(users.findEsntlIdByUserId("owner")).thenReturn(Optional.of("OWNER"));
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("SCHEDULE_READ"), anyCollection()))
                .thenAnswer(invocation -> List.copyOf(invocation.<Collection<String>>getArgument(1)));
        for (String id : List.of("OWNER", "A", "B", "C", "MANAGER")) {
            lenient().when(users.findByEsntlIdForUpdate(id)).thenReturn(Optional.of(User.builder().userId(id.toLowerCase())
                    .pswd("x").esntlId(id).userNm(id).userSttsCd("P").build()));
        }
        LongStream.rangeClosed(1, 4).forEach(sn -> given(sn, "A", "B"));
        lenient().when(schedules.findById(anyLong())).thenAnswer(call -> Optional.ofNullable(rows.get(call.<Long>getArgument(0))));
        lenient().when(schedules.findBySchdlSnInOrderBySchdlSnAsc(anyCollection())).thenAnswer(call ->
                rows.values().stream().filter(row -> call.<Collection<Long>>getArgument(0).contains(row.getSchdlSn())).toList());
        lenient().when(schedules.findOccurrences(anyCollection())).thenAnswer(call -> rows.values().stream()
                .filter(row -> call.<Collection<Long>>getArgument(0).contains(row.getSchdlSn())).map(ScheduleRepository.Occurrence::of).toList());
        lenient().when(schedules.findByReptSchdlSnAndSchdlSnGreaterThanEqualOrderBySchdlSnAsc(anyLong(), anyLong())).thenAnswer(call ->
                rows.values().stream().filter(row -> call.<Long>getArgument(0).equals(row.getReptSchdlSn())
                        && row.getSchdlSn() >= call.<Long>getArgument(1)).toList());
        lenient().when(schedules.findAttachmentsOf(anyCollection())).thenAnswer(call -> rows.values().stream()
                .filter(row -> call.<Collection<Long>>getArgument(0).contains(row.getSchdlSn())).map(Schedule::getAtchFileSn)
                .filter(java.util.Objects::nonNull).distinct().toList());
        lenient().when(attendees.findAttendeeIds(anyLong())).thenAnswer(call -> idsOf(call.getArgument(0)));
        lenient().when(attendees.findAttendeeIdsIn(anyCollection())).thenAnswer(call ->
                call.<Collection<Long>>getArgument(0).stream().flatMap(sn -> idsOf(sn).stream()).distinct().toList());
        lenient().when(attendees.findBySchedules(anyCollection())).thenAnswer(call ->
                call.<Collection<Long>>getArgument(0).stream().sorted().flatMap(sn -> invited.getOrDefault(sn, List.of()).stream()).toList());
        lenient().when(attendees.findAttendeesOf(anyCollection())).thenAnswer(call -> call.<Collection<Long>>getArgument(0).stream()
                .flatMap(sn -> invited.getOrDefault(sn, List.of()).stream())
                .map(row -> new AttendeeOf(row.getId().getSchdlSn(), row.esntlId(), row.getAtndRspnsCd())).toList());
        lenient().when(attendees.existsById(any())).thenAnswer(call -> {
            ScheduleAttendeeId id = call.getArgument(0);
            return idsOf(id.getSchdlSn()).contains(id.getUserInsdIdntfr());
        });
        lenient().when(attendees.countBySchedules(anyCollection())).thenAnswer(call -> call.<Collection<Long>>getArgument(0).stream()
                .map(sn -> new ScheduleAttendeeRepository.AttendeeCount(sn, (long) idsOf(sn).size())).toList());
        lenient().when(attendees.findResponses(anyCollection(), any())).thenAnswer(call -> call.<Collection<Long>>getArgument(0).stream()
                .flatMap(sn -> invited.getOrDefault(sn, List.of()).stream()).filter(row -> row.esntlId().equals(call.getArgument(1)))
                .map(row -> new ScheduleAttendeeRepository.ResponseOf(row.getId().getSchdlSn(), row.getAtndRspnsCd())).toList());
        lenient().when(attendees.findById(any())).thenAnswer(call -> {
            ScheduleAttendeeId id = call.getArgument(0);
            return invited.getOrDefault(id.getSchdlSn(), List.of()).stream().filter(row -> row.getId().equals(id)).findFirst();
        });
        signIn("owner", "OWNER", "USER");
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static void signIn(String loginId, String esntlId, String role) {
        SecurityContextHolder.getContext().setAuthentication(AuthorizationTestPrincipal.authentication(loginId, esntlId, role));
    }

    private void given(long sn, String... attendeeIds) {
        String ymd = monday.plusWeeks(sn - 1).format(YMD);
        Schedule row = Schedule.builder().schdlSn(sn).schdlNm("주간 회의").schdlSeCd("2").schdlDeptId("D1").schdlBgngYmd(ymd)
                .schdlEndYmd(ymd).schdlPlcNm("대회의실").schdlPicId("owner").atchFileSn(7L).build();
        row.setFrstRgtrId("owner");
        row.changeTimes("1400", "1500");
        row.changeReminder("MIN30", monday.plusWeeks(sn - 1).atTime(13, 30));
        row.joinRepeat(1L);
        ReflectionTestUtils.setField(row, "version", 3);
        rows.put(sn, row);
        invited.put(sn, Arrays.stream(attendeeIds).map(id -> ScheduleAttendee.invite(sn, id)).toList());
    }

    private List<String> idsOf(Long sn) {
        return invited.getOrDefault(sn, List.of()).stream().map(ScheduleAttendee::esntlId).toList();
    }

    private String day(int week) {
        return monday.plusWeeks(week).format(YMD);
    }

    /** 첫 회차를 연 화면이 그대로 보내는 내용. */
    private ScheduleDto.ScheduleDtoBuilder form() {
        return ScheduleDto.builder().schdlNm("주간 회의").schdlSeCd("2").schdlBgngYmd(day(0)).schdlEndYmd(day(0)).schdlBgngHm("1400")
                .schdlEndHm("1500").schdlPlcNm("대회의실").bfhdNotiSeCd("MIN30").attendeeIds(List.of("A", "B")).atchFileSn(7L).version(3);
    }

    private static List<ScheduleOccurrenceDto> pick(long... numbers) {
        return Arrays.stream(numbers).mapToObj(sn -> new ScheduleOccurrenceDto(sn, 3)).toList();
    }

    /** 참석자가 상세에서 읽은 회차와 그때의 내 답. */
    private static List<ScheduleInvitationDto> seen(String answer, long... numbers) {
        return Arrays.stream(numbers).mapToObj(sn -> new ScheduleInvitationDto(sn, 3, null, answer)).toList();
    }

    private void ended(long sn) {
        ReflectionTestUtils.setField(rows.get(sn), "schdlBgngYmd", "20200106");
        ReflectionTestUtils.setField(rows.get(sn), "schdlEndYmd", "20200106");
    }

    private List<Tuple> notices() {
        assertThat(events).map(NotificationRequestedEvent.class::cast).allSatisfy(event -> assertThat(event.topic().code())
                .isEqualTo(event.title().equals("참석자가 불참으로 답했습니다") ? "SCHDL_ANSWER" : "SCHDL_CHANGE"));
        return events.stream().map(NotificationRequestedEvent.class::cast)
                .map(event -> tuple(event.receiverEsntlId(), event.title(), event.content(), event.linkUrl())).toList();
    }

    private String at(int week, String times) {
        return " (" + monday.plusWeeks(week) + " " + times + ")";
    }

    private static void assertCode(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, CommonErrorCode code) {
        assertThatThrownBy(call).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }

    // ---- 등록

    private List<Schedule> register(ScheduleRepeatDto repeat) {
        List<Schedule> saved = new ArrayList<>();
        AtomicLong next = new AtomicLong(100);
        when(schedules.save(any())).thenAnswer(call -> {
            Schedule entity = call.getArgument(0);
            ReflectionTestUtils.setField(entity, "schdlSn", next.getAndIncrement());
            saved.add(entity);
            return entity;
        });
        assertThat(service.createSchedule("owner", form().version(null).repeat(repeat).build())).isEqualTo(100L);
        return saved;
    }

    @Test
    @DisplayName("회차마다 일정을 만들어 첫 회차의 번호로 묶고, 참석자마다 초대는 하나만 보낸다")
    void registersEveryOccurrence() {
        List<Schedule> saved = register(new ScheduleRepeatDto("WEEK", 1, List.of(DayOfWeek.MONDAY), day(2)));

        assertThat(saved).extracting(Schedule::getSchdlBgngYmd, Schedule::getSchdlEndYmd, Schedule::getReptSchdlSn, Schedule::getNotiPrnmntDt)
                .containsExactly(
                        tuple(day(0), day(0), 100L, monday.atTime(13, 30)),
                        tuple(day(1), day(1), 100L, monday.plusWeeks(1).atTime(13, 30)),
                        tuple(day(2), day(2), 100L, monday.plusWeeks(2).atTime(13, 30)));
        assertThat(notices()).containsExactly(
                tuple("A", "일정에 초대되었습니다", "주간 회의" + at(0, "14:00~15:00") + " 외 2회", "/smart-toolkit/schedule/100"),
                tuple("B", "일정에 초대되었습니다", "주간 회의" + at(0, "14:00~15:00") + " 외 2회", "/smart-toolkit/schedule/100"));
    }

    @Test
    @DisplayName("반복하지 않는 일정은 묶지 않는다")
    void singleScheduleHasNoGroup() {
        assertThat(register(null)).singleElement().extracting(Schedule::getReptSchdlSn).isNull();
    }

    @ParameterizedTest
    @CsvSource(nullValues = "-", value = {
            "WEEK, TUESDAY, 14, 요일에 시작일의 요일", "WEEK, -, 14, 요일에 시작일의 요일",
            "DAY, -, 366, 1년 안", "DAY, -, -1, 1년 안", "WEEK, MONDAY, 6, 되풀이되는 날이 없습니다", "DAY, -, 100, 100회까지"})
    @DisplayName("시작일과 맞지 않는 요일, 1년을 넘는 기간, 한 번뿐이거나 100회를 넘는 반복은 400 이다")
    void rejectsUnusableRules(String unit, DayOfWeek weekday, int lastAfterDays, String message) {
        var repeat = new ScheduleRepeatDto(unit, 1, weekday == null ? null : List.of(weekday), monday.plusDays(lastAfterDays).format(YMD));
        assertThatThrownBy(() -> service.createSchedule("owner", form().repeat(repeat).build()))
                .isInstanceOf(BusinessException.class).hasMessageContaining(message)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verify(schedules, never()).save(any());
    }

    @Test
    @DisplayName("회차를 옮긴 날짜가 저장할 수 있는 해를 넘으면 400 이다")
    void rejectsDatesBeyondTheLastYear() {
        var form = form().schdlBgngYmd("99981231").schdlEndYmd("99991231").repeat(new ScheduleRepeatDto("DAY", 1, null, "99990101")).build();
        assertCode(() -> service.createSchedule("owner", form), CommonErrorCode.INVALID_INPUT_VALUE);
    }

    // ---- 함께 고치기

    @Test
    @DisplayName("고른 회차에만 같은 내용을 쓰고 날짜는 같은 날수만큼 옮기며, 사람마다 알림 하나를 보낸다")
    void updatesChosenOccurrencesTogether() {
        invited.get(3L).getFirst().respond("ACCEPT", ServiceTime.now());
        String tuesday = monday.plusDays(1).format(YMD);

        service.updateFollowing(1L, "owner", form().schdlBgngYmd(tuesday).schdlEndYmd(tuesday).schdlBgngHm("1600").schdlEndHm("1700")
                .attendeeIds(List.of("A", "C")).build(), pick(3, 4));

        assertThat(rows.values()).extracting(Schedule::getSchdlBgngYmd, Schedule::getSchdlEndYmd, Schedule::getSchdlBgngHm, Schedule::getNotiPrnmntDt)
                .containsExactly(
                        tuple(tuesday, tuesday, "1600", monday.plusDays(1).atTime(15, 30)),
                        tuple(day(1), day(1), "1400", monday.plusWeeks(1).atTime(13, 30)),
                        tuple(monday.plusDays(15).format(YMD), monday.plusDays(15).format(YMD), "1600", monday.plusDays(15).atTime(15, 30)),
                        tuple(monday.plusDays(22).format(YMD), monday.plusDays(22).format(YMD), "1600", monday.plusDays(22).atTime(15, 30)));
        assertThat(invited.get(3L).getFirst().getAtndRspnsCd()).as("바뀐 시각에 대한 답은 다시 받는다").isEqualTo("WAIT");
        String after = "주간 회의 (" + monday.plusDays(1) + " 16:00~17:00) 외 2회";
        assertThat(notices()).containsExactly(
                tuple("A", "일정의 날짜나 시각이 바뀌었습니다", after, "/smart-toolkit/schedule/1"),
                tuple("C", "일정에 초대되었습니다", after, "/smart-toolkit/schedule/1"),
                tuple("B", "일정 참석자에서 제외되었습니다", "주간 회의" + at(0, "14:00~15:00") + " 외 2회", "/smart-toolkit/schedule"));
    }

    @Test
    @DisplayName("공유 범위를 부서로 바꾸면 함께 고친 회차도 등록자의 지금 부서에 공유한다")
    void sharesEveryOccurrenceWithTheSameDepartment() {
        when(users.findByUserId("owner")).thenReturn(Optional.of(User.builder().userId("owner").pswd("x").esntlId("OWNER").ognzId("D9").build()));

        service.updateFollowing(1L, "owner", form().schdlSeCd("1").build(), pick(2));

        assertThat(rows.values()).extracting(Schedule::getSchdlSeCd, Schedule::getSchdlDeptId)
                .containsExactly(tuple("1", "D9"), tuple("1", "D9"), tuple("2", "D1"), tuple("2", "D1"));
    }

    @Test
    @DisplayName("첨부를 바꾸면 놓은 묶음은 모두 쓴 뒤에 한 번만 정리한다")
    void releasesTheOldAttachmentOnce() {
        service.updateFollowing(1L, "owner", form().atchFileSn(9L).build(), pick(2, 3, 4));

        assertThat(rows.values()).extracting(Schedule::getAtchFileSn).containsOnly(9L);
        InOrder order = inOrder(attachments, schedules);
        order.verify(attachments).assertAssignable(9L);
        order.verify(attachments).lockMastersInOrder(7L, 9L);
        order.verify(schedules).flush();
        order.verify(attachments).releaseIfUnreferenced(7L);
    }

    @ParameterizedTest
    @CsvSource({"이름, CONCURRENT_MODIFICATION", "부서, CONCURRENT_MODIFICATION", "참석자, CONCURRENT_MODIFICATION", "버전, CONCURRENT_MODIFICATION",
            "끝난 회차, CONCURRENT_MODIFICATION", "다른 반복, CONCURRENT_MODIFICATION", "앞 회차, CONCURRENT_MODIFICATION", "없는 회차, CONCURRENT_MODIFICATION"})
    @DisplayName("내용이나 버전이 다르거나, 같은 반복의 뒤 회차가 아니면 하나도 바꾸지 않는다")
    void rejectsAnythingNotAsSeen(String what, CommonErrorCode code) {
        long opened = 2;
        List<ScheduleOccurrenceDto> chosen = pick(3, 4);
        switch (what) {
            case "이름" -> ReflectionTestUtils.setField(rows.get(4L), "schdlNm", "따로 고친 회의");
            case "부서" -> rows.get(4L).shareWithDepartment("D2");
            case "참석자" -> given(4, "A");
            case "버전" -> ReflectionTestUtils.setField(rows.get(4L), "version", 4);
            case "끝난 회차" -> ended(4);
            case "다른 반복" -> rows.get(4L).joinRepeat(9L);
            case "앞 회차" -> chosen = pick(1, 3);
            default -> chosen = pick(3, 5);
        }
        List<ScheduleOccurrenceDto> sent = chosen;

        assertCode(() -> service.updateFollowing(opened, "owner", form().schdlNm("바뀌면 안 됨").schdlBgngYmd(day(1)).schdlEndYmd(day(1)).build(), sent), code);

        assertThat(rows.values()).extracting(Schedule::getSchdlNm).doesNotContain("바뀌면 안 됨");
        assertThat(events).isEmpty();
    }

    @Test
    @DisplayName("한 번짜리 일정에는 이후 회차가 없고, 수정에 반복 규칙을 실으면 400 이다")
    void singleScheduleHasNoFollowing() {
        rows.get(1L).joinRepeat(null);
        assertCode(() -> service.updateFollowing(1L, "owner", form().build(), pick(2)), CommonErrorCode.CONCURRENT_MODIFICATION);
        assertCode(() -> service.updateSchedule(1L, "owner", form().repeat(new ScheduleRepeatDto("DAY", 1, null, day(1))).build()),
                CommonErrorCode.INVALID_INPUT_VALUE);
    }

    // ---- 함께 지우기

    @Test
    @DisplayName("내용이 달라진 회차도 함께 지우고, 회차마다 다른 첨부를 모두 정리하며, 취소는 사람마다 하나만 알린다")
    void deletesFollowingTogether() {
        given(3, "B", "C");
        ReflectionTestUtils.setField(rows.get(3L), "atchFileSn", 8L);
        invited.get(4L).get(1).respond("DECLINE", ServiceTime.now());

        service.deleteFollowing(2L, 3, pick(3, 4));

        for (long sn : List.of(2L, 3L, 4L)) {
            verify(schedules).delete(rows.get(sn));
        }
        verify(schedules, never()).delete(rows.get(1L));
        verify(attachments).releaseIfUnreferenced(7L);
        verify(attachments).releaseIfUnreferenced(8L);
        assertThat(notices()).as("불참한 회차는 세지 않고, 저마다 참석하던 가장 이른 회차를 싣는다").containsExactlyInAnyOrder(
                tuple("A", "일정이 취소되었습니다", "주간 회의" + at(1, "14:00~15:00") + " 외 1회", "/smart-toolkit/schedule"),
                tuple("B", "일정이 취소되었습니다", "주간 회의" + at(1, "14:00~15:00") + " 외 1회", "/smart-toolkit/schedule"),
                tuple("C", "일정이 취소되었습니다", "주간 회의" + at(2, "14:00~15:00"), "/smart-toolkit/schedule"));
    }

    @Test
    @DisplayName("화면을 연 뒤 끝난 회차가 있으면 함께 지우지 않는다")
    void keepsWhatEndedAfterTheScreenOpened() {
        ended(4);

        assertCode(() -> service.deleteFollowing(1L, 3, pick(2, 4)), CommonErrorCode.CONCURRENT_MODIFICATION);

        verify(schedules, never()).delete(any());
    }

    @Test
    @DisplayName("전사 회차가 섞였는데 대행 권한이 없으면 첨부를 준비하거나 사람을 세기 전에 403 이다")
    void refusesCompanyWideBeforeAnythingElse() {
        LongStream.rangeClosed(2, 4).forEach(sn -> given(sn, LongStream.range(0, 120).mapToObj(n -> sn + "-" + n).toArray(String[]::new)));
        ReflectionTestUtils.setField(rows.get(4L), "schdlSeCd", "3");

        assertCode(() -> service.deleteFollowing(1L, 3, pick(2, 3, 4)), CommonErrorCode.ACCESS_DENIED);

        verify(schedules, never()).findAttachmentsOf(anyCollection());
        verify(schedules, never()).refreshForUpdate(any());
    }

    @Test
    @DisplayName("한 번에 잠글 사람이 너무 많으면 아무도 잠그지 않고 거절한다")
    void refusesTooManyPeople() {
        LongStream.rangeClosed(2, 4).forEach(sn -> given(sn, LongStream.range(0, 120).mapToObj(n -> sn + "-" + n).toArray(String[]::new)));

        assertCode(() -> service.deleteFollowing(1L, 3, pick(2, 3, 4)), CommonErrorCode.INVALID_INPUT_VALUE);

        verify(users, never()).findByEsntlIdForUpdate(any());
        verify(schedules, never()).delete(any());
    }

    // ---- 권한과 상세

    @ParameterizedTest
    @CsvSource({
            "SCHEDULE_UPDATE_ALL SCHEDULE_DELETE_ALL SCHEDULE_READ, false",
            "SCHEDULE_UPDATE_ALL SCHEDULE_DELETE_ALL SCHEDULE_READ_ALL, false",
            "SCHEDULE_READ SCHEDULE_READ_ALL, false",
            "SCHEDULE_UPDATE_ALL SCHEDULE_DELETE_ALL SCHEDULE_READ SCHEDULE_READ_ALL, true"})
    @DisplayName("등록자가 아니면 조회·대행·전체 조회 권한이 모두 있어야 이후 회차를 함께 바꾼다")
    void delegatesMustSeeTheWholeRepeat(String permissions, boolean allowed) {
        signInWith("manager", "MANAGER", permissions.split(" "));

        if (allowed) {
            service.updateFollowing(1L, "manager", form().schdlPlcNm("소회의실").build(), pick(2));
            assertThat(rows.get(2L).getSchdlPlcNm()).isEqualTo("소회의실");
            ReflectionTestUtils.setField(rows.get(1L), "version", 3);
            service.deleteFollowing(1L, 3, pick(2));
            verify(schedules).delete(rows.get(2L));
        } else {
            assertCode(() -> service.updateFollowing(1L, "manager", form().build(), pick(2)), CommonErrorCode.ACCESS_DENIED);
            assertCode(() -> service.deleteFollowing(1L, 3, pick(2)), CommonErrorCode.ACCESS_DENIED);
            verify(schedules, never()).refreshForUpdate(any());
        }
    }

    private static void signInWith(String loginId, String esntlId, String... permissions) {
        var principal = nuri.foundation.security.service.CustomUserDetails.builder().userId(loginId).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @Test
    @DisplayName("상세의 이후 회차는 등록자에게만 모두 싣고, 내용이 같은지와 끝난 회차를 가린다")
    void detailListsFollowingForTheRegistrar() {
        ReflectionTestUtils.setField(rows.get(3L), "schdlPlcNm", "소회의실");
        ended(4);

        ScheduleDto detail = service.getSchedule(1L);

        assertThat(detail.getRepeated()).isTrue();
        assertThat(detail.getFollowing()).containsExactly(new ScheduleFollowingDto(2L, 3, day(1), "1400", true),
                new ScheduleFollowingDto(3L, 3, day(2), "1400", false));
        assertThat(detail.getFollowingInvitations()).isNull();
    }

    @Test
    @DisplayName("참석자의 상세에는 자기가 참석자이고 시각이 같으며 같은 답을 옮길 수 있는 회차만 싣는다")
    void detailListsOnlyMyInvitations() {
        given(2, "B");
        rows.get(3L).changeTimes("1600", "1700");
        signIn("a", "A", "USER");

        ScheduleDto detail = service.getSchedule(1L);

        assertThat(detail.getFollowing()).as("다른 회차가 있다는 것을 알리지 않는다").isNull();
        assertThat(detail.getFollowingInvitations()).containsExactly(new ScheduleInvitationDto(4L, 3, day(3), "WAIT"));

        invited.get(4L).getFirst().respond("DECLINE", ServiceTime.now());
        assertThat(service.getSchedule(1L).getFollowingInvitations()).as("다르게 답한 회차는 옮기지 않는다").isEmpty();
    }

    // ---- 함께 답하기

    @Test
    @DisplayName("고른 회차에 같은 답을 하고, 새로 불참한 회차만 세어 등록자에게 한 번 알린다")
    void answersFollowingTogether() {
        signIn("a", "A", "USER");
        invited.get(1L).getFirst().respond("DECLINE", ServiceTime.now());

        attendance.respondFollowing(1L, "DECLINE", 3, "DECLINE", seen("WAIT", 2, 4));

        assertThat(invited.values()).extracting(row -> row.getFirst().getAtndRspnsCd()).containsExactly("DECLINE", "DECLINE", "WAIT", "DECLINE");
        assertThat(notices()).containsExactly(
                tuple("OWNER", "참석자가 불참으로 답했습니다", "주간 회의" + at(1, "14:00~15:00") + " 외 1회", "/smart-toolkit/schedule/2"));
        InOrder order = inOrder(users, schedules);
        order.verify(users).findByEsntlIdForUpdate("A");
        order.verify(users).findByEsntlIdForUpdate("OWNER");
        order.verify(schedules).refreshForUpdate(rows.get(1L));
        order.verify(schedules).findBySchdlSnInOrderBySchdlSnAsc(List.of(2L, 4L));
    }

    @Test
    @DisplayName("일정을 기다리는 사이 끝난 회차에는 답하지 않는다")
    void doesNotAnswerWhatEndedWhileWaiting() {
        signIn("a", "A", "USER");
        AtomicReference<LocalDateTime> now = new AtomicReference<>(ServiceTime.now());
        when(schedules.findBySchdlSnInOrderBySchdlSnAsc(anyCollection())).thenAnswer(call -> {
            now.set(monday.plusWeeks(1).atTime(15, 1));
            return List.of(rows.get(2L));
        });
        try (var time = mockStatic(ServiceTime.class, CALLS_REAL_METHODS)) {
            time.when(ServiceTime::now).thenAnswer(call -> now.get());
            assertCode(() -> attendance.respondFollowing(1L, "DECLINE", 3, "WAIT", seen("WAIT", 2)), CommonErrorCode.CONCURRENT_MODIFICATION);
        }
        assertThat(invited.get(2L).getFirst().getAtndRspnsCd()).isEqualTo("WAIT");
        assertThat(events).isEmpty();
    }

    @Test
    @DisplayName("일정을 기다리는 사이 지금 일정의 참석자에서 빠졌어도 이후 일정이 바뀌었다고만 알린다")
    void doesNotTellWhyTheAnswerWasRefusedAfterWaiting() {
        signIn("a", "A", "USER");
        doAnswer(call -> {
            given(1, "B");
            return null;
        }).when(schedules).refreshForUpdate(rows.get(1L));

        assertCode(() -> attendance.respondFollowing(1L, "DECLINE", 3, "WAIT", seen("WAIT", 2)), CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(invited.get(2L).getFirst().getAtndRspnsCd()).isEqualTo("WAIT");
        assertThat(events).isEmpty();
    }

    @ParameterizedTest
    @CsvSource({"시각", "버전", "지금 일정의 버전", "다른 답", "다르게 답해 둔 회차", "끝난 회차", "다른 창의 답", "참석자 아님", "없는 회차",
            "지금 일정의 참석자 아님", "앞 회차"})
    @DisplayName("그 사이 시각이나 답이 바뀐 회차가 있으면 같은 말로 거절하고, 초대받지 않은 회차는 잠그지도 않는다")
    void rejectsChangedInvitations(String what) {
        signIn("a", "A", "USER");
        switch (what) {
            case "시각" -> rows.get(2L).changeTimes("1600", "1700");
            case "버전" -> ReflectionTestUtils.setField(rows.get(2L), "version", 4);
            case "지금 일정의 버전" -> ReflectionTestUtils.setField(rows.get(1L), "version", 4);
            case "지금 일정의 참석자 아님" -> given(1, "B");
            case "앞 회차" -> { }
            case "다르게 답해 둔 회차" -> invited.get(2L).getFirst().respond("ACCEPT", ServiceTime.now());
            case "다른 답" -> invited.get(2L).getFirst().respond("DECLINE", ServiceTime.now());
            case "끝난 회차" -> ended(2);
            case "다른 창의 답" -> List.of(1L, 2L).forEach(sn -> invited.get(sn).getFirst().respond("ACCEPT", ServiceTime.now()));
            case "참석자 아님" -> given(2, "B");
            default -> rows.remove(2L);
        }
        if (what.equals("없는 회차")) invited.remove(2L);
        List<String> before = invited.values().stream().map(row -> row.getFirst().getAtndRspnsCd()).toList();

        // 다르게 답해 둔 회차는 화면이 보내지 않지만, 실제 답을 그대로 실어 보내도 옮기지 않아야 한다.
        List<ScheduleInvitationDto> sent = seen(what.startsWith("다르게") ? "ACCEPT" : "WAIT", what.equals("앞 회차") ? 1 : 2);
        assertThatThrownBy(() -> attendance.respondFollowing(what.equals("앞 회차") ? 2L : 1L, "DECLINE", 3, "WAIT", sent)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION)
                .hasMessage("이후 일정이 그 사이 바뀌었습니다. 저장하지 않았으니 다시 불러온 뒤 확인해 주세요.");

        assertThat(invited.values()).extracting(row -> row.getFirst().getAtndRspnsCd()).isEqualTo(before);
        assertThat(events).isEmpty();
        if (what.endsWith("아님") || what.startsWith("없는") || what.startsWith("앞")) {
            verify(schedules, never()).refreshForUpdate(any());
            verify(schedules, never()).findBySchdlSnInOrderBySchdlSnAsc(anyCollection());
        }
    }
}
