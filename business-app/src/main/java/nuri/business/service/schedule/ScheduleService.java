package nuri.business.service.schedule;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.business.domain.schedule.AttendanceResponse;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeId;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.SchedulePeriod;
import nuri.business.domain.schedule.ScheduleRepeat;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.business.service.schedule.dto.ScheduleAttendeeDto;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleFollowingDto;
import nuri.business.service.schedule.dto.ScheduleInvitationDto;
import nuri.business.service.schedule.dto.ScheduleMapper;
import nuri.business.service.schedule.dto.ScheduleOccurrenceDto;
import nuri.business.service.schedule.dto.ScheduleRepeatDto;
import nuri.business.service.schedule.dto.ScheduleSearchItemDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.orm.ObjectRetrievalFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.jspecify.annotations.NonNull;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

@Service
@Transactional(readOnly = true)
public class ScheduleService {

    private final ScheduleRepository scheduleRepository;
    private final ScheduleMapper scheduleMapper;
    private final UserRepository userRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final ScheduleAttendeeRepository attendeeRepository;
    private final ScheduleAttendees attendees;

    public ScheduleService(ScheduleRepository scheduleRepository, ScheduleMapper scheduleMapper, UserRepository userRepository,
            AttachmentAssignmentPolicy attachmentAssignmentPolicy, ScheduleAttendeeRepository attendeeRepository,
            ApplicationEventPublisher eventPublisher) {
        this.scheduleRepository = scheduleRepository;
        this.scheduleMapper = scheduleMapper;
        this.userRepository = userRepository;
        this.attachmentAssignmentPolicy = attachmentAssignmentPolicy;
        this.attendeeRepository = attendeeRepository;
        this.attendees = new ScheduleAttendees(attendeeRepository, userRepository, eventPublisher);
    }

    /**
     * 소속 조직 미배정(ognz_id = null) 사용자의 폴백 조직. tb_ognz_info 의 '기본조직' 이다.
     * 현재 사용자 전원이 미배정 상태라 폴백이 사실상의 기본 부서로 동작하며,
     * 추후 사용자에게 실제 부서를 배정하면 자연히 부서별로 분리된다.
     * 미배정자끼리 '부서 공유' 일정을 보는 이 동작은 2026-10-21 사용자 결정으로 유지한다.
     */
    private static final String DEFAULT_ORG_ID = "ORGNZT_0000000000000";
    /** 저장된 전사 일정을 지우려면 일정 삭제 대행 권한이 있어야 한다 — 등록자라도 권한이 없으면 403 이다. */
    private static void assertCompanyWideDelete(String storedScope) {
        if (ScheduleDraft.COMPANY_WIDE.equals(storedScope)) {
            SecurityUtil.assertPermission("SCHEDULE_DELETE_ALL");
        }
    }

    /** 로그인 사용자의 소속 조직 ID. 미배정이면 기본조직으로 폴백한다. */
    private String resolveDeptId(String loginId) {
        if (!hasText(loginId)) {
            return DEFAULT_ORG_ID;
        }
        return userRepository.findByUserId(loginId)
                .map(u -> u.getOgnzId())
                .filter(ScheduleService::hasText)
                .orElse(DEFAULT_ORG_ID);
    }

    public Page<ScheduleDto> getScheduleList(String userId, @NonNull Pageable pageable) {
        return getScheduleList(userId, null, pageable);
    }

    /** 개인 축 목록 — 내가 담당자인 일정. 담당자를 알 수 없으면 열지 않는다(전체 조회로 새지 않게). */
    public Page<ScheduleDto> getScheduleList(String userId, String searchWrd, @NonNull Pageable pageable) {
        if (!hasText(userId)) {
            return Page.empty(Objects.requireNonNull(pageable));
        }
        return convertPageToDto(scheduleRepository.searchSchedules(null, userId, escapeLike(searchWrd), Objects.requireNonNull(pageable)));
    }

    /** 부서 축 목록 — 로그인 사용자와 같은 부서의 일정. */
    public Page<ScheduleDto> getDeptScheduleList(String schdlSeCd, String loginId, String searchWrd, @NonNull Pageable pageable) {
        return getDeptScheduleList(schdlSeCd, loginId, searchWrd, null, null, false, pageable);
    }

