package nuri.api.schema;

import nuri.business.service.reservation.ReservationResourceService;
import nuri.business.service.reservation.ReservationService;
import nuri.business.service.reservation.dto.ReservationCancelRequest;
import nuri.business.service.reservation.dto.ReservationDto;
import nuri.business.service.reservation.dto.ReservationRequest;
import nuri.business.service.reservation.dto.ReservationResourceDto;
import nuri.business.service.reservation.dto.ReservationResourceRequest;
import nuri.business.service.reservation.dto.ReservationTimetableDto;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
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
 * 회의실·차량 예약을 실제 PostgreSQL 에서 돌린다.
 *
 * <p>자원을 기다린 뒤의 겹침 조회가 방금 끝난 저장을 보는지, 여러 날 예약이 걸친 날마다 나오는지, 계정 삭제와 서로 기다리지 않는지는
 * 저장소를 대신하는 단위 시험이 보지 못한다.</p>
 */
@Tag("schema-validation")
@DisplayName("회의실·차량 예약의 동시성과 시간표")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class ReservationConcurrencyIntegrationTest {

    private static final String[] USER = {"RSVT_READ", "RSVT_CREATE", "RSVT_UPDATE"};
    private static final String[] MANAGER = {"RSVT_READ", "RSVT_CREATE", "RSVT_UPDATE", "RSVT_READ_ALL", "RSVT_UPDATE_ALL",
            "RSRC_READ", "RSRC_CREATE", "RSRC_UPDATE"};

    @Autowired private ReservationService service;
    @Autowired private ReservationResourceService resourceService;
    @Autowired private UserRepository users;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private String fixture;
    private String booker;
    private String other;
    private Long room;
    private LocalDate tomorrow;

    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "RV" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        booker = fixture + "A";
        other = fixture + "B";
        tomorrow = ServiceTime.now().toLocalDate().plusDays(1);
        List.of(booker, other).forEach(id -> jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', '시험 계정', 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, id.toLowerCase()));
        signIn(other, MANAGER);
        room = resourceService.createResource(resource("회의실", "Y", null));
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        jdbc.update("DELETE FROM tb_rsvt_info WHERE rsrc_sn IN (SELECT rsrc_sn FROM tb_rsrc_info WHERE rsrc_nm LIKE ?)", fixture + "%");
        jdbc.update("DELETE FROM tb_rsrc_info WHERE rsrc_nm LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?)", booker, other);
    }

    @Test
    @DisplayName("같은 시간을 동시에 예약하면 한 사람만 되고, 바로 이어지는 시간은 둘 다 된다")
    void onlyOneOfTwoOverlappingReservationsWins() throws Exception {
        RuntimeException outcome = whileFirstIsSaving(() -> {
            signIn(booker, USER);
            service.createReservation(at(10, 12));
        }, "tb_rsrc_info", () -> {
            signIn(other, USER);
            service.createReservation(at(11, 13));
        });

        assertThat(outcome).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        signIn(other, USER);
        assertThat(service.createReservation(at(12, 13))).isPositive();
        assertThat(service.createReservation(at(9, 10))).isPositive();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_rsvt_info WHERE rsrc_sn=?", Long.class, room)).isEqualTo(3);
    }

    @Test
    @DisplayName("자원은 검색어 없이도 나오고, 검색어의 와일드카드는 글자로 찾는다")
    void searchesResourcesByLiteralName() {
        Long percent = resourceService.createResource(resource("50%_할인!실", "Y", null));

        for (String nothing : new String[] {null, "", "  "}) {
            assertThat(resourceService.getResources(null, null, nothing, PageRequest.of(0, 1000))).extracting(ReservationResourceDto::rsrcSn)
                    .contains(room, percent);
        }
        assertThat(resourceService.getResources(null, null, fixture + "50%_", PageRequest.of(0, 10))).extracting(ReservationResourceDto::rsrcSn)
                .containsExactly(percent);
        assertThat(resourceService.getResources(null, null, "할인!", PageRequest.of(0, 10))).extracting(ReservationResourceDto::rsrcSn).contains(percent);
        assertThat(resourceService.getResources(null, null, fixture + "%실", PageRequest.of(0, 10))).isEmpty();
        assertThat(resourceService.getResources(nuri.business.domain.reservation.ReservationResourceType.ROOM, "Y", fixture + "50%_", PageRequest.of(0, 10)))
                .extracting(ReservationResourceDto::rsrcSn).containsExactly(percent);
        assertThat(resourceService.getResources(nuri.business.domain.reservation.ReservationResourceType.VHCL, "Y", fixture + "50%_", PageRequest.of(0, 10))).isEmpty();
        assertThat(resourceService.getResources(nuri.business.domain.reservation.ReservationResourceType.ROOM, "N", fixture + "50%_", PageRequest.of(0, 10))).isEmpty();
    }

    @Test
    @DisplayName("사용 안 함으로 바꾸는 저장을 기다린 예약은 거절되고, 이미 있는 예약은 취소할 수 있다")
    void closingTheRoomStopsWaitingReservations() throws Exception {
        signIn(booker, USER);
        Long booked = service.createReservation(at(9, 10));

        RuntimeException outcome = whileFirstIsSaving(() -> {
            signIn(other, MANAGER);
            resourceService.updateResource(room, resource("회의실", "N", 0));
        }, "tb_rsrc_info", () -> {
            signIn(booker, USER);
            service.createReservation(at(11, 12));
        });

        assertThat(outcome).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        signIn(booker, USER);
        assertThat(timetable(tomorrow).bookings()).as("사용 안 함이어도 살아 있는 예약이 있으면 보인다").hasSize(1);
        service.cancelReservation(booked, new ReservationCancelRequest(0, null));
        assertThat(service.getTimetable(ymd(tomorrow)).rows()).extracting(ReservationTimetableDto.Row::rsrcSn).doesNotContain(room);
        assertThat(service.getMyReservations(false, PageRequest.of(0, 10)).getContent()).singleElement()
                .extracting(ReservationDto::rsvtSn, row -> row.rsvtRtrcnDt() != null, ReservationDto::changeable).containsExactly(booked, true, false);
        assertThat(service.getMyReservations(false, nuri.business.domain.reservation.ReservationResourceType.ROOM, true, fixture, PageRequest.of(0, 10)).getContent())
                .extracting(ReservationDto::rsvtSn).containsExactly(booked);
        assertThat(service.getMyReservations(false, nuri.business.domain.reservation.ReservationResourceType.ROOM, false, fixture, PageRequest.of(0, 10))).isEmpty();
        assertThat(service.getMyReservations(false, nuri.business.domain.reservation.ReservationResourceType.VHCL, true, fixture, PageRequest.of(0, 10))).isEmpty();
    }

    @Test
    @DisplayName("계정 삭제가 먼저면 담당자의 취소는 404 로 끝나고 서로 기다리다 멈추지 않는다")
    void cancellingWhileTheAccountIsDeleted() throws Exception {
        signIn(booker, USER);
        Long booked = service.createReservation(at(9, 10));

        RuntimeException outcome = whileFirstIsSaving(() -> {
            users.lockForDeletion(booker);
            jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", booker);
        }, "tb_user_info", () -> {
            signIn(other, MANAGER);
            service.cancelReservation(booked, new ReservationCancelRequest(0, "시설 점검"));
        });

        assertThat(outcome).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_rsvt_info WHERE rsvt_sn=?", Long.class, booked)).isZero();
    }

    @Test
    @DisplayName("밤을 넘기는 예약은 걸친 날마다 보이고 자정에 끝난 예약은 다음 날에 보이지 않는다")
    void timetableCoversEveryDayTheReservationTouches() {
        signIn(booker, USER);
        service.createReservation(new ReservationRequest(room, "야간 점검", tomorrow.atTime(23, 0), tomorrow.plusDays(2).atStartOfDay(), null));

        assertThat(timetable(tomorrow).bookings()).hasSize(1);
        assertThat(timetable(tomorrow.plusDays(1)).bookings()).singleElement().extracting(ReservationTimetableDto.Booking::rsvtNm, ReservationTimetableDto.Booking::mine)
                .containsExactly("야간 점검", true);
        assertThat(timetable(tomorrow.plusDays(2)).bookings()).isEmpty();
        assertThatThrownBy(() -> service.createReservation(new ReservationRequest(room, "겹침", tomorrow.plusDays(1).atTime(8, 0),
                tomorrow.plusDays(1).atTime(9, 0), null))).isInstanceOf(BusinessException.class);

        signIn(other, USER);
        assertThat(timetable(tomorrow).bookings()).extracting(ReservationTimetableDto.Booking::rsvtSn, ReservationTimetableDto.Booking::bkrNm,
                ReservationTimetableDto.Booking::rsvtNm).containsExactly(tuple(null, null, null));
    }

    @Test
    @DisplayName("같은 구분에 같은 이름의 자원은 서비스와 DB 가 모두 막는다")
    void resourceNamesAreUniqueWithinTheirType() {
        signIn(other, MANAGER);
        assertThatThrownBy(() -> resourceService.createResource(resource("회의실", "N", null))).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.DUPLICATE_RESOURCE);
        assertThatThrownBy(() -> jdbc.update("INSERT INTO tb_rsrc_info(rsrc_se_cd, rsrc_nm, crt_dt, mdfcn_dt) "
                + "SELECT rsrc_se_cd, rsrc_nm, crt_dt, mdfcn_dt FROM tb_rsrc_info WHERE rsrc_sn=?", room)).isInstanceOf(DataIntegrityViolationException.class);
        assertThat(resourceService.getResources(null, null, fixture, PageRequest.of(0, 10)).getTotalElements()).isEqualTo(1);
    }

    /**
     * 한 트랜잭션이 {@code first} 를 저장하고 커밋하지 않은 동안 {@code second} 를 돌려, 그 세션을 기다리는 것을 확인한 뒤 커밋한다.
     * {@code second} 가 던진 예외를 돌려준다.
     */
    private RuntimeException whileFirstIsSaving(Runnable first, String table, Runnable second) throws Exception {
        AtomicInteger holder = new AtomicInteger();
        var saved = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> {
                var transaction = new TransactionTemplate(transactionManager);
                transaction.setTimeout(25);
                transaction.executeWithoutResult(status -> {
                    holder.set(VendorTestSql.sessionId(jdbc));
                    first.run();
                    saved.countDown();
                    await(release);
                });
            }));
            if (!saved.await(15, TimeUnit.SECONDS)) {
                release.countDown();
                throw new AssertionError("먼저 시작한 저장이 끝나지 않았다", holding.get(20, TimeUnit.SECONDS));
            }
            Future<RuntimeException> waiting = executor.submit(() -> outcomeOf(second));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (!VendorTestSql.waitsOn(jdbc, "%", holder.get(), table)) {
                if (waiting.isDone()) {
                    throw new AssertionError(table + " 의 행을 기다리지 않고 끝났다", waiting.get());
                }
                assertThat(System.nanoTime()).as("%s 의 행을 기다리는 세션이 보이지 않는다", table).isLessThan(deadline);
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

    private ReservationTimetableDto.Row timetable(LocalDate day) {
        return service.getTimetable(ymd(day)).rows().stream().filter(row -> row.rsrcSn().equals(room)).findFirst()
                .orElseThrow(() -> new AssertionError("시간표에 자원이 없다"));
    }

    private static String ymd(LocalDate day) {
        return day.format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    private ReservationRequest at(int beginHour, int endHour) {
        LocalDateTime day = tomorrow.atStartOfDay();
        return new ReservationRequest(room, "회의", day.plusHours(beginHour), day.plusHours(endHour), null);
    }

    private ReservationResourceRequest resource(String name, String useYn, Integer version) {
        return new ReservationResourceRequest("ROOM", fixture + name, "본관", 10, null, useYn, version);
    }

    private static void signIn(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
