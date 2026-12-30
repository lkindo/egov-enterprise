package nuri.business.service.reservation;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import nuri.business.domain.reservation.Reservation;
import nuri.business.domain.reservation.ReservationPeriod;
import nuri.business.domain.reservation.ReservationRepository;
import nuri.business.domain.reservation.ReservationResource;
import nuri.business.domain.reservation.ReservationResourceRepository;
import nuri.business.domain.reservation.ReservationResourceType;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.reservation.dto.ReservationCancelRequest;
import nuri.business.service.reservation.dto.ReservationDto;
import nuri.business.service.reservation.dto.ReservationRequest;
import nuri.business.service.reservation.dto.ReservationTimetableDto;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.InOrder;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** 예약의 규칙. 회의실 1·2 가 있고 A 가 내일 10시부터 12시까지 회의실 1 을 예약했다(1번 예약, 버전 3). */
@DisplayName("회의실·차량 예약")
class ReservationServiceTest {

    private final ReservationRepository reservations = mock(ReservationRepository.class);
    private final ReservationResourceRepository resources = mock(ReservationResourceRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final List<Object> events = new ArrayList<>();
    private final ReservationService service = new ReservationService(reservations, resources, users, events::add);

    private final LocalDate today = ServiceTime.now().toLocalDate();
    private final LocalDateTime ten = today.plusDays(1).atTime(10, 0);
    private final Map<Long, ReservationResource> rooms = new TreeMap<>();
    private Reservation booked;

    @BeforeEach
    void setUp() {
        rooms.put(1L, room(1, "대회의실", true));
        rooms.put(2L, room(2, "소회의실", true));
        booked = reservation(1, "A", ten, ten.plusHours(2));
        lenient().when(resources.findByIdForUpdate(anyLong())).thenAnswer(call -> Optional.ofNullable(rooms.get(call.<Long>getArgument(0))));
        lenient().when(resources.findAllById(any())).thenAnswer(call -> {
            List<ReservationResource> found = new ArrayList<>();
            call.<Iterable<Long>>getArgument(0).forEach(sn -> found.add(rooms.get(sn)));
            return found;
        });
        lenient().when(reservations.findReference(1L)).thenReturn(Optional.of(new ReservationRepository.Reference(1L, "A", 1L)));
        lenient().when(reservations.findById(1L)).thenAnswer(call -> Optional.of(booked));
        lenient().when(reservations.findByIdForUpdate(1L)).thenAnswer(call -> Optional.of(booked));
        lenient().when(reservations.save(any())).thenAnswer(call -> {
            Reservation saved = call.getArgument(0);
            ReflectionTestUtils.setField(saved, "rsvtSn", 9L);
            return saved;
        });
        for (String id : List.of("A", "B", "M")) {
            User user = User.builder().userId(id.toLowerCase()).pswd("x").esntlId(id).userNm("이름" + id).userSttsCd("P").build();
            lenient().when(users.findByEsntlIdForUpdate(id)).thenReturn(Optional.of(user));
        }
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("RSVT_READ"), anyCollection()))
                .thenAnswer(call -> List.copyOf(call.<Collection<String>>getArgument(1)));
        signIn("A", "RSVT_READ", "RSVT_CREATE", "RSVT_UPDATE");
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static ReservationResource room(long sn, String name, boolean usable) {
        ReservationResource resource = ReservationResource.register(ReservationResourceType.ROOM, name, "본관", 10, null, usable);
        ReflectionTestUtils.setField(resource, "rsrcSn", sn);
        return resource;
    }

    private static Reservation reservation(long sn, String booker, LocalDateTime begin, LocalDateTime end) {
        Reservation reservation = Reservation.book(1L, booker, "인사 회의", new ReservationPeriod(begin, end));
        ReflectionTestUtils.setField(reservation, "rsvtSn", sn);
        ReflectionTestUtils.setField(reservation, "version", 3);
        return reservation;
    }

