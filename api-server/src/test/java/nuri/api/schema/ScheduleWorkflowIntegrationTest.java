package nuri.api.schema;

import nuri.business.domain.notification.NotificationRepository;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.schedule.ScheduleAttendanceService;
import nuri.business.service.schedule.ScheduleReminderScheduler;
import nuri.business.service.schedule.ScheduleService;
import nuri.business.service.schedule.dto.ScheduleAttendeeDto;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleFollowingDto;
import nuri.business.service.schedule.dto.ScheduleOccurrenceDto;
import nuri.business.service.schedule.dto.ScheduleRepeatDto;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.assertj.core.groups.Tuple;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

/**
 * 일정의 시각·참석자·미리 알림을 실제 PostgreSQL 에서 돌린다.
 *
 * <p>달력의 열람 범위와 순서, 잠금을 기다린 뒤 다시 읽는 값, 외래키 검사가 거는 행 잠금은 저장소를 대신하는 단위 시험이 보지 못한다.
 * 알림 행까지 함께 보므로 일정과 알림 기능이 모두 있는 구성에만 남는다.</p>
 */
@Tag("schema-validation")
@DisplayName("일정의 시각·참석자·미리 알림")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@ExtendWith(OutputCaptureExtension.class)
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class ScheduleWorkflowIntegrationTest {

    private static final List<String> USER_PERMISSIONS =
            List.of("SCHEDULE_READ", "SCHEDULE_CREATE", "SCHEDULE_UPDATE", "SCHEDULE_DELETE");
    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;

    @Autowired private ScheduleService service;
    @Autowired private ScheduleAttendanceService attendance;
    @Autowired private ScheduleRepository schedules;
    @Autowired private ScheduleAttendeeRepository attendees;
    @Autowired private UserRepository users;
    @Autowired private NotificationRepository userNotifications;
    @Autowired private ApplicationEventPublisher events;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private DistributedSchedulerLock schedulerLock;
    @Autowired private JdbcTemplate jdbc;

    private String fixture;
    /** 세 사람의 번호는 guest &lt; other &lt; registrar 순이다 — 교착 시험이 이 순서에 기댄다. 로그인 ID 는 번호와 다르다. */
    private String guest;
    private String other;
    private String registrar;
    private LocalDate tomorrow;

    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "SW" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        guest = fixture + "A";
        other = fixture + "B";
        registrar = fixture + "R";
        tomorrow = LocalDate.now(ServiceTime.clock()).plusDays(1);
        List.of(guest, other, registrar).forEach(this::insertUser);
        grantRead(guest, other, registrar);
    }

    @AfterEach
    void removeOnlyOwnFixturesInReferenceOrder() {
        SecurityContextHolder.clearContext();
        jdbc.update(VendorTestSql.sql(jdbc, """
                DELETE FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY'
                  AND job_cn::jsonb->>'receiver' IN (?, ?, ?)
                """), guest, other, registrar);
        jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?)", guest, other, registrar);
        jdbc.update("DELETE FROM tb_schdl_info WHERE frst_rgtr_id=?", login(registrar));
        jdbc.update("DELETE FROM tb_file_master WHERE frst_rgtr_id=?", login(registrar));
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE authrt_cd=?", fixture);
        jdbc.update("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd=?", fixture);
        jdbc.update("DELETE FROM tb_authrt_info WHERE authrt_cd=?", fixture);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?, ?)", guest, other, registrar);
    }

    @Test
    @DisplayName("공식 일정은 참석자만 시작 알림을 받고 다른 대행자가 등록 기록을 보존하며 인수한다")
    void officialScheduleNotifiesParticipantsAndPreservesTheFirstRegistrar() {
        signInManager(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("공식 교육").schdlSeCd("3").psnSeCd("3")
                .bfhdNotiSeCd("MIN10").attendeeIds(List.of(guest)).build());
        assertThat(service.getSchedule(sn).getMyAtndRspnsCd()).isNull();
        assertThat(stored(sn)).containsEntry("psn_se_cd", "3");
        jdbc.update("UPDATE tb_schdl_info SET noti_prnmnt_dt=? WHERE schdl_sn=?", ServiceTime.now().minusMinutes(1).withNano(0), sn);
        clearNotifications();
        scheduler(events).remindUpcoming();
        assertThat(notifications()).extracting(row -> row.toList().get(0), row -> row.toList().get(1))
                .containsExactly(tuple(guest, "일정 시작 알림"));

        signInManager(other);
        ScheduleDto current = service.getSchedule(sn);
        service.updateSchedule(sn, login(other), meeting("공식 교육").schdlSeCd("3").psnSeCd("3")
                .takeCharge(true).version(current.getVersion()).attendeeIds(List.of(guest)).build());
        assertThat(stored(sn)).containsEntry("frst_rgtr_id", login(registrar)).containsEntry("schdl_pic_id", login(other));
        assertThat(service.getSchedule(sn).getVersion()).isGreaterThan(current.getVersion());
        assertThat(attendeeCount(sn)).isEqualTo(1);
        signIn(registrar);
        assertThat(service.getSchedule(sn).getEditable()).isFalse();
        assertThat(service.getSchedule(sn).getDeletable()).isFalse();
    }

    @Test
    @DisplayName("공식 일정 등록자가 참석을 선택하면 참석으로 기록하고 자신에게 초대를 보내지 않는다")
    void officialOrganizerOptsIn() {
        signInManager(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("교육").schdlSeCd("3").psnSeCd("3")
                .attendeeIds(List.of(registrar, registrar)).build());
        assertThat(service.getSchedule(sn).getMyAtndRspnsCd()).isEqualTo("ACCEPT");
        assertThat(attendeeCount(sn)).isEqualTo(1);
        assertThat(notifications()).isEmpty();

        signInManager(other);
        service.updateSchedule(sn, login(other), meeting("교육").schdlSeCd("3").psnSeCd("3")
                .attendeeIds(List.of(registrar, other)).version(0).build());
        assertThat(responseOf(sn, registrar)).isEqualTo("ACCEPT");
        assertThat(responseOf(sn, other)).isEqualTo("ACCEPT");
        assertThat(notifications()).isEmpty();
    }

    @Test
    @DisplayName("공식 일정의 불참·시각 변경·취소는 참석하지 않는 최초 등록자에게 알리지 않는다")
    void officialScheduleDoesNotNotifyNonParticipatingRegistrar() {
        signInManager(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("교육").schdlSeCd("3").psnSeCd("3")
                .attendeeIds(List.of(guest)).build());
        clearNotifications();
        attendAs(guest, sn, "DECLINE", 0);
        assertThat(notifications()).isEmpty();

        signInManager(other);
        service.updateSchedule(sn, login(other), meeting("교육").schdlSeCd("3").psnSeCd("3")
                .schdlBgngHm("1600").schdlEndHm("1700").attendeeIds(List.of(guest)).version(0).build());
        assertThat(responseOf(sn, guest)).isEqualTo("WAIT");
        service.deleteSchedule(sn, login(other), 1);
        assertThat(notifications()).extracting(row -> row.toList().get(0), row -> row.toList().get(1)).containsExactly(
                tuple(guest, "일정의 날짜나 시각이 바뀌었습니다"), tuple(guest, "일정이 취소되었습니다"));
    }

    private static void signInManager(String esntlId) {
        var principal = CustomUserDetails.builder().userId(login(esntlId)).esntlId(esntlId).enabled(true)
                .permissions(List.of("SCHEDULE_READ", "SCHEDULE_CREATE", "SCHEDULE_UPDATE", "SCHEDULE_UPDATE_ALL",
                        "SCHEDULE_DELETE", "SCHEDULE_DELETE_ALL")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @Test
    @DisplayName("참석자는 개인 일정을 달력과 상세에서 한 번씩 보고, 빠지면 바로 볼 수 없다")
    void attendeeSeesThePrivateScheduleOnlyWhileInvited() {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("개인 회의").attendeeIds(List.of(guest, other)).build());
        attendAs(other, sn, "DECLINE", 0);

        signIn(guest);
        assertThat(monthly(guest)).extracting(ScheduleDto::getSchdlSn, ScheduleDto::getAttendeeCount, ScheduleDto::getMyAtndRspnsCd,
                ScheduleDto::getAttendees, ScheduleDto::getEditable).containsExactly(tuple(sn, 2, "WAIT", null, false));
        assertThat(range(guest)).extracting(ScheduleDto::getSchdlSn).containsExactly(sn);
        assertThat(service.getSchedule(sn).getAttendees()).extracting(ScheduleAttendeeDto::esntlId, ScheduleAttendeeDto::atndRspnsCd)
                .containsExactly(tuple(guest, "WAIT"), tuple(other, "DECLINE"));
        signIn(other);
        assertThat(monthly(other)).as("불참한 일정도 달력에 남는다").extracting(ScheduleDto::getMyAtndRspnsCd).containsExactly("DECLINE");

        signIn(registrar);
        service.updateSchedule(sn, login(registrar), meeting("개인 회의").attendeeIds(List.of(other)).version(0).build());

        signIn(guest);
        assertThat(monthly(guest)).isEmpty();
        assertThat(range(guest)).isEmpty();
        assertThatThrownBy(() -> service.getSchedule(sn)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    @DisplayName("참석자는 기능 권한이 있어도 일정을 고치거나 지울 수 없다")
    void attendeeCannotChangeTheSchedule() {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("개인 회의").attendeeIds(List.of(guest)).build());
        Map<String, Object> before = stored(sn);

        signIn(guest);
        assertThatThrownBy(() -> service.updateSchedule(sn, login(guest), meeting("가로챈 회의").version(0).attendeeIds(List.of(guest)).build()))
                .isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThatThrownBy(() -> service.deleteSchedule(sn, login(guest), 0))
                .isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);

        assertThat(stored(sn)).isEqualTo(before);
        assertThat(attendeeCount(sn)).isOne();
    }

    @Test
    @DisplayName("상세를 읽는 사이 일시가 바뀌어도 일정과 응답은 같은 시점의 것이다")
    void detailIsReadFromOneSnapshot() throws Exception {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("회의").attendeeIds(List.of(guest)).build());
        attendAs(guest, sn, "ACCEPT", 0);
        signIn(guest);
        // 서비스는 일정을 읽은 다음 보는 사람을 확인하고 참석자를 읽는다. 그 확인에 끼어들어 다른 연결에서 일시를 바꿔 커밋한다.
        var changed = new AtomicBoolean();
        var principal = SecurityContextHolder.getContext().getAuthentication().getPrincipal();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, List.of()) {
            @Override
            public Object getPrincipal() {
                if (TransactionSynchronizationManager.isActualTransactionActive() && changed.compareAndSet(false, true)) {
                    assertThat(CompletableFuture.supplyAsync(() -> outcomeOf(() -> {
                        signIn(registrar);
                        service.updateSchedule(sn, login(registrar),
                                meeting("회의").schdlBgngHm("1600").schdlEndHm("1700").version(0).attendeeIds(List.of(guest)).build());
                    })).orTimeout(20, TimeUnit.SECONDS).join()).isNull();
                }
                return super.getPrincipal();
            }
        });

        ScheduleDto read = service.getSchedule(sn);

        assertThat(changed).isTrue();
        assertThat(stored(sn)).containsEntry("schdl_bgng_hm", "1600");
        assertThat(read.getSchdlBgngHm()).isEqualTo("1400");
        assertThat(read.getAttendees()).extracting(ScheduleAttendeeDto::atndRspnsCd).containsExactly("ACCEPT");
    }

    @Test
    @DisplayName("같은 날에는 종일 일정이 먼저이고 시작 시각 순이며, 여러 근거로 보이는 일정도 한 번만 나온다")
    void calendarOrdersByTime() {
        signIn(registrar);
        long late = create("늦은 회의", "1500", "1600");
        long early = create("이른 회의", "0900", "1000");
        long allDay = service.createSchedule(login(registrar), meeting("종일 행사").schdlBgngHm(null).schdlEndHm(null).build());
        long earlySecond = create("이른 회의 둘", "0900", "0930");
        jdbc.update("UPDATE tb_schdl_info SET schdl_se_cd='1', schdl_dept_id='ORGNZT_0000000000000' WHERE schdl_sn=?", early);
        jdbc.update("INSERT INTO tb_schdl_atd (schdl_sn, user_insd_idntfr, crt_dt, mdfcn_dt) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
                early, guest);

        assertThat(monthly(registrar)).extracting(ScheduleDto::getSchdlSn).containsExactly(allDay, early, earlySecond, late);
        assertThat(range(registrar)).extracting(ScheduleDto::getSchdlSn).containsExactly(allDay, early, earlySecond, late);
        signIn(guest);
        assertThat(monthly(guest)).as("같은 부서이면서 참석자").extracting(ScheduleDto::getSchdlSn).containsOnlyOnce(early);
        assertThat(range(guest)).extracting(ScheduleDto::getSchdlSn).containsOnlyOnce(early);
    }

    @Test
    @DisplayName("참석자만 바꿔도 버전이 오르고, 응답은 버전을 올리지 않아 열어 둔 수정 창이 저장된다")
    void attendeeChangesMoveTheVersionButResponsesDoNot() {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("회의").attendeeIds(List.of(guest)).build());

        attendAs(guest, sn, "ACCEPT", 0);
        assertThat(stored(sn)).containsEntry("version", 0L);

        signIn(registrar);
        service.updateSchedule(sn, login(registrar), meeting("회의").attendeeIds(List.of(guest, other)).version(0).build());
        assertThat(stored(sn)).containsEntry("version", 1L);
        assertThat(responseOf(sn, guest)).as("시각이 그대로면 응답을 지킨다").isEqualTo("ACCEPT");
        assertThatThrownBy(() -> service.updateSchedule(sn, login(registrar), meeting("회의").attendeeIds(List.of()).version(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        service.deleteSchedule(sn, login(registrar), 1);
        assertThat(attendeeCount(sn)).isZero();
        assertThat(notifications()).extracting(row -> row.toList().get(0), row -> row.toList().get(1)).containsExactly(
                tuple(guest, "일정에 초대되었습니다"), tuple(other, "일정에 초대되었습니다"),
                tuple(guest, "일정이 취소되었습니다"), tuple(other, "일정이 취소되었습니다"));
    }

    @Test
    @DisplayName("시각을 바꾸는 저장을 기다린 참석 응답은 409 이고 새 시각의 답으로 남지 않는다")
    void answerWaitingForATimeChangeIsRejected() throws Exception {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("회의").attendeeIds(List.of(guest)).build());

        RuntimeException outcome = whileOtherTransactionHolds(() -> {
            signIn(registrar);
            service.updateSchedule(sn, login(registrar), meeting("회의").schdlBgngHm("1600").schdlEndHm("1700").version(0).attendeeIds(List.of(guest)).build());
            attendees.flush();
        }, "tb_schdl_info", () -> attendAs(guest, sn, "ACCEPT", 0));

        assertThat(outcome).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(responseOf(sn, guest)).isEqualTo("WAIT");
    }

    @Test
    @DisplayName("먼저 저장된 응답도 뒤이은 시각 변경이 미응답으로 되돌린다")
    void timeChangeWaitingForAnAnswerClearsIt() throws Exception {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("회의").attendeeIds(List.of(guest)).build());

        RuntimeException outcome = whileOtherTransactionHolds(() -> {
            attendAs(guest, sn, "ACCEPT", 0);
            attendees.flush();
        }, "tb_schdl_info", () -> {
            signIn(registrar);
            service.updateSchedule(sn, login(registrar), meeting("회의").schdlBgngHm("1600").schdlEndHm("1700").version(0).attendeeIds(List.of(guest)).build());
        });

        assertThat(outcome).isNull();
        assertThat(responseOf(sn, guest)).isEqualTo("WAIT");
        assertThat(jdbc.queryForObject("SELECT rspns_dt FROM tb_schdl_atd WHERE schdl_sn=?", LocalDateTime.class, sn)).isNull();
    }

    @Test
    @DisplayName("미리 알림은 불참하지 않은 참석자와 등록자에게 한 번만 가고, 열어 둔 화면의 저장을 막지 않는다")
    void reminderIsSentOnceWithoutMovingTheVersion() {
        Long sn = dueMeeting(List.of(guest, other));
        attendAs(other, sn, "DECLINE", 0);
        clearNotifications();
        Map<String, Object> before = stored(sn);

        scheduler(events).remindUpcoming();
        scheduler(events).remindUpcoming();

        assertThat(notifications()).extracting(row -> row.toList().get(0), row -> row.toList().get(1))
                .containsExactly(tuple(guest, "일정 시작 알림"), tuple(registrar, "일정 시작 알림"));
        assertThat(stored(sn)).containsEntry("noti_prnmnt_dt", null)
                .containsEntry("version", before.get("version")).containsEntry("mdfcn_dt", before.get("mdfcn_dt"));

        signIn(registrar);
        service.updateSchedule(sn, login(registrar), meeting("이름만 고침").version(0).attendeeIds(List.of(guest, other)).build());
        scheduler(events).remindUpcoming();
        assertThat(notifications()).as("이름만 고치면 다시 보내지 않는다").hasSize(2);
    }

    @Test
    @DisplayName("미리 알림을 보내는 중에 일정명을 고쳐도 보낸 시각이 되살아나지 않는다")
    void editWaitingForTheReminderDoesNotReviveIt() throws Exception {
        Long sn = dueMeeting(List.of(guest));
        LocalDateTime due = jdbc.queryForObject("SELECT noti_prnmnt_dt FROM tb_schdl_info WHERE schdl_sn=?", LocalDateTime.class, sn);

        RuntimeException outcome = whileOtherTransactionHolds(() -> assertThat(schedules.clearReminder(sn, due)).isOne(),
                "tb_schdl_info", () -> {
                    signIn(registrar);
                    service.updateSchedule(sn, login(registrar), meeting("고친 이름").version(0).attendeeIds(List.of(guest)).build());
                });

        assertThat(outcome).isNull();
        assertThat(stored(sn)).containsEntry("schdl_nm", "고친 이름").containsEntry("version", 1L).containsEntry("noti_prnmnt_dt", null);
    }

    @Test
    @DisplayName("고른 뒤 시각을 늦춘 일정은 옛 시각에 알리지 않고 새 시각을 지킨다")
    void reminderRechecksWhatChangedWhileItWaited(CapturedOutput output) throws Exception {
        Long sn = dueMeeting(List.of());

        RuntimeException outcome = whileOtherTransactionHolds(() -> {
            signIn(registrar);
            service.updateSchedule(sn, login(registrar), meeting("회의").schdlBgngHm("1600").schdlEndHm("1700").version(0).build());
            schedules.flush();
        }, "tb_schdl_info", () -> scheduler(events).remindUpcoming());

        assertThat(outcome).isNull();
        assertThat(output).as("실패해서 보내지 않은 것이 아니다").doesNotContain("미리 알림 저장 실패");
        assertThat(notifications()).isEmpty();
        assertThat(jdbc.queryForObject("SELECT noti_prnmnt_dt FROM tb_schdl_info WHERE schdl_sn=?", LocalDateTime.class, sn))
                .isEqualTo(tomorrow.atTime(15, 50));
    }

    @Test
    @DisplayName("알림 저장이 실패한 일정은 보낼 시각이 남아 다음 실행이 다시 보낸다")
    void failedReminderIsTriedAgain() {
        Long sn = dueMeeting(List.of());
        ApplicationEventPublisher failing = event -> {
            events.publishEvent(event);
            if (event instanceof NotificationRequestedEvent) {
                throw new IllegalStateException("알림을 저장한 뒤의 실패");
            }
        };

        scheduler(failing).remindUpcoming();
        assertThat(notifications()).isEmpty();
        assertThat(stored(sn).get("noti_prnmnt_dt")).isNotNull();

        scheduler(events).remindUpcoming();
        assertThat(notifications()).hasSize(1);
    }

    @Test
    @DisplayName("참석자 계정을 지우는 처리와 일정 저장이 서로 기다리다 멈추지 않고, 참석자 행이 함께 지워진다")
    void accountDeletionAndEditDoNotDeadlock() throws Exception {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("회의").schdlSeCd("1").attendeeIds(List.of(guest, other)).build());

        RuntimeException outcome = whileOtherTransactionHolds(() -> users.lockForDeletion(guest), () -> {
            users.lockForDeletion(other);
            deleteAccount(guest);
        }, "tb_user_info", () -> {
            signIn(registrar);
            service.updateSchedule(sn, login(registrar), meeting("회의").schdlSeCd("1").schdlPlcNm("소회의실").version(0).build());
        });

        assertThat(outcome).isNull();
        assertThat(stored(sn)).containsEntry("schdl_plc_nm", "소회의실");
        assertThat(attendeeCount(sn)).isOne();
        assertThat(notifications()).extracting(row -> row.toList().get(0), row -> row.toList().get(1))
                .contains(tuple(other, "일정의 장소가 바뀌었습니다"));
    }

    @Test
    @DisplayName("반복을 등록해 이후를 함께 고치면 따로 고친 회차는 남고, 함께 지우면 그 회차까지 지운다")
    void repeatedSchedulesChangeTogether() {
        Long first = weekly(4);
        signIn(registrar);
        List<ScheduleFollowingDto> following = service.getSchedule(first).getFollowing();
        assertThat(following).extracting(ScheduleFollowingDto::schdlBgngYmd, ScheduleFollowingDto::sameContents).containsExactly(
                tuple(tomorrow.plusWeeks(1).format(YMD), true), tuple(tomorrow.plusWeeks(2).format(YMD), true),
                tuple(tomorrow.plusWeeks(3).format(YMD), true));
        Long second = following.getFirst().schdlSn();
        service.updateSchedule(second, login(registrar), repeatForm(1).schdlPlcNm("소회의실").version(0).build());

        ScheduleDto opened = service.getSchedule(first);
        assertThat(opened.getFollowing()).extracting(ScheduleFollowingDto::sameContents).containsExactly(false, true, true);
        clearNotifications();
        LocalDate moved = tomorrow.plusDays(1);
        service.updateFollowing(first, login(registrar), repeatForm(0).schdlBgngYmd(moved.format(YMD)).schdlEndYmd(moved.format(YMD)).schdlBgngHm("1600").schdlEndHm("1700")
                .version(opened.getVersion()).build(), chosen(opened, true));

        assertThat(service.getMonthlySchedule(login(registrar), moved.format(DateTimeFormatter.ofPattern("yyyyMM")))).isNotEmpty();
        assertThat(jdbc.queryForList("SELECT schdl_bgng_ymd || schdl_bgng_hm || coalesce(schdl_plc_nm, '') FROM tb_schdl_info WHERE rept_schdl_sn=? ORDER BY schdl_sn",
                String.class, first)).containsExactly(moved.format(YMD) + "1600", tomorrow.plusWeeks(1).format(YMD) + "1400소회의실",
                moved.plusWeeks(2).format(YMD) + "1600", moved.plusWeeks(3).format(YMD) + "1600");
        assertThat(notifications()).extracting(row -> row.toList().get(0), row -> row.toList().get(1))
                .containsExactly(tuple(guest, "일정의 날짜나 시각이 바뀌었습니다"));

        ScheduleDto changed = service.getSchedule(first);
        service.deleteFollowing(first, changed.getVersion(), chosen(changed, false));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_schdl_info WHERE rept_schdl_sn=?", Long.class, first)).isZero();
    }

    @Test
    @DisplayName("함께 고치기가 기다리는 사이 한 회차가 바뀌면 409 이고 어느 회차도 바뀌지 않는다")
    void changingTogetherIsAllOrNothing() throws Exception {
        Long first = weekly(3);
        signIn(registrar);
        ScheduleDto opened = service.getSchedule(first);
        Long last = opened.getFollowing().getLast().schdlSn();

        RuntimeException outcome = whileOtherTransactionHolds(() -> {
            signIn(registrar);
            service.updateSchedule(last, login(registrar), repeatForm(2).schdlPlcNm("소회의실").version(0).build());
            schedules.flush();
        }, "tb_user_info", () -> {
            signIn(registrar);
            service.updateFollowing(first, login(registrar), repeatForm(0).schdlNm("바뀌면 안 됨").version(opened.getVersion()).build(), chosen(opened, true));
        });

        assertThat(outcome).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(jdbc.queryForList("SELECT DISTINCT schdl_nm FROM tb_schdl_info WHERE rept_schdl_sn=?", String.class, first)).containsExactly("주간 회의");
    }

    @Test
    @DisplayName("이후 회차에 함께 답하는 사이 계정이 지워져도 서로 기다리다 멈추지 않는다")
    void answeringTogetherAndAccountDeletionDoNotDeadlock() throws Exception {
        Long first = weekly(4);
        signIn(guest);
        ScheduleDto opened = service.getSchedule(first);
        assertThat(opened.getFollowing()).as("초대받은 사람에게는 다른 회차가 있다는 것을 알리지 않는다").isNull();
        assertThat(opened.getFollowingInvitations()).hasSize(3);

        RuntimeException outcome = whileOtherTransactionHolds(() -> users.lockForDeletion(guest), () -> deleteAccount(guest), "tb_user_info", () -> {
            signIn(guest);
            attendance.respondFollowing(first, "DECLINE", opened.getVersion(), opened.getMyAtndRspnsCd(), opened.getFollowingInvitations());
        });

        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_schdl_atd a JOIN tb_schdl_info s ON s.schdl_sn=a.schdl_sn WHERE s.rept_schdl_sn=?",
                Long.class, first)).isZero();
    }

    @Test
    @DisplayName("이후를 함께 지우면 앞 회차가 쓰는 첨부는 남고 아무도 쓰지 않게 된 첨부만 없어진다")
    void deletingTogetherKeepsAttachmentsStillInUse() {
        signIn(registrar);
        long shared = attachment();
        long own = attachment();
        Long first = service.createSchedule(login(registrar), repeatForm(0).atchFileSn(shared)
                .repeat(new ScheduleRepeatDto("WEEK", 1, List.of(tomorrow.getDayOfWeek()), tomorrow.plusWeeks(2).format(YMD))).build());
        List<ScheduleFollowingDto> following = service.getSchedule(first).getFollowing();
        service.updateSchedule(following.getLast().schdlSn(), login(registrar), repeatForm(2).atchFileSn(own).version(0).build());

        Long second = following.getFirst().schdlSn();
        ScheduleDto opened = service.getSchedule(second);
        service.deleteFollowing(second, opened.getVersion(), chosen(opened, false));

        assertThat(jdbc.queryForList("SELECT schdl_sn FROM tb_schdl_info WHERE rept_schdl_sn=?", Long.class, first)).containsExactly(first);
        assertThat(jdbc.queryForList("SELECT atch_file_sn FROM tb_file_master WHERE atch_file_sn IN (?, ?)", Long.class, shared, own))
                .containsExactly(shared);
    }

    /** 등록자가 올린 빈 묶음. */
    private long attachment() {
        return VendorTestSql.insertKey(jdbc, "INSERT INTO tb_file_master (use_yn, frst_rgtr_id) VALUES ('Y', ?)", "atch_file_sn", login(registrar));
    }

    /** 내일부터 매주 되풀이하는 회의. 참석자는 guest 다. */
    private Long weekly(int times) {
        signIn(registrar);
        return service.createSchedule(login(registrar), repeatForm(0)
                .repeat(new ScheduleRepeatDto("WEEK", 1, List.of(tomorrow.getDayOfWeek()), tomorrow.plusWeeks(times - 1L).format(YMD))).build());
    }

    private ScheduleDto.ScheduleDtoBuilder repeatForm(int week) {
        String day = tomorrow.plusWeeks(week).format(YMD);
        return meeting("주간 회의").schdlBgngYmd(day).schdlEndYmd(day).attendeeIds(List.of(guest));
    }

    private static List<ScheduleOccurrenceDto> chosen(ScheduleDto opened, boolean onlySame) {
        return opened.getFollowing().stream().filter(row -> !onlySame || row.sameContents())
                .map(row -> new ScheduleOccurrenceDto(row.schdlSn(), row.version())).toList();
    }

    private ScheduleDto.ScheduleDtoBuilder meeting(String name) {
        return ScheduleDto.builder().schdlNm(name).schdlSeCd("2").schdlBgngYmd(tomorrow.format(YMD))
                .schdlBgngHm("1400").schdlEndHm("1500");
    }

    private long create(String name, String beginHm, String endHm) {
        return service.createSchedule(login(registrar), meeting(name).schdlBgngHm(beginHm).schdlEndHm(endHm).build());
    }

    /** 내일 일정이지만 보낼 때가 방금 지난 미리 알림을 가진다. */
    private Long dueMeeting(List<String> attendeeIds) {
        signIn(registrar);
        Long sn = service.createSchedule(login(registrar), meeting("회의").bfhdNotiSeCd("MIN10").attendeeIds(attendeeIds).build());
        jdbc.update("UPDATE tb_schdl_info SET noti_prnmnt_dt=? WHERE schdl_sn=?", ServiceTime.now().minusMinutes(1).withNano(0), sn);
        clearNotifications();
        return sn;
    }

    private void attendAs(String esntlId, Long sn, String response, int version) {
        signIn(esntlId);
        attendance.respond(sn, response, version);
    }

    private List<ScheduleDto> monthly(String esntlId) {
        return ours(service.getMonthlySchedule(login(esntlId), tomorrow.format(DateTimeFormatter.ofPattern("yyyyMM"))));
    }

    private List<ScheduleDto> range(String esntlId) {
        return ours(service.getScheduleListByDateRange(login(esntlId), tomorrow.format(YMD), tomorrow.format(YMD)));
    }

    private List<ScheduleDto> ours(List<ScheduleDto> rows) {
        return rows.stream().filter(row -> login(registrar).equals(row.getFrstRgtrId())).toList();
    }

    private ScheduleReminderScheduler scheduler(ApplicationEventPublisher publisher) {
        return new ScheduleReminderScheduler(schedules, attendees, users, publisher, transactionManager, schedulerLock);
    }

    private RuntimeException whileOtherTransactionHolds(Runnable hold, String table, Runnable waiter) throws Exception {
        return whileOtherTransactionHolds(hold, () -> { }, table, waiter);
    }

    /**
     * 한 트랜잭션이 {@code hold} 로 행을 잡은 동안 {@code waiter} 를 돌려, 그 세션을 기다리는 것을 확인한 뒤 {@code finish} 를 하고
     * 커밋한다. {@code waiter} 가 던진 예외를 돌려준다.
     */
    private RuntimeException whileOtherTransactionHolds(Runnable hold, Runnable finish, String table, Runnable waiter)
            throws Exception {
        AtomicInteger holder = new AtomicInteger();
        var held = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> {
                var transaction = new TransactionTemplate(transactionManager);
                transaction.setTimeout(25);
                transaction.executeWithoutResult(status -> {
                    holder.set(VendorTestSql.sessionId(jdbc));
                    hold.run();
                    held.countDown();
                    await(resume);
                    finish.run();
                });
            }));
            if (!held.await(15, TimeUnit.SECONDS)) {
                resume.countDown();
                throw new AssertionError("먼저 잡는 트랜잭션이 행을 잡지 못했다", holding.get(20, TimeUnit.SECONDS));
            }
            Future<RuntimeException> waiting = executor.submit(() -> outcomeOf(waiter));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (!VendorTestSql.waitsOn(jdbc, "%", holder.get(), table)) {
                if (waiting.isDone()) {
                    throw new AssertionError(table + " 의 행을 기다리지 않고 끝났다", waiting.get());
                }
                assertThat(System.nanoTime()).as("%s 의 행을 기다리는 세션이 보이지 않는다", table).isLessThan(deadline);
                Thread.sleep(20);
            }
            resume.countDown();
            assertThat(holding.get(20, TimeUnit.SECONDS)).as("먼저 잡은 트랜잭션은 커밋한다").isNull();
            return waiting.get(20, TimeUnit.SECONDS);
        } finally {
            resume.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS)).as("행을 지우기 전에 두 작업이 끝난다").isTrue();
        }
    }

    private static RuntimeException outcomeOf(Runnable work) {
        try {
            work.run();
            return null;
        } catch (RuntimeException failure) {
            return failure;
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(20, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(failure);
        }
    }

    /** 사용자 삭제(UserService#cleanupDependentsAndDelete)에서 일정과 만나는 부분. 관리자 인가는 이 시험의 대상이 아니다. */
    private void deleteAccount(String esntlId) {
        events.publishEvent(new UserDeletionEvent(List.of(esntlId)));
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id=?", esntlId);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", esntlId);
    }

    private List<Tuple> notifications() {
        return userNotifications.findAll(Sort.by("notiSn")).stream()
                .filter(row -> List.of(guest, other, registrar).contains(row.getRcvrId()))
                .map(row -> tuple(row.getRcvrId(), row.getNotiTtlNm(), row.getNotiCn())).toList();
    }

    private void clearNotifications() {
        jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?)", guest, other, registrar);
    }

    private String responseOf(Long sn, String esntlId) {
        return jdbc.queryForObject("SELECT atnd_rspns_cd FROM tb_schdl_atd WHERE schdl_sn=? AND user_insd_idntfr=?",
                String.class, sn, esntlId);
    }

    private int attendeeCount(Long sn) {
        return jdbc.queryForObject("SELECT count(*) FROM tb_schdl_atd WHERE schdl_sn=?", Integer.class, sn);
    }

    private Map<String, Object> stored(Long sn) {
        return VendorTestSql.row(jdbc, "SELECT * FROM tb_schdl_info WHERE schdl_sn=?", sn);
    }

    private static String login(String esntlId) {
        return esntlId.toLowerCase();
    }

    private void insertUser(String id) {
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', '시험 계정', 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, login(id));
    }

    /** 참석자와 알림의 자격은 서비스가 실제 그룹 배정에서 읽는다. */
    private void grantRead(String... esntlIds) {
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_authrt_info(authrt_cd, authrt_nm, authrt_crt_ymd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, '일정 시험', to_char(CURRENT_DATE, 'YYYYMMDD'), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """), fixture);
        jdbc.update("""
                INSERT INTO tb_authrt_grnt_map(authrt_cd, authrt_type_cd, authrt_grnt_cd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, 'OPERATION', 'SCHEDULE_READ', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """, fixture);
        for (String esntlId : esntlIds) {
            jdbc.update("""
                    INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                    VALUES (?, ?, 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                    """, esntlId, fixture);
        }
    }

    private static void signIn(String esntlId) {
        var principal = CustomUserDetails.builder().userId(login(esntlId)).esntlId(esntlId)
                .enabled(true).permissions(USER_PERMISSIONS).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
