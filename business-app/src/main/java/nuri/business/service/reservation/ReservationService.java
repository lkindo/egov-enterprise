package nuri.business.service.reservation;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import nuri.business.domain.reservation.Reservation;
import nuri.business.domain.reservation.ReservationPeriod;
import nuri.business.domain.reservation.ReservationRepository;
import nuri.business.domain.reservation.ReservationResource;
import nuri.business.domain.reservation.ReservationResourceRepository;
import nuri.business.domain.reservation.ReservationResourceType;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.reservation.dto.ReservationCancelRequest;
import nuri.business.service.reservation.dto.ReservationDto;
import nuri.business.service.reservation.dto.ReservationRequest;
import nuri.business.service.reservation.dto.ReservationTimetableDto;
import nuri.business.service.user.NotificationReceivers;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 회의실·차량 예약(ADR-0072).
 *
 * <p>쓰기는 사용자 → 자원(번호 순) → 예약 순으로 잠근 뒤 판정한다. 같은 자원의 쓰기가 한 줄로 서므로 겹침 확인과 저장 사이에 다른
 * 예약이 끼지 않고, 계정 삭제가 사용자 행을 먼저 잠그고 예약을 지우는 것과 순서가 같아 서로 기다리지 않는다. 자원을 기다린 뒤의
 * 겹침 조회가 방금 끝난 저장을 보아야 하므로 쓰기는 READ COMMITTED 다.</p>
 */
@Service
@Transactional(readOnly = true)
public class ReservationService {

    private static final String MY_RESERVATIONS = "/reservations/mine";
    private static final DateTimeFormatter MOMENT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final Long NONE = -1L;

    private final ReservationRepository reservationRepository;
    private final ReservationResourceRepository resourceRepository;
    private final NotificationReceivers receivers;
    private final UserRepository userRepository;
    private final ApplicationEventPublisher eventPublisher;

    public ReservationService(ReservationRepository reservationRepository, ReservationResourceRepository resourceRepository,
                              UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.reservationRepository = reservationRepository;
        this.resourceRepository = resourceRepository;
        this.receivers = new NotificationReceivers(userRepository);
        this.userRepository = userRepository;
        this.eventPublisher = eventPublisher;
    }

    /**
     * 하루의 시간표. 남의 예약은 시간만 싣고 예약자와 사용 목적은 전체 조회 권한자에게만 싣는다. 이름을 모두에게 실으면 누가 언제 어디에
     * 있는지를 날짜마다 모을 수 있다.
     */
    public ReservationTimetableDto getTimetable(String ymd) {
        LocalDate day = requireDay(ymd);
        String me = currentUser();
        boolean readsAll = SecurityUtil.hasPermission("RSVT_READ_ALL");
        List<ReservationRepository.Booking> bookings = reservationRepository.findBookings(day.atStartOfDay(), day.plusDays(1).atStartOfDay());
        Map<Long, List<ReservationTimetableDto.Booking>> byResource = bookings.stream().collect(Collectors.groupingBy(
                ReservationRepository.Booking::rsrcSn, Collectors.mapping(booking -> {
                    boolean mine = booking.bkrId().equals(me);
                    return mine || readsAll
                            ? new ReservationTimetableDto.Booking(booking.rsvtSn(), booking.begin(), booking.end(), booking.bkrNm(),
                                    booking.deptNm(), booking.rsvtNm(), mine)
                            : new ReservationTimetableDto.Booking(null, booking.begin(), booking.end(), null, null, null, false);
                }, Collectors.toList())));
        List<Long> booked = byResource.isEmpty() ? List.of(NONE) : List.copyOf(byResource.keySet());
        return new ReservationTimetableDto(day.format(DateTimeFormatter.BASIC_ISO_DATE), resourceRepository.findForTimetable(booked).stream()
                .map(resource -> new ReservationTimetableDto.Row(resource.getRsrcSn(), resource.getRsrcSeCd(), resource.getRsrcNm(),
                        resource.getRsrcPstnNm(), resource.getActcNope(), resource.getRsrcExpln(), resource.usable(),
                        byResource.getOrDefault(resource.getRsrcSn(), List.of())))
                .toList());
    }

