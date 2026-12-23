package nuri.business.service.schedule;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleAttendee;
import nuri.business.domain.schedule.ScheduleAttendeeId;
import nuri.business.domain.schedule.ScheduleAttendeeRepository;
import nuri.business.domain.schedule.SchedulePeriod;
import nuri.business.domain.schedule.ScheduleReminder;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.business.service.schedule.dto.ScheduleAttendeeDto;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleMapper;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import org.springframework.context.ApplicationEventPublisher;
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
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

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
    /**
     * 일정 구분 — 부서 공유(1)·개인(2)·전사(3). 전사 일정은 로그인 사용자 모두의 달력에 보이고, 만들고 고치고 지우는 일은
     * 일정 수정·삭제 대행 권한 보유자만 한다(등록자라도 권한이 없으면 못 한다, H3).
     */
    static final String COMPANY_WIDE = "3";
    private static final Set<String> SCOPES = Set.of("1", "2", COMPANY_WIDE);

    /** 일정 구분을 정규화한다. 빈 문자열·공백은 미지정(null)으로 저장해 DB CHECK 제약과 맞춘다. */
    private static String normalizeScope(String schdlSeCd) {
        return hasText(schdlSeCd) ? schdlSeCd.trim() : null;
    }

    /** 일정 구분을 확인하고 전사 일정이면 수정 대행 권한을 요구한다. 비어 있는 구분도 받는다(개인 목록·달력이 담당자로 거른다). */
    private static void assertScope(String schdlSeCd) {
        if (schdlSeCd == null) return;
        if (!SCOPES.contains(schdlSeCd)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정 공유 범위를 확인해 주세요.");
        }
        if (COMPANY_WIDE.equals(schdlSeCd)) {
            SecurityUtil.assertPermission("SCHEDULE_UPDATE_ALL");
        }
    }

    /** 저장된 전사 일정을 고치려면 일정 수정 대행 권한이 있어야 한다 — 등록자라도 권한이 없으면 403 이다. */
    private static void assertCompanyWideUpdate(String storedScope) {
        if (COMPANY_WIDE.equals(storedScope)) {
            SecurityUtil.assertPermission("SCHEDULE_UPDATE_ALL");
        }
    }

    /** 저장된 전사 일정을 지우려면 일정 삭제 대행 권한이 있어야 한다 — 등록자라도 권한이 없으면 403 이다. */
    private static void assertCompanyWideDelete(String storedScope) {
        if (COMPANY_WIDE.equals(storedScope)) {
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
        return convertPageToDto(scheduleRepository.searchDeptSchedules(schdlSeCd, resolveDeptId(loginId), escapeLike(searchWrd), Objects.requireNonNull(pageable)));
    }

    private static String escapeLike(String raw) {
        if (raw == null || raw.isEmpty()) {
            return raw;
        }
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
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
        boolean sharedCompanyWide = COMPANY_WIDE.equals(entity.getSchdlSeCd())
                && SecurityUtil.getCurrentLoginId().filter(ScheduleService::hasText).isPresent();
        if (!sharedWithCurrentDepartment && !sharedCompanyWide && !currentUserAttends(schdlSn)) {
            SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "SCHEDULE_READ_ALL");
        }
        ScheduleDto dto = convertToDto(entity);
        dto.setAttendees(attendeeRepository.findViews(schdlSn).stream()
                .map(view -> new ScheduleAttendeeDto(view.esntlId(), view.userNm(), view.deptNm(), view.atndRspnsCd(), view.rspnsDt()))
                .toList());
        return dto;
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

    private static final Pattern STORAGE_DATE = Pattern.compile(Ymd.OPTIONAL_PATTERN);

    /**
     * 등록·수정의 시작일은 필수다. 월별 달력({@code findMonthlySchedules})과 기간 조회가 시작일로 거르므로 시작일 없이 저장된
     * 일정은 어느 달력에도 나타나지 않는다. 응답 계약은 시작일을 비울 수 있게 둔다 — 시작일 없이 저장된 기존 일정도 목록에서
     * 계속 읽혀야 한다({@code ScheduleDto}).
     */
    private static void requireStartDate(ScheduleDto dto) {
        if (!hasText(dto.getSchdlBgngYmd())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정 시작일을 입력하세요.");
        }
    }

    private static String requireScheduleName(ScheduleDto dto) {
        if (!hasText(dto.getSchdlNm())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정명을 입력해 주세요.");
        }
        return dto.getSchdlNm().trim();
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private static String normalizeAndValidateDate(String value) {
        if (value == null || value.isEmpty()) {
            return null;
        }
        if (!STORAGE_DATE.matcher(value).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "유효하지 않은 날짜 형식입니다: " + value);
        }
        return value;
    }

    private static String validateEndDateOrder(String startYmd, String rawEndDate) {
        String endYmd = normalizeAndValidateDate(rawEndDate);
        if (endYmd != null && endYmd.compareTo(startYmd) < 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정 종료일은 시작일보다 빠를 수 없습니다.");
        }
        return endYmd;
    }

    /** 검증을 마친 저장 값. 요청이 보내지 않은 시각·미리 알림은 지금 값으로 채운 결과다. */
    private record Draft(String scope, String name, String beginYmd, String endYmd, String beginHm, String endHm,
                         SchedulePeriod period, String reminderCode) {
        boolean shared() {
            return "1".equals(scope) || COMPANY_WIDE.equals(scope);
        }
    }

    /** 요청을 검증해 저장할 값을 정한다. {@code current} 가 null 이면 새 일정이다. */
    private static Draft draft(ScheduleDto dto, Schedule current) {
        requireStartDate(dto);
        if (current != null) {
            // 전사 일정을 고치거나 전사로 바꾸는 일은 대행 권한 보유자만 — 등록자라는 이유로 전사 공지를 고치지 못한다.
            assertCompanyWideUpdate(current.getSchdlSeCd());
        }
        String scope = normalizeScope(dto.getSchdlSeCd());
        assertScope(scope);
        String name = requireScheduleName(dto);
        String beginYmd = normalizeAndValidateDate(dto.getSchdlBgngYmd());
        String endYmd = validateEndDateOrder(beginYmd, dto.getSchdlEndYmd());
        String beginHm = keepOrChange(dto.getSchdlBgngHm(), current == null ? null : current.getSchdlBgngHm());
        String endHm = keepOrChange(dto.getSchdlEndHm(), current == null ? null : current.getSchdlEndHm());
        SchedulePeriod period = validatePeriod(beginYmd, beginHm, endYmd, endHm);
        String reminderCode = keepOrChange(dto.getBfhdNotiSeCd(), current == null ? null : current.getBfhdNotiSeCd());
        if (reminderCode != null && ScheduleReminder.of(reminderCode).filter(reminder -> reminder.supports(period)).isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    period.allDay() ? "종일 일정의 미리 알림은 하루 전이나 당일만 고를 수 있습니다." : "미리 알림을 확인해 주세요.");
        }
        return new Draft(scope, name, beginYmd, endYmd, beginHm, endHm, period, reminderCode);
    }

    /** 보내지 않으면(null) 지금 값을 유지하고, 빈 문자열이면 비우고, 값이면 바꾼다. */
    private static String keepOrChange(String requested, String current) {
        if (requested == null) {
            return current;
        }
        return requested.isEmpty() ? null : requested;
    }

    private static final Pattern STORAGE_TIME = Pattern.compile(SchedulePeriod.TIME_PATTERN);

    private static SchedulePeriod validatePeriod(String beginYmd, String beginHm, String endYmd, String endHm) {
        if ((beginHm == null) != (endHm == null)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "시작 시각과 종료 시각을 모두 입력해 주세요.");
        }
        if (beginHm != null && !(STORAGE_TIME.matcher(beginHm).matches() && STORAGE_TIME.matcher(endHm).matches())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "시각은 HHmm 형식이어야 합니다.");
        }
        SchedulePeriod period = SchedulePeriod.of(beginYmd, beginHm, endYmd, endHm);
        if (period == null || !period.ordered()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정 종료 시각은 시작 시각보다 늦어야 합니다.");
        }
        return period;
    }

    /**
     * 미리 알림을 보낼 시각을 정한다. 시작이나 고른 때가 바뀐 저장만 다시 계산한다 — 종료 시각이나 내용만 고친 저장이 다시 계산하면,
     * 서버가 늦어 아직 보내지 못한 알림을 지운다. 다시 계산한 시각이 이미 지났으면 보내지 않는다.
     */
    private static void scheduleReminder(Schedule entity, SchedulePeriod before, Draft draft, LocalDateTime now) {
        SchedulePeriod period = draft.period();
        boolean sameStart = before != null && before.allDay() == period.allDay() && before.start().equals(period.start());
        if (sameStart && Objects.equals(entity.getBfhdNotiSeCd(), draft.reminderCode())) {
            return;
        }
        LocalDateTime dueAt = ScheduleReminder.of(draft.reminderCode()).map(reminder -> reminder.dueAt(period))
                .filter(due -> due.isAfter(now)).orElse(null);
        entity.changeReminder(draft.reminderCode(), dueAt);
    }

    /** 첨부 → 사용자 순으로 잠근다. 파일 추가와 계정 삭제가 같은 순서로 잠그므로 서로 기다리다 멈추지 않는다. */
    private LockedUsers lockAttachmentsAndUsers(Long previousAtchFileSn, Long nextAtchFileSn, List<String> usersToLock) {
        boolean attachmentChanged = !Objects.equals(previousAtchFileSn, nextAtchFileSn);
        if (attachmentChanged) {
            if (nextAtchFileSn != null) {
                attachmentAssignmentPolicy.assertAssignable(nextAtchFileSn);
            }
            attachmentAssignmentPolicy.lockMastersInOrder(previousAtchFileSn, nextAtchFileSn);
        }
        LockedUsers lockedUsers = attendees.lock(usersToLock);
        if (attachmentChanged && nextAtchFileSn != null) {
            attachmentAssignmentPolicy.assertLockedAssignable(nextAtchFileSn);
        }
        return lockedUsers;
    }

    /** 일정 행을 잠그며 다시 읽는다. 기다리는 사이 지워졌으면 404 다. */
    private void lockSchedule(Schedule entity) {
        try {
            scheduleRepository.refreshForUpdate(entity);
        } catch (ObjectRetrievalFailureException deletedWhileWaiting) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }

    /** 알림을 받을 수 있는 사람 — 지금 참석자, 새로 넣을 사람, 등록자. */
    private List<String> peopleOf(Schedule entity, List<String> attendeeIds, List<String> requested, String actorEsntlId) {
        List<String> people = new ArrayList<>(attendeeIds);
        if (requested != null) {
            people.addAll(requested);
        }
        attendees.registrarOf(entity).filter(registrar -> !registrar.equals(actorEsntlId)).ifPresent(people::add);
        return people;
    }

    @Transactional
    public Long createSchedule(String userId, ScheduleDto dto) {
        Draft draft = draft(dto, null);
        Long atchFileSn = dto.getAtchFileSn();
        List<String> requested = ScheduleAttendees.requested(dto.getAttendeeIds(),
                SecurityUtil.getCurrentEsntlId().orElse(null));
        LockedUsers lockedUsers = lockAttachmentsAndUsers(null, atchFileSn, requested == null ? List.of() : requested);
        LocalDateTime now = ServiceTime.now();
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
                .schdlDeptId(resolveDeptId(userId))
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
                .atchFileSn(atchFileSn)
                .build();
        entity.changeTimes(draft.beginHm(), draft.endHm());
        scheduleReminder(entity, null, draft, now);
        // frstRgtrId 는 표준 Auditing(@CreatedBy)이 설정하므로 빌더에서 제외
        Schedule saved = scheduleRepository.save(entity);
        attendees.invite(saved, requested, lockedUsers, now);
        return saved.getSchdlSn();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updateSchedule(Long schdlSn, String userId, ScheduleDto dto) {
        java.util.function.Consumer<Schedule> authorize = target ->
                SecurityUtil.assertOwnerOrPermission(target.getFrstRgtrId(), "SCHEDULE_UPDATE_ALL"); // [IDOR] 소유자/관리자만 수정
        Runnable action = () -> {
            Schedule entity = findSchedule(Objects.requireNonNull(schdlSn));
            authorize.accept(entity);
            // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다(인가 판정 뒤).
            EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
            Draft draft = draft(dto, entity);

            String actorEsntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
            List<String> currentAttendees = attendees.idsOf(schdlSn);
            List<String> requested = ScheduleAttendees.requested(dto.getAttendeeIds(), attendees.registrarOf(entity).orElse(null));
            if (requested == null && !draft.shared() && !currentAttendees.isEmpty()) {
                // 참석자를 보이지 않는 옛 화면은 개인 일정을 "나만 볼 수 있습니다"라고 설명한다. 조용히 유지하면 혼자 보는 줄 알고 쓴
                // 내용이 참석자에게 열린다.
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "참석자가 있는 개인 일정입니다. 화면을 새로고침해 참석자를 확인한 뒤 다시 저장해 주세요.");
            }
            Long previousAtchFileSn = entity.getAtchFileSn();
            Long atchFileSn = dto.getAtchFileSn();
            LockedUsers lockedUsers = lockAttachmentsAndUsers(previousAtchFileSn, atchFileSn,
                    peopleOf(entity, currentAttendees, requested, actorEsntlId));
            // 버전이 그대로면 위에서 검증에 쓴 시각과 참석자도 그대로다.
            lockSchedule(entity);
            EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());

            LocalDateTime now = ServiceTime.now();
            ScheduleAttendees.Before before = ScheduleAttendees.Before.of(entity);
            ScheduleAttendees.Change change = attendees.plan(schdlSn, requested, lockedUsers);
            boolean becomesDepartmentShared = "1".equals(draft.scope()) && !"1".equals(entity.getSchdlSeCd());
            entity.updateAll(
                    draft.name(),
                    dto.getSchdlCn(),
                    draft.scope(),
                    dto.getSchdlKndCd(),
                    draft.beginYmd(),
                    draft.endYmd(),
                    dto.getSchdlPlcNm(),
                    dto.getSchdlImprtCd(),
                    // [소유자 불변] 담당자는 등록 시 인증 주체로 고정되며 수정으로 재지정하지 않는다.
                    //   DTO 값을 그대로 넘기면 ① null 전송 시 담당자가 지워져 목록(schdlPicId 필터)에서 사라지고
                    //   ② 타인 loginId 로 바꿔 남의 일정으로 넘길 수 있다. create 만 막으면 이 경로로 우회된다.
                    entity.getSchdlPicId(),
                    dto.getReptSeCd(),
                    atchFileSn);
            entity.changeTimes(draft.beginHm(), draft.endHm());
            scheduleReminder(entity, before.period(), draft, now);
            // 등록 뒤 소유자의 부서가 바뀌었으면 옛 부서에 공유된다. 대행 수정자의 부서로 옮기면 다른 부서에 내용이 열리므로 소유자 기준이다.
            if (becomesDepartmentShared) {
                entity.shareWithDepartment(resolveDeptId(entity.getFrstRgtrId()));
            }

            entity.setLastMdfrId(userId);
            attendees.apply(entity, before, change, lockedUsers, actorEsntlId, now);
            if (previousAtchFileSn != null && !Objects.equals(previousAtchFileSn, entity.getAtchFileSn())) {
                scheduleRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                Schedule existing = findSchedule(Objects.requireNonNull(schdlSn));
                authorize.accept(existing);
                Long previous = existing.getAtchFileSn();
                return previous != null && !Objects.equals(previous, dto.getAtchFileSn()) ? previous : null;
            }, action);
            return;
        }
        action.run();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteSchedule(@NonNull Long schdlSn, String userId, Integer version) {
        java.util.function.Consumer<Schedule> authorize = target -> {
            // 소유 축은 frstRgtrId(loginId)다. 매개변수 userId 가 아니라 SecurityUtil 이 SecurityContext 에서 읽은 loginId 로
            // 소유자/관리자를 판정한다(IDOR 방어).
            SecurityUtil.assertOwnerOrPermission(target.getFrstRgtrId(), "SCHEDULE_DELETE_ALL");
            // 전사 일정은 삭제 대행 권한 보유자만 지운다.
            assertCompanyWideDelete(target.getSchdlSeCd());
        };
        Runnable action = () -> {
            Schedule entity = findSchedule(schdlSn);
            authorize.accept(entity);
            // 권한 판정 뒤에 버전을 검사해 무권한 호출자에게 400/409 로 버전 요구를 흘리지 않는다.
            EntityVersions.assertCurrent(version, entity.getVersion());

            String actorEsntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
            Long atchFileSn = entity.getAtchFileSn();
            LockedUsers lockedUsers = lockAttachmentsAndUsers(atchFileSn, null,
                    peopleOf(entity, attendees.idsOf(schdlSn), null, actorEsntlId));
            lockSchedule(entity);
            // 공유 범위가 바뀌었으면 버전도 다르므로, 버전이 그대로면 위의 인가 판정도 그대로다.
            EntityVersions.assertCurrent(version, entity.getVersion());
            List<ScheduleAttendee> invited = attendeeRepository.findBySchedule(schdlSn);
            scheduleRepository.delete(entity);
            attendees.cancel(entity, invited, lockedUsers, actorEsntlId, ServiceTime.now());
            if (atchFileSn != null) {
                scheduleRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                Schedule existing = findSchedule(schdlSn);
                authorize.accept(existing);
                return existing.getAtchFileSn();
            }, action);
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
        dto.setAttendeeCount(companions.attendeeCounts().getOrDefault(entity.getSchdlSn(), 0));
        dto.setMyAtndRspnsCd(companions.myResponses().get(entity.getSchdlSn()));
        dto.setEditable(canModify(entity, "SCHEDULE_UPDATE", "SCHEDULE_UPDATE_ALL"));
        dto.setDeletable(canModify(entity, "SCHEDULE_DELETE", "SCHEDULE_DELETE_ALL"));
        return dto;
    }

    private java.util.Map<String, String> resolveAuthorNames(List<Schedule> rows) {
        java.util.Set<String> ids = rows.stream()
                .map(ScheduleService::authorKey)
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
     * 수정·삭제 가능 여부 — {@code assertOwnerOrPermission(frstRgtrId, 전체권한)} 과 컨트롤러 기능 권한을 예외 대신 boolean 으로
     * 계산한다. 부서 일정은 같은 부서 사람에게 보이지만 고칠 수 있는 사람은 등록자·관리자뿐이라,
     * 화면이 소유를 모르고 버튼을 그리면 누를 때마다 403 이 난다. 표시용 힌트이고 인가는 쓰기 경로가 집행한다.
     */
    private boolean canModify(Schedule entity, String operationPermission, String overridePermission) {
        if (!SecurityUtil.hasPermission(operationPermission)) {
            return false;
        }
        if (SecurityUtil.hasPermission(overridePermission)) {
            return true;
        }
        // 전사 일정은 대행 권한 보유자만 고치고 지운다(쓰기 경로와 같은 판정).
        if (COMPANY_WIDE.equals(entity.getSchdlSeCd())) {
            return false;
        }
        String owner = entity.getFrstRgtrId();
        return StringUtils.hasText(owner)
                && SecurityUtil.getCurrentLoginId().filter(owner::equals).isPresent();
    }
}