    /** 부서 축 목록 — 기간 겹침과 시작일 정렬 방향(인덱스 허용)을 함께 받는다. */
    public Page<ScheduleDto> getDeptScheduleList(String schdlSeCd, String loginId, String searchWrd,
            String startDate, String endDate, boolean latestFirst, @NonNull Pageable pageable) {
        String normalizedStart = normalizeOptionalYmd(startDate, "시작일");
        String normalizedEnd = normalizeOptionalYmd(endDate, "종료일");
        if (normalizedStart != null && normalizedEnd != null && normalizedEnd.compareTo(normalizedStart) < 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "종료일은 시작일보다 빠를 수 없습니다.");
        }
        String keyword = hasText(searchWrd) ? escapeLike(searchWrd.trim()) : null;
        String deptId = resolveDeptId(loginId);
        Pageable target = Objects.requireNonNull(pageable);
        Page<Schedule> page = latestFirst
                ? scheduleRepository.searchDeptSchedulesLatestFirst(schdlSeCd, deptId, keyword, normalizedStart, normalizedEnd, target)
                : scheduleRepository.searchDeptSchedules(schdlSeCd, deptId, keyword, normalizedStart, normalizedEnd, target);
        return convertPageToDto(page);
    }

    private static String normalizeOptionalYmd(String raw, String label) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Ymd.compact(raw.trim());
        } catch (BusinessException ex) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, label + ": " + ex.getMessage());
        }
    }

    private static String escapeLike(String raw) {
        if (raw == null || raw.isEmpty()) {
            return raw;
        }
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    /** 통합 검색이 한 번에 돌려주는 일정 수. */
    public static final int SEARCH_MAX_RESULTS = 10;
    private static final int SEARCH_MIN_KEYWORD_LENGTH = 2;
    /** 회차를 묶기 전에 읽는 행 수. 반복 하나의 회차 상한({@link ScheduleRepeat#MAX_OCCURRENCES})이 결과를 다 차지하지 않을 만큼 둔다. */
    private static final int SEARCH_SCAN_ROWS = ScheduleRepeat.MAX_OCCURRENCES * SEARCH_MAX_RESULTS;

    /**
     * 통합 검색(ADR-0076). 월별 캘린더에 보이는 일정을 이름으로 찾는다. 같은 반복의 회차는 하나로 묶어 다음 회차를, 모두 지났으면 마지막
     * 회차를 돌려준다.
     */
    public List<ScheduleSearchItemDto> searchCalendar(String userId, String keyword) {
        String trimmed = keyword == null ? "" : keyword.trim();
        if (!hasText(userId) || trimmed.length() < SEARCH_MIN_KEYWORD_LENGTH) {
            return List.of();
        }
        String pattern = "%" + escapeLike(trimmed.toLowerCase(Locale.ROOT)) + "%";
        Set<Long> seenRepeats = new HashSet<>();
        return scheduleRepository.searchCalendar(userId, resolveDeptId(userId), pattern,
                        LocalDate.now(ServiceTime.clock()).format(DateTimeFormatter.BASIC_ISO_DATE), Limit.of(SEARCH_SCAN_ROWS)).stream()
                .filter(row -> row.reptSchdlSn() == null || seenRepeats.add(row.reptSchdlSn()))
                .limit(SEARCH_MAX_RESULTS)
                .map(row -> new ScheduleSearchItemDto(row.schdlSn(), row.schdlNm(), row.schdlSeCd(), row.schdlBgngYmd(),
                        row.schdlEndYmd(), row.reptSchdlSn() != null))
                .toList();
    }

    /** 캘린더용 월별 조회 — 내 일정·우리 부서 일정·전사 일정과 내가 참석자인 일정을 합쳐서 돌려준다. */
    public List<ScheduleDto> getMonthlySchedule(String userId, String yearMonth) {
        String month = requireYearMonth(yearMonth);
        return convertListToDto(scheduleRepository.findMonthlySchedules(userId, resolveDeptId(userId), month));
    }

    /** 월별 조회 키 — 6자리 yyyyMM. 질의가 이 값에 '01'·'31' 을 붙여 문자열로 비교하므로 형식이 다르면 엉뚱한 범위가 된다. */
    private static final Pattern YEAR_MONTH = Pattern.compile("[0-9]{4}(?:0[1-9]|1[0-2])");

    /**
     * 월 형식을 확인한다 — 검사 없이 질의에 붙이면 {@code 2026-10}·{@code 202613}·빈 값이 오류 없이 빈 목록이나 다른 달의
     * 일정을 돌려준다. 형식이 아니면 400 이다.
     */
    private static String requireYearMonth(String yearMonth) {
        if (yearMonth == null || !YEAR_MONTH.matcher(yearMonth).matches() || yearMonth.startsWith("0000")) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "조회할 달은 yyyyMM 형식(예: 202610)이어야 합니다.");
        }
        return yearMonth;
    }

    /** 한 번에 조회할 수 있는 기간의 상한(일). 달력 화면의 가장 넓은 보기(한 해)보다 하루 넓다. */
    static final long MAX_RANGE_DAYS = 366;

    /**
     * 기간별 일정 — 월별 달력({@link #getMonthlySchedule})과 같은 공개 범위(내 담당 일정·소속 부서 공유·전사·내가 참석자)를 돌려준다.
     * 저장값은 yyyyMMdd 문자열이라 두 날짜를 yyyyMMdd 로 정규화하고 순서와 기간 상한을 검증한다.
     */
    public List<ScheduleDto> getScheduleListByDateRange(String userId, String startDate, String endDate) {
        DateRange bounds = normalizeBoundedRange(startDate, endDate);
        String normalizedUserId = hasText(userId) ? userId : null;
        return convertListToDto(scheduleRepository.findVisibleSchedulesByDateRange(
                normalizedUserId, DEFAULT_ORG_ID, bounds.from(), bounds.to()));
    }

    private record DateRange(String from, String to) {
    }

    private static DateRange normalizeBoundedRange(String startDate, String endDate) {
        String from = Ymd.compact(startDate), to = Ymd.compact(endDate);
        if (from == null || from.isEmpty() || to == null || to.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "조회 시작일과 종료일을 모두 입력해 주세요.");
        }
        LocalDate first = LocalDate.parse(from, DateTimeFormatter.BASIC_ISO_DATE);
        LocalDate last = LocalDate.parse(to, DateTimeFormatter.BASIC_ISO_DATE);
        if (last.isBefore(first) || ChronoUnit.DAYS.between(first, last) >= MAX_RANGE_DAYS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "조회 기간은 시작일부터 종료일까지 " + MAX_RANGE_DAYS + "일 이내여야 합니다.");
        }
        return new DateRange(from, to);
    }

    /**
     * 열람 판정과 일정, 참석자를 한 시점의 자료로 읽는다. 읽는 사이 일시가 바뀌면, 옛 일시 옆에 새 일시에 대한 응답이 놓인 채 어느 쪽도
     * 아닌 내용이 나간다.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public ScheduleDto getSchedule(@NonNull Long schdlSn) {
        Schedule entity = findSchedule(schdlSn);
        // 월별·부서 목록과 같은 공개 범위다. 인증된 같은 부서원에게 공유한 일정만 읽게 하며 쓰기 소유권은 유지한다.
        boolean sharedWithCurrentDepartment = "1".equals(entity.getSchdlSeCd())
                && SecurityUtil.getCurrentLoginId()
                .filter(ScheduleService::hasText)
                .filter(loginId -> Objects.equals(entity.getSchdlDeptId(), resolveDeptId(loginId)))
                .isPresent();
        // 전사 일정은 로그인 사용자 모두에게 공유된다(월별 달력과 같은 범위).
        boolean sharedCompanyWide = ScheduleDraft.COMPANY_WIDE.equals(entity.getSchdlSeCd())
                && SecurityUtil.getCurrentLoginId().filter(ScheduleService::hasText).isPresent();
        if (!sharedWithCurrentDepartment && !sharedCompanyWide && !currentUserAttends(schdlSn)) {
            assertPersonalOwnerOrPermission(entity, "SCHEDULE_READ_ALL");
        }
        ScheduleDto dto = convertToDto(entity);
        dto.setAttendees(attendeeRepository.findViews(schdlSn).stream()
                .map(view -> new ScheduleAttendeeDto(view.esntlId(), view.userNm(), view.deptNm(), view.atndRspnsCd(), view.rspnsDt()))
                .toList());
        describeFollowing(entity, dto);
        return dto;
    }

    /**
     * 같은 반복의 아직 끝나지 않은 뒤 회차. 함께 고치거나 지울 수 있는 사람에게만 모두 싣고, 참석자에게는 자기가 참석자인 회차 가운데
     * 지금 일정과 같은 답을 옮길 수 있는 것만 싣는다. 한 회차에만 초대된 사람이 다른 회차가 언제 있는지 알게 되지 않는다.
     */
    private void describeFollowing(Schedule entity, ScheduleDto dto) {
        if (entity.getReptSchdlSn() == null) {
            return;
        }
        boolean changes = (Boolean.TRUE.equals(dto.getEditable()) || Boolean.TRUE.equals(dto.getDeletable())) && seesWholeRepeat(entity);
        if (!changes && dto.getMyAtndRspnsCd() == null) {
            return;
        }
        LocalDateTime now = ServiceTime.now();
        List<Schedule> rows = scheduleRepository.findByReptSchdlSnAndSchdlSnGreaterThanEqualOrderBySchdlSnAsc(
                entity.getReptSchdlSn(), entity.getSchdlSn()).stream()
                .filter(row -> row.getSchdlSn().equals(entity.getSchdlSn()) || !ScheduleAttendees.endedAt(row.period(), now)).toList();
        Map<Long, List<ScheduleAttendeeRepository.AttendeeOf>> people = attendeeRepository
                .findAttendeesOf(rows.stream().map(Schedule::getSchdlSn).toList()).stream()
                .collect(Collectors.groupingBy(ScheduleAttendeeRepository.AttendeeOf::schdlSn));
        Function<Schedule, ScheduleContents> contentsOf = row -> ScheduleContents.of(row,
                people.getOrDefault(row.getSchdlSn(), List.of()).stream().map(ScheduleAttendeeRepository.AttendeeOf::esntlId).toList());
        ScheduleContents mine = contentsOf.apply(entity);
        String me = SecurityUtil.getCurrentEsntlId().orElse(null);
        List<ScheduleFollowingDto> following = new ArrayList<>();
        List<ScheduleInvitationDto> invitations = new ArrayList<>();
        for (Schedule row : rows) {
            if (row.getSchdlSn().equals(entity.getSchdlSn())) {
                continue;
            }
            ScheduleContents contents = contentsOf.apply(row);
            ScheduleFollowingDto item = new ScheduleFollowingDto(row.getSchdlSn(), row.getVersion(), row.getSchdlBgngYmd(),
                    row.getSchdlBgngHm(), contents.equals(mine));
            following.add(item);
            if (dto.getMyAtndRspnsCd() != null && contents.sameTimes(mine)) {
                people.getOrDefault(row.getSchdlSn(), List.of()).stream()
                        .filter(person -> person.esntlId().equals(me) && AttendanceResponse.follows(person.atndRspnsCd(), dto.getMyAtndRspnsCd()))
                        .forEach(person -> invitations.add(new ScheduleInvitationDto(item.schdlSn(), item.version(), item.schdlBgngYmd(), person.atndRspnsCd())));
            }
        }
        if (changes) {
            dto.setFollowing(following);
        }
        if (dto.getMyAtndRspnsCd() != null) {
            dto.setFollowingInvitations(invitations);
        }
    }

    /** 반복의 다른 회차를 모두 볼 수 있는가. 등록자가 아니면 전체 조회 권한이 있어야 한다. */
    private static boolean seesWholeRepeat(Schedule entity) {
        return SecurityUtil.hasPermission("SCHEDULE_READ")
                && (SecurityUtil.hasPermission("SCHEDULE_READ_ALL")
                || (!entity.isOfficial() && SecurityUtil.getCurrentLoginId().filter(login -> login.equals(entity.getFrstRgtrId())).isPresent()));
    }

    /** 다른 회차의 내용을 답과 알림으로 알게 되므로, 고치거나 지울 권한만으로는 부족하다. */
    private static void assertReadsSchedules() {
        SecurityUtil.assertPermission("SCHEDULE_READ");
    }

    private static void assertPersonalOwnerOrPermission(Schedule schedule, String permission) {
        if (schedule.isOfficial()) {
            SecurityUtil.assertPermission(permission);
        } else {
            SecurityUtil.assertOwnerOrPermission(schedule.getFrstRgtrId(), permission);
        }
    }

    private static void assertSeesWholeRepeat(Schedule entity) {
        assertPersonalOwnerOrPermission(entity, "SCHEDULE_READ_ALL");
    }

    /** 참석자는 공유 범위와 상관없이 일정을 본다. 첨부의 열람 판정({@code JdbcAttachmentReferenceResolver})도 같은 조건을 쓴다. */
    private boolean currentUserAttends(Long schdlSn) {
        return SecurityUtil.getCurrentEsntlId().filter(ScheduleService::hasText)
                .filter(esntlId -> attendeeRepository.existsById(new ScheduleAttendeeId(schdlSn, esntlId)))
                .isPresent();
    }

    private Schedule findSchedule(Long schdlSn) {
        return scheduleRepository.findById(schdlSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    private static boolean hasText(String value) {
        return ScheduleDraft.hasText(value);
    }

    /** 첨부 → 사용자 순으로 잠근다. 파일 추가와 계정 삭제가 같은 순서로 잠그므로 서로 기다리다 멈추지 않는다. */
    private LockedUsers lockAttachmentsAndUsers(Collection<Long> previousAtchFileSns, Long nextAtchFileSn, Collection<String> usersToLock) {
        // 지금 붙어 있는 것을 그대로 두는 저장은 첨부를 잠그지 않는다.
        List<Long> released = previousAtchFileSns.stream().filter(sn -> !sn.equals(nextAtchFileSn)).distinct().toList();
        boolean attached = nextAtchFileSn != null && !previousAtchFileSns.contains(nextAtchFileSn);
        if (attached) {
            attachmentAssignmentPolicy.assertAssignable(nextAtchFileSn);
        }
        if (attached || !released.isEmpty()) {
            List<Long> masters = new ArrayList<>(released);
            masters.add(nextAtchFileSn);
            attachmentAssignmentPolicy.lockMastersInOrder(masters.toArray(Long[]::new));
        }
        LockedUsers lockedUsers = attendees.lock(usersToLock);
        if (attached) {
            attachmentAssignmentPolicy.assertLockedAssignable(nextAtchFileSn);
        }
        return lockedUsers;
    }

    private static List<Long> present(Long value) {
        return value == null ? List.of() : List.of(value);
    }

    /** 일정 행을 잠그며 다시 읽는다. 기다리는 사이 지워졌으면 404 다. */
    private void lockSchedule(Schedule entity) {
        try {
            scheduleRepository.refreshForUpdate(entity);
        } catch (ObjectRetrievalFailureException deletedWhileWaiting) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }

    /** 이후 회차를 번호 순으로 잠그며 읽는다. 잠그기 전에 한 확인을 잠근 뒤에 다시 한다. */
    private List<Schedule> lockFollowing(Schedule opened, List<ScheduleOccurrenceDto> following) {
        if (following.isEmpty()) {
            return List.of();
        }
        List<Schedule> rows = scheduleRepository.findBySchdlSnInOrderBySchdlSnAsc(
                following.stream().map(ScheduleOccurrenceDto::schdlSn).toList());
        ScheduleFollowing.assertAsSeen(opened, following, rows.stream().map(ScheduleRepository.Occurrence::of).toList());
        ScheduleFollowing.assertNotEnded(rows, ServiceTime.now());
        return rows;
    }

    /** 잠그기 전에 먼저 본다. 남의 일정 번호를 섞어 보내 그 행과 참석자를 잠그게 하지 못한다. */
    private List<ScheduleRepository.Occurrence> readFollowing(Schedule opened, List<ScheduleOccurrenceDto> following) {
        if (following.isEmpty()) {
            return List.of();
        }
        List<ScheduleRepository.Occurrence> rows = scheduleRepository.findOccurrences(
                following.stream().map(ScheduleOccurrenceDto::schdlSn).toList());
        ScheduleFollowing.assertAsSeen(opened, following, rows);
        return rows;
    }

    /** 이후 회차의 공유 범위까지 먼저 판정한다. 첨부를 준비하거나 사람을 세는 일보다 앞서야 거부 이유가 바뀌지 않는다. */
    private void assertFollowingDeletable(Schedule opened, List<ScheduleOccurrenceDto> following) {
        readFollowing(opened, following).forEach(row -> assertCompanyWideDelete(row.schdlSeCd()));
    }

    private static List<Long> numbersOf(Long schdlSn, List<ScheduleOccurrenceDto> following) {
        return Stream.concat(Stream.of(schdlSn), following.stream().map(ScheduleOccurrenceDto::schdlSn)).toList();
    }

    /** 반복의 회차마다 저장할 값. 반복이 아니면 하나다. */
    private static List<ScheduleDraft> occurrencesOf(ScheduleRepeatDto requested, ScheduleDraft draft) {
        if (requested == null) {
            return List.of(draft);
        }
        LocalDate first = draft.beginDate();
        ScheduleRepeat repeat = new ScheduleRepeat(ScheduleRepeat.Unit.valueOf(requested.unit()), requested.every(),
                requested.days() == null ? Set.of() : Set.copyOf(requested.days()),
                LocalDate.parse(requested.lastYmd(), DateTimeFormatter.BASIC_ISO_DATE));
        if (!repeat.includes(first)) {
            throw ScheduleDraft.invalid("되풀이할 요일에 시작일의 요일을 넣어 주세요.");
        }
        if (!repeat.endsWithinAYearOf(first)) {
            throw ScheduleDraft.invalid("반복을 끝내는 날은 시작일부터 1년 안에서 정해 주세요.");
        }
        List<LocalDate> dates = repeat.datesFrom(first);
        if (dates.size() < ScheduleRepeat.MIN_OCCURRENCES) {
            throw ScheduleDraft.invalid("끝내는 날까지 되풀이되는 날이 없습니다. 반복이나 끝내는 날을 바꿔 주세요.");
        }
        if (dates.size() > ScheduleRepeat.MAX_OCCURRENCES) {
            throw ScheduleDraft.invalid("반복은 한 번에 " + ScheduleRepeat.MAX_OCCURRENCES + "회까지 등록할 수 있습니다. 끝내는 날을 당겨 주세요.");
        }
        return dates.stream().map(date -> draft.movedBy(ChronoUnit.DAYS.between(first, date))).toList();
    }

    /** 일정을 등록하고 번호를 돌려준다. 반복이면 회차마다 등록하고 첫 회차의 번호를 돌려준다. */
    @Transactional
    public Long createSchedule(String userId, ScheduleDto dto) {
        List<ScheduleDraft> occurrences = occurrencesOf(dto.getRepeat(), ScheduleDraft.of(dto, null));
        boolean official = Schedule.DEPARTMENT.equals(dto.getPsnSeCd()) || Schedule.COMPANY.equals(dto.getPsnSeCd());
        String actor = SecurityUtil.getCurrentEsntlId().orElse(null);
        List<String> requested = ScheduleAttendees.requested(dto.getAttendeeIds(), official ? null : actor);
        List<String> invited = requested == null ? List.of() : requested;
        LockedUsers lockedUsers = lockAttachmentsAndUsers(List.of(), dto.getAtchFileSn(), invited);
        attendees.assertInvitable(invited, lockedUsers);
        LocalDateTime now = ServiceTime.now();
        String deptId = resolveDeptId(userId);
        if (Schedule.DEPARTMENT.equals(dto.getPsnSeCd()) && DEFAULT_ORG_ID.equals(deptId)) {
            throw ScheduleDraft.invalid("소속 부서가 있어야 부서 공식 일정을 등록할 수 있습니다.");
        }
        ScheduleNotices notices = new ScheduleNotices();
        Long first = null;
        for (ScheduleDraft occurrence : occurrences) {
            Schedule entity = newSchedule(userId, deptId, dto, occurrence, now);
            entity.joinRepeat(first);
            // frstRgtrId 는 표준 Auditing(@CreatedBy)이 설정하므로 빌더에서 제외
            Schedule saved = scheduleRepository.save(entity);
            if (first == null) {
                first = saved.getSchdlSn();
                if (occurrences.size() > 1) {
                    saved.joinRepeat(first);
                }
            }
            attendees.invite(saved, invited, actor, now, notices);
        }
        attendees.send(notices, lockedUsers);
        return first;
    }

    private static Schedule newSchedule(String userId, String deptId, ScheduleDto dto, ScheduleDraft draft, LocalDateTime now) {
        // [소유자 고정] 조회(searchSchedules/findMonthlySchedules/findVisibleSchedulesByDateRange)와 소유 판정이
        //   담당자·소속 부서 기준으로 동작한다. 담당자를 클라이언트 DTO 값으로 두면
        //   ① 미전송 시 null 이 되어 등록해도 어떤 목록에도 나타나지 않고(저장축↔조회축 단절),
        //   ② 타인의 loginId 를 실어 보내 남의 일정으로 위조할 수 있다(매스어사인먼트).
        //   그래서 인증 주체(loginId)로 고정한다 — BE 헌법 제8조 2항(소유 컬럼이 실제 저장하는 축과 일치),
        //   BoardService.createPost 의 저자 위조 차단과 동일한 패턴.
        Schedule entity = Schedule.builder()
                .schdlSeCd(draft.scope())
                // [부서 귀속] 소속 조직은 서버가 정한다. 클라이언트 값을 신뢰하면 남의 부서 일정으로
                //   끼워 넣을 수 있고, 미전송 시 null 이 되어 부서 목록에서 사라진다.
                .schdlDeptId(deptId)
                .schdlKndCd(dto.getSchdlKndCd())
                .schdlNm(draft.name())
                .schdlCn(dto.getSchdlCn())
                .schdlBgngYmd(draft.beginYmd())
                .schdlEndYmd(draft.endYmd())
                .schdlPlcNm(dto.getSchdlPlcNm())
                .schdlImprtCd(dto.getSchdlImprtCd())
                .schdlPicId(userId)
                .schdlIpAddr(dto.getSchdlIpAddr())
                .reptSeCd(dto.getReptSeCd())
                .atchFileSn(dto.getAtchFileSn())
                .build();
        entity.designateOrganizer(dto.getPsnSeCd() == null ? Schedule.PERSONAL : dto.getPsnSeCd());
        entity.changeTimes(draft.beginHm(), draft.endHm());
        draft.scheduleReminder(entity, null, now);
        return entity;
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updateSchedule(Long schdlSn, String userId, ScheduleDto dto) {
        update(schdlSn, userId, dto, List.of(), target ->
                assertPersonalOwnerOrPermission(target, "SCHEDULE_UPDATE_ALL")); // [IDOR] 소유자/관리자만 수정
    }

    /**
     * 지금 일정과 화면이 고른 이후 회차를 함께 고친다. 날짜를 뺀 내용이 지금 일정과 똑같은 회차만 받는다 — 저장한 결과가 고친 사람이 본
     * 화면과 같아야, 공유 범위나 참석자가 다른 회차에 새 내용이 붙지 않는다.
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updateFollowing(Long schdlSn, String userId, ScheduleDto dto, List<ScheduleOccurrenceDto> following) {
        update(schdlSn, userId, dto, following, target -> {
            assertPersonalOwnerOrPermission(target, "SCHEDULE_UPDATE_ALL");
            assertReadsSchedules();
            assertSeesWholeRepeat(target);
        });
    }

    private void update(Long schdlSn, String userId, ScheduleDto dto, List<ScheduleOccurrenceDto> following, Consumer<Schedule> authorize) {
        Runnable action = () -> {
            Schedule entity = findSchedule(Objects.requireNonNull(schdlSn));
            authorize.accept(entity);
            // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다(인가 판정 뒤).
            EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
            readFollowing(entity, following);
            if (dto.getRepeat() != null) {
                throw ScheduleDraft.invalid("반복은 등록할 때만 정할 수 있습니다.");
            }
            ScheduleDraft draft = ScheduleDraft.of(dto, entity);

            List<String> currentAttendees = attendees.idsOf(schdlSn);
            ScheduleAttendees.Editors editors = attendees.editors(entity, SecurityUtil.getCurrentEsntlId().orElse(null));
            List<String> requested = ScheduleAttendees.requested(dto.getAttendeeIds(), editors.registrar().stream().findFirst().orElse(null));
            if (requested == null && !draft.shared() && !currentAttendees.isEmpty()) {
                // 참석자를 보이지 않는 옛 화면은 개인 일정을 "나만 볼 수 있습니다"라고 설명한다. 조용히 유지하면 혼자 보는 줄 알고 쓴
                // 내용이 참석자에게 열린다.
                throw ScheduleDraft.invalid("참석자가 있는 개인 일정입니다. 화면을 새로고침해 참석자를 확인한 뒤 다시 저장해 주세요.");
            }
            Long previousAtchFileSn = entity.getAtchFileSn();
            // 함께 고치는 회차는 첨부와 참석자도 지금 일정과 같으므로 잠글 것이 같다.
            LockedUsers lockedUsers = lockAttachmentsAndUsers(present(previousAtchFileSn), dto.getAtchFileSn(),
                    editors.withOthers(currentAttendees, requested));
            // 버전이 그대로면 위에서 검증에 쓴 시각과 참석자도 그대로다.
            lockSchedule(entity);
            EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());

            List<Schedule> targets = Stream.concat(Stream.of(entity), lockFollowing(entity, following).stream()).toList();
            Map<Long, List<ScheduleAttendee>> rows = attendees.rowsOf(targets);
            assertSameContents(targets, rows);
            LocalDateTime now = ServiceTime.now();
            LocalDate opensOn = targets.size() == 1 ? null : entity.period().beginDate();
            ScheduleAttendees.Change change = attendees.plan(rows.get(schdlSn), requested, lockedUsers);
            // 등록 뒤 소유자의 부서가 바뀌었으면 옛 부서에 공유된다. 대행 수정자의 부서로 옮기면 다른 부서에 내용이 열리므로 소유자 기준이다.
            String sharedDeptId = ScheduleDraft.DEPARTMENT.equals(draft.scope()) && !ScheduleDraft.DEPARTMENT.equals(entity.getSchdlSeCd())
                    ? resolveDeptId(entity.getFrstRgtrId()) : null;
            ScheduleNotices notices = new ScheduleNotices();
            for (Schedule target : targets) {
                ScheduleAttendees.Before before = ScheduleAttendees.Before.of(target);
                write(target, userId, dto, target == entity ? draft
                        : draft.movedBy(ChronoUnit.DAYS.between(opensOn, target.period().beginDate())), before.period(), now);
                if (sharedDeptId != null) {
                    target.shareWithDepartment(sharedDeptId);
                }
                attendees.apply(target, before, target == entity ? change
                        : ScheduleAttendees.compare(rows.get(target.getSchdlSn()), requested), editors, now, notices);
            }
            attendees.send(notices, lockedUsers);
            if (previousAtchFileSn != null && !Objects.equals(previousAtchFileSn, entity.getAtchFileSn())) {
                scheduleRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
            }
        };
        runWithPreparedDiscards(() -> {
            Schedule existing = findSchedule(Objects.requireNonNull(schdlSn));
            authorize.accept(existing);
            Long previous = existing.getAtchFileSn();
            return Objects.equals(previous, dto.getAtchFileSn()) ? List.of() : present(previous);
        }, action);
    }

    /** 요청에 실린 회차는 모두 지금 일정과 같은 내용이어야 한다. 화면은 같은 회차만 고르므로 다르면 그 사이 바뀐 것이다. */
    private static void assertSameContents(List<Schedule> targets, Map<Long, List<ScheduleAttendee>> rows) {
        long different = targets.stream().map(target -> ScheduleContents.of(target,
                rows.get(target.getSchdlSn()).stream().map(ScheduleAttendee::esntlId).toList())).distinct().count();
        if (different > 1) {
            throw ScheduleFollowing.changed("지금 일정과 내용이 다른 이후 일정이 있어 저장하지 않았습니다. 다시 불러온 뒤 확인해 주세요.");
        }
    }

    private static void write(Schedule entity, String userId, ScheduleDto dto, ScheduleDraft draft, SchedulePeriod before, LocalDateTime now) {
        entity.updateAll(
                draft.name(),
                dto.getSchdlCn(),
                draft.scope(),
                dto.getSchdlKndCd(),
                draft.beginYmd(),
                draft.endYmd(),
                dto.getSchdlPlcNm(),
                dto.getSchdlImprtCd(),
                // 인수는 공식 일정의 권한자가 자기 자신에게만 한다. 요청 본문의 담당자 ID는 쓰지 않는다.
                Boolean.TRUE.equals(dto.getTakeCharge()) ? SecurityUtil.getCurrentLoginId().filter(ScheduleService::hasText)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED)) : entity.getSchdlPicId(),
                dto.getReptSeCd(),
                dto.getAtchFileSn());
        entity.changeTimes(draft.beginHm(), draft.endHm());
        draft.scheduleReminder(entity, before, now);
        entity.setLastMdfrId(userId);
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteSchedule(@NonNull Long schdlSn, String userId, Integer version) {
        // 소유 축은 frstRgtrId(loginId)다. 매개변수 userId 가 아니라 SecurityUtil 이 SecurityContext 에서 읽은 loginId 로
        // 소유자/관리자를 판정한다(IDOR 방어).
        delete(schdlSn, version, List.of(), target ->
                assertPersonalOwnerOrPermission(target, "SCHEDULE_DELETE_ALL"));
    }

    /** 지금 일정과 화면이 고른 이후 회차를 함께 지운다. 내용이 달라진 회차도 지운다 — 없어진 회의의 일부만 남기지 않는다. */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteFollowing(@NonNull Long schdlSn, Integer version, List<ScheduleOccurrenceDto> following) {
        delete(schdlSn, version, following, target -> {
            assertPersonalOwnerOrPermission(target, "SCHEDULE_DELETE_ALL");
            assertReadsSchedules();
            assertSeesWholeRepeat(target);
        });
    }

    /** 한 번에 지우며 잠글 수 있는 사람 수. 회차마다 참석자를 다르게 두면 회차 수만큼 늘어난다. */
    static final int MAX_PEOPLE_PER_DELETE = 300;

    private void delete(Long schdlSn, Integer version, List<ScheduleOccurrenceDto> following, Consumer<Schedule> mayDelete) {
        // 전사 일정은 삭제 대행 권한 보유자만 지운다.
        Consumer<Schedule> authorize = mayDelete.andThen(target -> assertCompanyWideDelete(target.getSchdlSeCd()));
        List<Long> numbers = numbersOf(schdlSn, following);
        Runnable action = () -> {
            Schedule entity = findSchedule(schdlSn);
            authorize.accept(entity);
            // 권한 판정 뒤에 버전을 검사해 무권한 호출자에게 400/409 로 버전 요구를 흘리지 않는다.
            EntityVersions.assertCurrent(version, entity.getVersion());
            assertFollowingDeletable(entity, following);

            ScheduleAttendees.Editors editors = attendees.editors(entity, SecurityUtil.getCurrentEsntlId().orElse(null));
            List<Long> atchFileSns = attachmentsOf(entity, following);
            Set<String> people = editors.withOthers(attendees.idsOf(numbers), null);
            if (!following.isEmpty() && people.size() > MAX_PEOPLE_PER_DELETE) {
                throw ScheduleDraft.invalid("참석자가 " + MAX_PEOPLE_PER_DELETE + "명을 넘어 한 번에 지울 수 없습니다. 뒤쪽 일정부터 나누어 지워 주세요.");
            }
            LockedUsers lockedUsers = lockAttachmentsAndUsers(atchFileSns, null, people);
            lockSchedule(entity);
            // 공유 범위가 바뀌었으면 버전도 다르므로, 버전이 그대로면 위의 인가 판정도 그대로다.
            EntityVersions.assertCurrent(version, entity.getVersion());
            List<Schedule> others = lockFollowing(entity, following);
            others.forEach(authorize);
            List<Schedule> targets = Stream.concat(Stream.of(entity), others.stream()).toList();
            Map<Long, List<ScheduleAttendee>> invited = attendees.rowsOf(targets);
            LocalDateTime now = ServiceTime.now();
            ScheduleNotices notices = new ScheduleNotices();
            for (Schedule target : targets) {
                scheduleRepository.delete(target);
                attendees.cancel(target, invited.get(target.getSchdlSn()), editors, now, notices);
            }
            attendees.send(notices, lockedUsers);
            if (!atchFileSns.isEmpty()) {
                scheduleRepository.flush();
                atchFileSns.forEach(atchFileSn -> attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn));
            }
        };
        runWithPreparedDiscards(() -> {
            Schedule existing = findSchedule(schdlSn);
            authorize.accept(existing);
            assertFollowingDeletable(existing, following);
            return attachmentsOf(existing, following);
        }, action);
    }

    /** 함께 지울 회차의 첨부. 회차끼리 같은 첨부를 쓰거나 따로 바꿔 둔 첨부가 있을 수 있다. */
    private List<Long> attachmentsOf(Schedule entity, List<ScheduleOccurrenceDto> following) {
        return following.isEmpty() ? present(entity.getAtchFileSn())
                : scheduleRepository.findAttachmentsOf(numbersOf(entity.getSchdlSn(), following));
    }

    /** 첨부를 정리할 준비를 트랜잭션과 행 잠금 밖에서 마친 뒤 저장한다. */
    private void runWithPreparedDiscards(Supplier<List<Long>> candidates, Runnable action) {
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscards(candidates, action);
            return;
        }
        action.run();
    }

    private Page<ScheduleDto> convertPageToDto(Page<Schedule> page) {
        Companions companions = companionsOf(page.getContent());
        return page.map(entity -> convertToDto(entity, companions));
    }

    private List<ScheduleDto> convertListToDto(List<Schedule> rows) {
        Companions companions = companionsOf(rows);
        return rows.stream().map(entity -> convertToDto(entity, companions)).collect(Collectors.toList());
    }

    private ScheduleDto convertToDto(Schedule entity) {
        return convertToDto(entity, companionsOf(List.of(entity)));
    }

    /** 일정마다 붙이는 값. 행마다 따로 읽지 않게 목록 전체를 한 번씩 읽는다. */
    private record Companions(Map<String, String> authorNames, Map<Long, Integer> attendeeCounts, Map<Long, String> myResponses) {
    }

    private Companions companionsOf(List<Schedule> rows) {
        List<Long> schdlSns = rows.stream().map(Schedule::getSchdlSn).filter(Objects::nonNull).toList();
        if (schdlSns.isEmpty()) {
            return new Companions(resolveAuthorNames(rows), Map.of(), Map.of());
        }
        Map<Long, Integer> counts = attendeeRepository.countBySchedules(schdlSns).stream()
                .collect(Collectors.toMap(ScheduleAttendeeRepository.AttendeeCount::schdlSn, row -> row.count().intValue()));
        Map<Long, String> responses = counts.isEmpty() ? Map.of()
                : SecurityUtil.getCurrentEsntlId().filter(ScheduleService::hasText)
                        .map(esntlId -> attendeeRepository.findResponses(counts.keySet(), esntlId).stream()
                                .collect(Collectors.toMap(ScheduleAttendeeRepository.ResponseOf::schdlSn,
                                        ScheduleAttendeeRepository.ResponseOf::atndRspnsCd)))
                        .orElse(Map.of());
        return new Companions(resolveAuthorNames(rows), counts, responses);
    }

    private ScheduleDto convertToDto(Schedule entity, Companions companions) {
        ScheduleDto dto = scheduleMapper.toDto(entity);
        String authorId = authorKey(entity);
        dto.setAuthorNm(authorId != null ? companions.authorNames().get(authorId) : null);
        if (entity.isOfficial() && hasText(entity.getSchdlPicId())) {
            dto.setManagerNm(companions.authorNames().get(entity.getSchdlPicId()));
        }
        dto.setAttendeeCount(companions.attendeeCounts().getOrDefault(entity.getSchdlSn(), 0));
        dto.setMyAtndRspnsCd(companions.myResponses().get(entity.getSchdlSn()));
        dto.setRepeated(entity.getReptSchdlSn() != null);
        dto.setEditable(canModify(entity, "SCHEDULE_UPDATE", "SCHEDULE_UPDATE_ALL"));
        dto.setDeletable(canModify(entity, "SCHEDULE_DELETE", "SCHEDULE_DELETE_ALL"));
        return dto;
    }

    private java.util.Map<String, String> resolveAuthorNames(List<Schedule> rows) {
        java.util.Set<String> ids = rows.stream()
                .flatMap(row -> row.isOfficial() ? Stream.of(authorKey(row), row.getSchdlPicId()) : Stream.of(authorKey(row)))
                .filter(ScheduleService::hasText)
                .collect(Collectors.toCollection(java.util.LinkedHashSet::new));
        if (ids.isEmpty()) {
            return java.util.Map.of();
        }
        var found = userRepository.findByUserIdIn(ids);
        if (found == null || found.isEmpty()) {
            return java.util.Map.of();
        }
        java.util.Map<String, String> map = new java.util.HashMap<>();
        found.stream()
                .filter(u -> hasText(u.getUserId()) && hasText(u.getUserNm()))
                .forEach(u -> map.put(u.getUserId(), u.getUserNm()));
        return map;
    }

    private static String authorKey(Schedule entity) {
        return hasText(entity.getFrstRgtrId()) ? entity.getFrstRgtrId() : entity.getSchdlPicId();
    }

    /**
     * 화면의 수정·삭제 단추에 쓰는 값이다. 공식 일정과 전사 공유는 기능 권한과 대행 권한이 모두 필요하다.
     * 등록 이력만으로 쓸 수 있는 경우는 개인 주관인 기본·부서 공유뿐이다. 인가는 쓰기 경로가 집행한다.
     */
    private boolean canModify(Schedule entity, String operationPermission, String overridePermission) {
        if (!SecurityUtil.hasPermission(operationPermission)) {
            return false;
        }
        if (SecurityUtil.hasPermission(overridePermission)) {
            return true;
        }
        if (entity.isOfficial() || ScheduleDraft.COMPANY_WIDE.equals(entity.getSchdlSeCd())) {
            return false;
        }
        String owner = entity.getFrstRgtrId();
        return StringUtils.hasText(owner)
                && SecurityUtil.getCurrentLoginId().filter(owner::equals).isPresent();
    }
}