    /** 내 예약. 앞으로의 예약은 이른 순, 지난 예약은 최근 순이다. 취소한 예약도 함께 보인다. */
    public Page<ReservationDto> getMyReservations(boolean past, Pageable pageable) {
        return getMyReservations(past, null, null, null, pageable);
    }

    public Page<ReservationDto> getMyReservations(boolean past, ReservationResourceType rsrcSeCd, Boolean cancelled,
            String searchKeyword, Pageable pageable) {
        String me = currentUser();
        LocalDateTime now = ServiceTime.now();
        String typeFilter = rsrcSeCd == null ? "ALL" : rsrcSeCd.name();
        String cancelledFilter = cancelled == null ? "ALL" : (cancelled ? "Y" : "N");
        String pattern = likePattern(searchKeyword);
        Page<Reservation> page = past
                ? reservationRepository.findPast(me, now, typeFilter, cancelledFilter, pattern, pageable)
                : reservationRepository.findUpcoming(me, now, typeFilter, cancelledFilter, pattern, pageable);
        return describe(page, now);
    }

    private static String likePattern(String keyword) {
        if (keyword == null) {
            return null;
        }
        String text = keyword.trim().toLowerCase(Locale.ROOT);
        if (text.isEmpty()) {
            return null;
        }
        return "%" + text.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }

