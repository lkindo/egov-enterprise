package nuri.business.service.schedule;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeId;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.support.AuthorizationTestPrincipal;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.InOrder;
import org.springframework.orm.ObjectRetrievalFailureException;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

@DisplayName("일정 참석 응답")
class ScheduleAttendanceServiceTest {

    private final ScheduleRepository schedules = mock(ScheduleRepository.class);
    private final ScheduleAttendeeRepository attendees = mock(ScheduleAttendeeRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final List<Object> events = new ArrayList<>();
    private final ScheduleAttendanceService service = new ScheduleAttendanceService(schedules, attendees, users, events::add);

    private Schedule schedule;
    private ScheduleAttendee mine;

    @BeforeEach
    void setUp() {
        schedule = Schedule.builder().schdlSn(1L).schdlNm("주간 회의").schdlSeCd("2").schdlBgngYmd("29991224").build();
        schedule.setFrstRgtrId("owner");
        schedule.changeTimes("1400", "1500");
        ReflectionTestUtils.setField(schedule, "version", 3);
        mine = ScheduleAttendee.invite(1L, "A");
        lenient().when(schedules.findById(1L)).thenReturn(Optional.of(schedule));
        lenient().when(attendees.findById(new ScheduleAttendeeId(1L, "A"))).thenReturn(Optional.of(mine));
        lenient().when(users.findEsntlIdByUserId("owner")).thenReturn(Optional.of("OWNER"));
        lenient().when(users.findByEsntlIdForUpdate("OWNER")).thenReturn(Optional.of(user("OWNER")));
        lenient().when(users.findByEsntlId("A")).thenReturn(Optional.of(user("A")));
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("SCHEDULE_READ"), anyCollection())).thenReturn(List.of("OWNER"));
        SecurityContextHolder.getContext().setAuthentication(AuthorizationTestPrincipal.authentication("attendee", "A", "USER"));
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static User user(String esntlId) {
        return User.builder().userId(esntlId.toLowerCase()).pswd("x").esntlId(esntlId).userNm("이름" + esntlId).userSttsCd("P").build();
    }

    private void assertFails(CommonErrorCode code, String response, Integer version) {
        assertThatThrownBy(() -> service.respond(1L, response, version)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", code);
        assertThat(events).isEmpty();
    }

    @Test
    @DisplayName("불참은 등록자에게 누가 답했는지 알리고, 참석은 알리지 않는다")
    void onlyDeclineReachesTheRegistrar() {
        service.respond(1L, "ACCEPT", 3);
        assertThat(mine.getAtndRspnsCd()).isEqualTo("ACCEPT");
        assertThat(mine.getRspnsDt()).isNotNull();
        assertThat(events).isEmpty();

        service.respond(1L, "DECLINE", 3);
        assertThat(events).singleElement().isInstanceOfSatisfying(NotificationRequestedEvent.class, event -> {
            assertThat(event.receiverEsntlId()).isEqualTo("OWNER");
            assertThat(event.content()).isEqualTo("주간 회의 (2999-12-24 14:00~15:00) · 이름A");
            assertThat(event.linkUrl()).isEqualTo("/smart-toolkit/schedule/1");
        });
    }

    @Test
    @DisplayName("같은 답을 다시 보내면 아무것도 바꾸지 않는다")
    void repeatedAnswerChangesNothing() {
        LocalDateTime before = LocalDateTime.of(2026, 1, 1, 9, 0);
        mine.respond("DECLINE", before);

        service.respond(1L, "DECLINE", 3);

        assertThat(mine.getRspnsDt()).isEqualTo(before);
        assertThat(events).isEmpty();
    }

    @Test
    @DisplayName("참석자가 아닌 등록자와 관리자의 응답은 403 이다")
    void onlyAttendeesAnswer() {
        for (String[] person : new String[][] {{"owner", "OWNER", "USER"}, {"admin", "ADMIN", "ADMIN"}}) {
            SecurityContextHolder.getContext().setAuthentication(
                    AuthorizationTestPrincipal.authentication(person[0], person[1], person[2]));
            assertFails(CommonErrorCode.ACCESS_DENIED, "ACCEPT", 3);
        }
    }

    @ParameterizedTest
    @CsvSource(nullValues = "NULL", value = {"2, CONCURRENT_MODIFICATION", "NULL, INVALID_INPUT_VALUE"})
    @DisplayName("읽은 버전이 다르면 409, 없으면 400 이다")
    void staleAnswerIsRejected(Integer version, CommonErrorCode code) {
        assertFails(code, "ACCEPT", version);
        assertThat(mine.getAtndRspnsCd()).isEqualTo("WAIT");
    }

    @Test
    @DisplayName("일정을 잠근 뒤의 버전으로 판정하고, 참석자 행은 잠근 뒤에 읽는다")
    void checksTheVersionAfterLocking() {
        doAnswer(invocation -> {
            ReflectionTestUtils.setField(schedule, "version", 4);
            return null;
        }).when(schedules).refreshForUpdate(schedule);

        assertFails(CommonErrorCode.CONCURRENT_MODIFICATION, "DECLINE", 3);

        InOrder order = inOrder(users, schedules, attendees);
        order.verify(users).findByEsntlIdForUpdate("OWNER");
        order.verify(schedules).refreshForUpdate(schedule);
        order.verify(attendees).findById(any());
    }

    @Test
    @DisplayName("기다리는 사이 지워진 일정은 404 이고, 이미 끝난 일정의 불참은 알리지 않는다")
    void missingOrPastSchedule() {
        ReflectionTestUtils.setField(schedule, "schdlBgngYmd", "20200101");
        service.respond(1L, "DECLINE", 3);
        assertThat(mine.declined()).isTrue();
        assertThat(events).isEmpty();

        doAnswer(invocation -> {
            throw new ObjectRetrievalFailureException(Schedule.class, 1L);
        }).when(schedules).refreshForUpdate(schedule);
        assertFails(CommonErrorCode.RESOURCE_NOT_FOUND, "ACCEPT", 3);
    }

    @Test
    @DisplayName("참석 응답은 사용자 행을 잠그지 않는다")
    void acceptLocksNobody() {
        service.respond(1L, "ACCEPT", 3);
        verify(users, never()).findByEsntlIdForUpdate(any());
    }
}