    private static void signIn(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static void signInAsManager() {
        signIn("M", "RSVT_READ", "RSVT_UPDATE", "RSVT_READ_ALL", "RSVT_UPDATE_ALL");
    }

    private ReservationRequest request(long room, LocalDateTime begin, LocalDateTime end) {
        return new ReservationRequest(room, " 주간 회의 ", begin, end, 3);
    }

    private static void assertCode(ThrowingCallable call, CommonErrorCode code) {
        assertThatThrownBy(call).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }

    // ---- 예약

    @Test
    @DisplayName("예약자는 로그인한 사람이고, 사용자와 자원을 차례로 잠근 뒤에 겹침을 본다")
    void booksForTheSignedInUser() {
        assertThat(service.createReservation(request(1, ten.plusHours(2), ten.plusHours(3)))).isEqualTo(9L);

        InOrder order = inOrder(users, resources, reservations);
        order.verify(users).findByEsntlIdForUpdate("A");
        order.verify(resources).findByIdForUpdate(1L);
        order.verify(reservations).existsOverlap(1L, ten.plusHours(2), ten.plusHours(3), -1L);
        order.verify(reservations).save(org.mockito.ArgumentMatchers.argThat(saved -> "A".equals(saved.getBkrId())
                && "주간 회의".equals(saved.getRsvtNm()) && Long.valueOf(1L).equals(saved.getRsrcSn())));
        assertThat(events).isEmpty();
    }

    @Test
    @DisplayName("겹치거나 사용하지 않는 자원이면 409, 없는 자원이면 404, 사용 중이 아닌 계정이면 401 이고 저장하지 않는다")
    void refusesWhatCannotBeBooked() {
        when(reservations.existsOverlap(anyLong(), any(), any(), anyLong())).thenReturn(true);
        assertCode(() -> service.createReservation(request(1, ten, ten.plusHours(1))), CommonErrorCode.RESOURCE_IN_USE);

        when(reservations.existsOverlap(anyLong(), any(), any(), anyLong())).thenReturn(false);
        rooms.put(1L, room(1, "대회의실", false));
        assertCode(() -> service.createReservation(request(1, ten, ten.plusHours(1))), CommonErrorCode.RESOURCE_IN_USE);
        assertCode(() -> service.createReservation(request(7, ten, ten.plusHours(1))), CommonErrorCode.RESOURCE_NOT_FOUND);

        when(users.findByEsntlIdForUpdate("A")).thenReturn(Optional.empty());
        assertCode(() -> service.createReservation(request(2, ten, ten.plusHours(1))), CommonErrorCode.UNAUTHORIZED);
        verify(reservations, never()).save(any());
    }

    @ParameterizedTest
    @CsvSource({
            "0, 0, 종료는 시작보다", "60, 0, 종료는 시작보다", "0, 20161, 14일까지",
            "259200, 259260, 180일 안", "-2880, 60, 180일 안"})
    @DisplayName("거꾸로 된 시간, 14일을 넘는 예약, 180일보다 먼 예약, 어제부터의 예약은 400 이다")
    void refusesUnusablePeriods(long beginAfterMinutes, long endAfterMinutes, String message) {
        LocalDateTime noon = today.plusDays(1).atTime(12, 0);
        assertThatThrownBy(() -> service.createReservation(request(1, noon.plusMinutes(beginAfterMinutes), noon.plusMinutes(endAfterMinutes))))
                .isInstanceOf(BusinessException.class).hasMessageContaining(message)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verify(reservations, never()).save(any());
    }

    @Test
    @DisplayName("오늘 이미 지난 시각부터 잡을 수 있지만 끝난 시간은 잡지 못하고, 초 단위는 받지 않는다")
    void booksARoomThatIsFreeNow() {
        LocalDateTime midnight = today.atStartOfDay();
        LocalDateTime end = ServiceTime.now().withSecond(0).withNano(0).plusMinutes(30);
        assertThat(service.createReservation(request(1, midnight, end))).isEqualTo(9L);
        assertCode(() -> service.createReservation(request(1, today.minusDays(1).atTime(9, 0), today.minusDays(1).atTime(10, 0))),
                CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.createReservation(request(1, ten.plusSeconds(1), ten.plusHours(1))), CommonErrorCode.INVALID_INPUT_VALUE);
    }

    // ---- 변경과 취소

    @Test
    @DisplayName("자원을 바꾸면 두 자원을 번호 순으로 잠그고, 겹침에서 자기 예약은 뺀다")
    void movesToAnotherRoom() {
        service.updateReservation(1L, request(2, ten, ten.plusHours(3)));

        InOrder order = inOrder(users, resources, reservations);
        order.verify(users).findByEsntlIdForUpdate("A");
        order.verify(resources).findByIdForUpdate(1L);
        order.verify(resources).findByIdForUpdate(2L);
        order.verify(reservations).findByIdForUpdate(1L);
        order.verify(reservations).existsOverlap(2L, ten, ten.plusHours(3), 1L);
        assertThat(booked.getRsrcSn()).isEqualTo(2L);
        assertThat(booked.getBkrId()).isEqualTo("A");
        assertThat(events).as("스스로 바꾼 일은 알리지 않는다").isEmpty();
    }

    @Test
    @DisplayName("이미 시작한 예약은 종료와 목적만 바꾸고, 며칠 전에 시작한 예약도 당길 수 있다")
    void shortensWhatHasStarted() {
        LocalDateTime begin = today.minusDays(3).atTime(9, 0);
        booked = reservation(1, "A", begin, today.plusDays(2).atTime(9, 0));
        LocalDateTime soon = ServiceTime.now().withSecond(0).withNano(0).plusMinutes(10);

        service.updateReservation(1L, request(1, begin, soon));
        assertThat(booked.getRsvtEndDt()).isEqualTo(soon);

        assertCode(() -> service.updateReservation(1L, request(1, begin.plusHours(1), soon)), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.updateReservation(1L, request(2, begin, soon)), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.updateReservation(1L, request(1, begin, today.minusDays(1).atTime(9, 0))), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.updateReservation(1L, request(1, begin, begin.plusDays(15))), CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @ParameterizedTest
    @CsvSource({"버전, CONCURRENT_MODIFICATION", "취소됨, RESOURCE_IN_USE", "끝남, RESOURCE_IN_USE", "지워짐, RESOURCE_NOT_FOUND"})
    @DisplayName("그 사이 바뀌었거나 취소됐거나 끝났거나 지워진 예약은 바꾸거나 취소하지 못한다")
    void refusesStaleReservations(String what, CommonErrorCode code) {
        switch (what) {
            case "버전" -> ReflectionTestUtils.setField(booked, "version", 4);
            case "취소됨" -> booked.cancel(ServiceTime.now(), null);
            case "끝남" -> booked = reservation(1, "A", today.minusDays(2).atTime(9, 0), today.minusDays(1).atTime(9, 0));
            default -> when(reservations.findByIdForUpdate(1L)).thenReturn(Optional.empty());
        }
        assertCode(() -> service.updateReservation(1L, request(1, ten, ten.plusHours(1))), code);
        assertCode(() -> service.cancelReservation(1L, new ReservationCancelRequest(3, null)), code);
    }

    @Test
    @DisplayName("사용하지 않는 자원의 예약도 취소할 수 있고 취소한 때가 남는다")
    void cancelsEvenWhenTheRoomIsClosed() {
        rooms.put(1L, room(1, "대회의실", false));
        service.cancelReservation(1L, new ReservationCancelRequest(3, " "));
        assertThat(booked.getRsvtRtrcnDt()).isNotNull();
        assertThat(booked.getRtrcnRsn()).isNull();
        assertThat(events).isEmpty();
    }

    @Test
    @DisplayName("예약 담당자는 사유를 적어야 남의 예약을 취소하고, 일시를 바꾸거나 취소하면 예약자에게 알린다")
    void managerActionsAreToldToTheBooker() {
        signInAsManager();
        service.updateReservation(1L, request(1, ten, ten.plusHours(1)));
        assertCode(() -> service.cancelReservation(1L, new ReservationCancelRequest(3, " ")), CommonErrorCode.INVALID_INPUT_VALUE);
        service.cancelReservation(1L, new ReservationCancelRequest(3, "시설 점검"));

        assertThat(booked.getBkrId()).isEqualTo("A");
        assertThat(events).map(NotificationRequestedEvent.class::cast).extracting(NotificationRequestedEvent::receiverEsntlId,
                NotificationRequestedEvent::title, NotificationRequestedEvent::linkUrl).containsExactly(
                org.assertj.core.api.Assertions.tuple("A", "예약이 바뀌었습니다", "/reservations/mine"),
                org.assertj.core.api.Assertions.tuple("A", "예약이 취소되었습니다", "/reservations/mine"));
        assertThat(((NotificationRequestedEvent) events.getLast()).content()).contains("대회의실", "10:00 ~ 11:00", "시설 점검");
        assertThat(events).allSatisfy(event -> assertThat(((NotificationRequestedEvent) event).topic().code()).isEqualTo("RSVT_CHANGE"));
        verify(users, never()).findByEsntlIdForUpdate("M");
    }

    @Test
    @DisplayName("담당자가 목적만 고치면 알리지 않고, 조회 권한을 잃은 예약자에게도 보내지 않는다")
    void doesNotTellWhatDoesNotMatter() {
        signInAsManager();
        service.updateReservation(1L, request(1, ten, ten.plusHours(2)));
        when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("RSVT_READ"), anyCollection())).thenReturn(List.of());
        service.cancelReservation(1L, new ReservationCancelRequest(3, "시설 점검"));
        assertThat(events).isEmpty();
    }

    // ---- 열람

    @ParameterizedTest
    @CsvSource({"RSVT_READ RSVT_UPDATE", "RSVT_READ RSVT_UPDATE RSVT_UPDATE_ALL"})
    @DisplayName("볼 권한이 없는 남의 예약은 없는 예약과 같은 404 이고 아무것도 잠그지 않는다")
    void hidesOthersReservations(String permissions) {
        signIn("B", permissions.split(" "));
        assertCode(() -> service.getReservation(1L), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> service.updateReservation(1L, request(1, ten, ten.plusHours(1))), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> service.cancelReservation(1L, new ReservationCancelRequest(3, "사유")), CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(users, never()).findByEsntlIdForUpdate(any());
        verify(resources, never()).findByIdForUpdate(any());
    }

    @Test
    @DisplayName("전체 조회만 가진 사람은 남의 예약을 보지만 바꾸지 못한다")
    void readerCannotChange() {
        signIn("B", "RSVT_READ", "RSVT_UPDATE", "RSVT_READ_ALL");
        ReservationDto seen = service.getReservation(1L);
        assertThat(seen.rsvtNm()).isEqualTo("인사 회의");
        assertThat(seen.mine()).isFalse();
        assertThat(seen.changeable()).isFalse();
        assertCode(() -> service.cancelReservation(1L, new ReservationCancelRequest(3, "사유")), CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("시간표에서 남의 예약은 시간만 보이고, 예약자와 목적은 본인과 전체 조회 권한자에게만 보인다")
    void timetableShowsOnlyWhenOthersAreBusy() {
        when(resources.findForTimetable(anyCollection())).thenReturn(List.copyOf(rooms.values()));
        when(reservations.findBookings(today.atStartOfDay(), today.plusDays(1).atStartOfDay())).thenReturn(List.of(
                new ReservationRepository.Booking(1L, 1L, "A", "이름A", "기획부", "인사 회의", ten, ten.plusHours(1)),
                new ReservationRepository.Booking(2L, 1L, "B", "이름B", "총무부", "감사 회의", ten.plusHours(1), ten.plusHours(2))));
        String ymd = today.toString().replace("-", "");

        ReservationTimetableDto mine = service.getTimetable(ymd);
        assertThat(mine.rows()).extracting(ReservationTimetableDto.Row::rsrcSn).containsExactly(1L, 2L);
        assertThat(mine.rows().getFirst().bookings()).containsExactly(
                new ReservationTimetableDto.Booking(1L, ten, ten.plusHours(1), "이름A", "기획부", "인사 회의", true),
                new ReservationTimetableDto.Booking(null, ten.plusHours(1), ten.plusHours(2), null, null, null, false));
        assertThat(mine.rows().getLast().bookings()).isEmpty();

        signIn("M", "RSVT_READ", "RSVT_READ_ALL");
        assertThat(service.getTimetable(ymd).rows().getFirst().bookings()).extracting(ReservationTimetableDto.Booking::rsvtNm)
                .containsExactly("인사 회의", "감사 회의");
        assertCode(() -> service.getTimetable(""), CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("내 예약 목록은 본인 범위 안에서 자원 구분·취소 여부·이스케이프 검색어를 전달한다")
    void filtersMyReservationsWithinOwnerScope() {
        var pageable = org.springframework.data.domain.PageRequest.of(0, 20);
        when(reservations.findUpcoming(eq("A"), any(), eq("ROOM"), eq("N"), eq("%100!%!_회의!!%"), eq(pageable)))
                .thenReturn(new org.springframework.data.domain.PageImpl<>(List.of(booked)));
        when(reservations.findPast(eq("A"), any(), eq("ALL"), eq("Y"), isNull(), eq(pageable)))
                .thenReturn(new org.springframework.data.domain.PageImpl<>(List.of()));

        assertThat(service.getMyReservations(false, ReservationResourceType.ROOM, false, " 100%_회의! ", pageable).getContent())
                .hasSize(1);
        assertThat(service.getMyReservations(true, null, true, "  ", pageable).getContent()).isEmpty();
        verify(reservations).findUpcoming(eq("A"), any(), eq("ROOM"), eq("N"), eq("%100!%!_회의!!%"), eq(pageable));
        verify(reservations).findPast(eq("A"), any(), eq("ALL"), eq("Y"), isNull(), eq(pageable));
    }
}