    public ReservationDto getReservation(Long rsvtSn) {
        Reservation reservation = reservationRepository.findById(Objects.requireNonNull(rsvtSn)).orElseThrow(ReservationService::missing);
        assertVisible(reservation.getBkrId(), SecurityUtil.hasPermission("RSVT_READ_ALL"));
        return describe(List.of(reservation), ServiceTime.now()).getFirst();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Long createReservation(ReservationRequest request) {
        String booker = currentUser();
        ReservationPeriod period = periodOf(request);
        if (!receivers.lockInOrder(List.of(booker)).isActive(booker)) {
            throw new BusinessException(CommonErrorCode.UNAUTHORIZED);
        }
        ReservationResource resource = lockResources(request.rsrcSn()).get(request.rsrcSn());
        LocalDateTime now = ServiceTime.now();
        assertBookable(period, now);
        assertFree(resource, period, NONE);
        return reservationRepository.save(Reservation.book(resource.getRsrcSn(), booker, request.rsvtNm().trim(), period)).getRsvtSn();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void updateReservation(Long rsvtSn, ReservationRequest request) {
        ReservationRepository.Reference read = reservationRepository.findReference(Objects.requireNonNull(rsvtSn)).orElseThrow(ReservationService::missing);
        assertVisible(read.bkrId(), managesOthers());
        ReservationPeriod period = periodOf(request);
        NotificationReceivers.LockedUsers users = receivers.lockInOrder(List.of(read.bkrId()));
        ReservationResource resource = lockResources(read.rsrcSn(), request.rsrcSn()).get(request.rsrcSn());
        Reservation reservation = lockChangeable(rsvtSn, request.version());
        LocalDateTime now = ServiceTime.now();
        ReservationPeriod before = reservation.period();
        if (before.startedAt(now)) {
            if (!before.begin().equals(period.begin()) || !reservation.getRsrcSn().equals(request.rsrcSn())) {
                throw invalid("이미 시작한 예약은 종료 일시와 사용 목적만 바꿀 수 있습니다.");
            }
            assertEndsLater(period, now);
        } else {
            assertBookable(period, now);
        }
        boolean moved = !before.equals(period) || !reservation.getRsrcSn().equals(request.rsrcSn());
        if (moved) {
            assertFree(resource, period, rsvtSn);
        }
        reservation.change(request.rsrcSn(), request.rsvtNm().trim(), period);
        if (moved) {
            notifyBooker(reservation, users, "예약이 바뀌었습니다", nameOf(resource) + " " + timeOf(period) + "로 바뀌었습니다.");
        }
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void cancelReservation(Long rsvtSn, ReservationCancelRequest request) {
        ReservationRepository.Reference read = reservationRepository.findReference(Objects.requireNonNull(rsvtSn)).orElseThrow(ReservationService::missing);
        assertVisible(read.bkrId(), managesOthers());
        String reason = StringUtils.hasText(request.rtrcnRsn()) ? request.rtrcnRsn().trim() : null;
        if (reason == null && !read.bkrId().equals(currentUser())) {
            throw invalid("다른 사람의 예약을 취소할 때는 사유를 입력해 주세요.");
        }
        NotificationReceivers.LockedUsers users = receivers.lockInOrder(List.of(read.bkrId()));
        ReservationResource resource = lockResources(read.rsrcSn()).get(read.rsrcSn());
        Reservation reservation = lockChangeable(rsvtSn, request.version());
        reservation.cancel(ServiceTime.now(), reason);
        notifyBooker(reservation, users, "예약이 취소되었습니다", nameOf(resource) + " " + timeOf(reservation.period()) + ". 사유: " + reason);
    }

    /** 예약자이거나 대신할 권한이 있어야 한다. 아니면 없는 예약과 같은 답을 한다 — 번호를 넣어 보며 남의 예약이 있는지 알아내지 못하게 한다. */
    private static void assertVisible(String bookerId, boolean allowedForOthers) {
        if (!bookerId.equals(currentUser()) && !allowedForOthers) {
            throw missing();
        }
    }

    /** 보지 못하는 예약을 바꿀 수는 없으므로 전체 조회가 함께 있어야 한다. */
    private static boolean managesOthers() {
        return SecurityUtil.hasPermission("RSVT_UPDATE_ALL") && SecurityUtil.hasPermission("RSVT_READ_ALL");
    }

    /** 자원을 번호 순으로 잠근다. 자원을 바꾸는 변경은 옛 자원과 새 자원을 모두 잠근다. */
    private Map<Long, ReservationResource> lockResources(Long... rsrcSns) {
        Map<Long, ReservationResource> locked = new HashMap<>();
        Stream.of(rsrcSns).distinct().sorted().forEach(rsrcSn -> locked.put(rsrcSn, resourceRepository.findByIdForUpdate(rsrcSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "예약할 자원을 찾을 수 없습니다."))));
        return locked;
    }

    private Reservation lockChangeable(Long rsvtSn, Integer version) {
        Reservation reservation = reservationRepository.findByIdForUpdate(rsvtSn).orElseThrow(ReservationService::missing);
        EntityVersions.assertCurrent(version, reservation.getVersion());
        if (reservation.cancelled()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "이미 취소된 예약입니다.");
        }
        if (reservation.period().endedAt(ServiceTime.now())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "이미 끝난 예약은 바꾸거나 취소할 수 없습니다.");
        }
        return reservation;
    }

    private static ReservationPeriod periodOf(ReservationRequest request) {
        ReservationPeriod period = new ReservationPeriod(request.rsvtBgngDt(), request.rsvtEndDt());
        if (!period.onTheMinute()) {
            throw invalid("일시는 분 단위로 입력해 주세요.");
        }
        if (!period.ordered()) {
            throw invalid("종료는 시작보다 늦어야 합니다.");
        }
        if (period.tooLong()) {
            throw invalid("예약은 한 번에 " + ReservationPeriod.MAX_DAYS + "일까지 할 수 있습니다.");
        }
        return period;
    }

    private static void assertBookable(ReservationPeriod period, LocalDateTime now) {
        if (!period.beginsWithinReach(now.toLocalDate())) {
            throw invalid("시작일은 오늘부터 " + ReservationPeriod.MAX_AHEAD_DAYS + "일 안에서 정해 주세요.");
        }
        assertEndsLater(period, now);
    }

    private static void assertEndsLater(ReservationPeriod period, LocalDateTime now) {
        if (period.endedAt(now)) {
            throw invalid("종료는 지금보다 늦어야 합니다.");
        }
    }

    private void assertFree(ReservationResource resource, ReservationPeriod period, Long exceptSn) {
        if (!resource.usable()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "지금은 예약을 받지 않는 자원입니다. 다른 자원을 골라 주세요.");
        }
        if (reservationRepository.existsOverlap(resource.getRsrcSn(), period.begin(), period.end(), exceptSn)) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "그 시간에 다른 예약이 있습니다. 비어 있는 시간을 골라 주세요.");
        }
    }

    /** 스스로 바꾼 일은 알리지 않는다. 조회 권한을 잃은 사람에게도 보내지 않는다. */
    private void notifyBooker(Reservation reservation, NotificationReceivers.LockedUsers users, String title, String content) {
        if (reservation.getBkrId().equals(currentUser())) {
            return;
        }
        receivers.notifiable(List.of(reservation.getBkrId()), users, "RSVT_READ")
                .forEach(booker -> eventPublisher.publishEvent(new NotificationRequestedEvent(ReservationNotificationTopics.CHANGE, booker,
                        title, content, MY_RESERVATIONS)));
    }

    private Page<ReservationDto> describe(Page<Reservation> page, LocalDateTime now) {
        Map<Long, ReservationDto> described = describe(page.getContent(), now).stream()
                .collect(Collectors.toMap(ReservationDto::rsvtSn, Function.identity()));
        return page.map(reservation -> described.get(reservation.getRsvtSn()));
    }

    private List<ReservationDto> describe(List<Reservation> reservations, LocalDateTime now) {
        if (reservations.isEmpty()) {
            return List.of();
        }
        String me = currentUser();
        Map<Long, ReservationResource> resources = resourceRepository.findAllById(reservations.stream().map(Reservation::getRsrcSn).distinct().toList())
                .stream().collect(Collectors.toMap(ReservationResource::getRsrcSn, Function.identity()));
        Map<String, String> names = new HashMap<>();
        userRepository.findByEsntlIdIn(reservations.stream().map(Reservation::getBkrId).distinct().toList())
                .forEach(user -> names.put(user.getEsntlId(), user.getUserNm()));
        return reservations.stream().map(reservation -> {
            ReservationResource resource = resources.get(reservation.getRsrcSn());
            boolean mine = reservation.getBkrId().equals(me);
            boolean may = SecurityUtil.hasPermission("RSVT_UPDATE") && (mine || managesOthers());
            return new ReservationDto(reservation.getRsvtSn(), reservation.getVersion(), resource.getRsrcSn(), resource.getRsrcNm(),
                    resource.getRsrcSeCd(), resource.getRsrcPstnNm(), names.get(reservation.getBkrId()), reservation.getRsvtNm(),
                    reservation.getRsvtBgngDt(), reservation.getRsvtEndDt(), reservation.getRsvtRtrcnDt(), reservation.getRtrcnRsn(), mine,
                    reservation.period().startedAt(now), may && !reservation.cancelled() && !reservation.period().endedAt(now));
        }).toList();
    }

    private static LocalDate requireDay(String ymd) {
        String compact = Ymd.compact(ymd);
        if (compact == null || compact.isEmpty()) {
            throw invalid("조회할 날짜를 입력해 주세요.");
        }
        return LocalDate.parse(compact, DateTimeFormatter.BASIC_ISO_DATE);
    }

    private static String nameOf(ReservationResource resource) {
        return "「" + resource.getRsrcNm() + "」";
    }

    private static String timeOf(ReservationPeriod period) {
        boolean sameDay = period.begin().toLocalDate().equals(period.end().toLocalDate());
        return period.begin().format(MOMENT) + " ~ " + (sameDay ? period.end().toLocalTime().toString() : period.end().format(MOMENT));
    }

    private static String currentUser() {
        return SecurityUtil.getCurrentEsntlId().filter(StringUtils::hasText)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }

    private static BusinessException missing() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "예약을 찾을 수 없습니다.");
    }

    private static BusinessException invalid(String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message);
    }
}
