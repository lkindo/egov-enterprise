package nuri.business.service.schedule;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleMapper;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.validation.Ymd;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.jspecify.annotations.NonNull;

import java.util.List;
import java.util.Objects;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class ScheduleService {

    private final ScheduleRepository scheduleRepository;
    private final ScheduleMapper scheduleMapper;
    private final UserRepository userRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    /**
     * 소속 조직 미배정(ognz_id = null) 사용자의 폴백 조직. tb_ognz_info 의 '기본조직' 이다.
     * 현재 사용자 전원이 미배정 상태라 폴백이 사실상의 기본 부서로 동작하며,
     * 추후 사용자에게 실제 부서를 배정하면 자연히 부서별로 분리된다.
     * 미배정자끼리 '부서 공유' 일정을 보는 이 동작은 2026-10-21 사용자 결정으로 유지한다.
     */
    private static final String DEFAULT_ORG_ID = "ORGNZT_0000000000000";
    /**
     * [V2_152] 일정 구분 — 부서 공유(1)·개인(2)·전사(3). 전사 일정은 로그인 사용자 모두의 달력에 보이고, 만들고 고치고 지우는 일은
     * 일정 수정·삭제 대행 권한 보유자만 한다(등록자라도 권한이 없으면 못 한다, H3).
     */
    static final String COMPANY_WIDE = "3";
    private static final java.util.Set<String> SCOPES = java.util.Set.of("1", "2", COMPANY_WIDE);

    /** 일정 구분을 확인하고 전사 일정이면 수정 대행 권한을 요구한다. 비어 있는 구분은 종전대로 받는다(개인 목록·달력이 담당자로 거른다). */
    private static void assertScope(String schdlSeCd) {
        if (schdlSeCd == null || schdlSeCd.isBlank()) return;
        if (!SCOPES.contains(schdlSeCd)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정 공유 범위를 확인해 주세요.");
        }
        if (COMPANY_WIDE.equals(schdlSeCd)) {
            nuri.business.security.util.SecurityUtil.assertPermission("SCHEDULE_UPDATE_ALL");
        }
    }

    /** 저장된 전사 일정을 고치려면 일정 수정 대행 권한이 있어야 한다 — 등록자라도 권한이 없으면 403 이다. */
    private static void assertCompanyWideUpdate(String storedScope) {
        if (COMPANY_WIDE.equals(storedScope)) {
            nuri.business.security.util.SecurityUtil.assertPermission("SCHEDULE_UPDATE_ALL");
        }
    }

    /** 저장된 전사 일정을 지우려면 일정 삭제 대행 권한이 있어야 한다 — 등록자라도 권한이 없으면 403 이다. */
    private static void assertCompanyWideDelete(String storedScope) {
        if (COMPANY_WIDE.equals(storedScope)) {
            nuri.business.security.util.SecurityUtil.assertPermission("SCHEDULE_DELETE_ALL");
        }
    }

    /** 로그인 사용자의 소속 조직 ID. 미배정이면 기본조직으로 폴백한다. */
    private String resolveDeptId(String loginId) {
        if (loginId == null || loginId.isBlank()) {
            return DEFAULT_ORG_ID;
        }
        return userRepository.findByUserId(loginId)
                .map(u -> u.getOgnzId())
                .filter(ognzId -> ognzId != null && !ognzId.isBlank())
                .orElse(DEFAULT_ORG_ID);
    }

    public Page<ScheduleDto> getScheduleList(String userId, @NonNull Pageable pageable) {
        return getScheduleList(userId, null, pageable);
    }

    /** 개인 축 목록 — 내가 담당자인 일정. 담당자를 알 수 없으면 열지 않는다(전체 조회로 새지 않게). */
    public Page<ScheduleDto> getScheduleList(String userId, String searchWrd, @NonNull Pageable pageable) {
        if (userId == null || userId.isBlank()) {
            return Page.empty(Objects.requireNonNull(pageable));
        }
        return scheduleRepository.searchSchedules(null, userId, searchWrd, Objects.requireNonNull(pageable))
                .map(this::convertToDto);
    }

    /** 부서 축 목록 — 로그인 사용자와 같은 부서의 일정. (종전에는 담당자 축이라 '내가 만든 것'만 보였다.) */
    public Page<ScheduleDto> getDeptScheduleList(String schdlSeCd, String loginId, String searchWrd, @NonNull Pageable pageable) {
        return scheduleRepository.searchDeptSchedules(schdlSeCd, resolveDeptId(loginId), searchWrd, Objects.requireNonNull(pageable))
                .map(this::convertToDto);
    }

    /** 캘린더용 월별 조회 — 내 일정과 우리 부서 일정을 합쳐서 돌려준다. */
    public List<ScheduleDto> getMonthlySchedule(String userId, String yearMonth) {
        String month = requireYearMonth(yearMonth);
        return scheduleRepository.findMonthlySchedules(userId, resolveDeptId(userId), month).stream()
                .map(this::convertToDto)
                .collect(Collectors.toList());
    }

    /** 월별 조회 키 — 6자리 yyyyMM. 질의가 이 값에 '01'·'31' 을 붙여 문자열로 비교하므로 형식이 다르면 엉뚱한 범위가 된다. */
    private static final java.util.regex.Pattern YEAR_MONTH = java.util.regex.Pattern.compile("[0-9]{4}(?:0[1-9]|1[0-2])");

    /**
     * [2026-10-18] 월 형식을 확인한다. 종전에는 검사 없이 질의에 붙여, {@code 2026-10}·{@code 202613}·빈 값이 오류 없이
     * 빈 목록이나 다른 달의 일정을 돌려줬다. 형식이 아니면 400 이다.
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
     * 기간별 일정 — 월별 달력({@link #getMonthlySchedule})과 같은 3단계 공개 범위(내 담당 일정·소속 부서 공유·전사)를 돌려준다.
     * 저장값은 yyyyMMdd 문자열이라 두 날짜를 yyyyMMdd 로 정규화하고 순서와 기간 상한을 검증한다.
     */
    public List<ScheduleDto> getScheduleListByDateRange(String userId, String startDate, String endDate) {
        String[] bounds = normalizeBoundedRange(startDate, endDate);
        String normalizedUserId = (userId != null && !userId.isBlank()) ? userId : null;
        return scheduleRepository.findVisibleSchedulesByDateRange(normalizedUserId, DEFAULT_ORG_ID, bounds[0], bounds[1]).stream()
                .map(this::convertToDto)
                .collect(Collectors.toList());
    }

    public List<ScheduleDto> getScheduleListByDateRange(String schdlSeCd, String ownerId, String startDate, String endDate) {
        String[] bounds = normalizeBoundedRange(startDate, endDate);
        return scheduleRepository.findSchedulesByDateRange(schdlSeCd, ownerId, bounds[0], bounds[1]).stream()
                .map(this::convertToDto)
                .collect(Collectors.toList());
    }

    private static String[] normalizeBoundedRange(String startDate, String endDate) {
        String from = Ymd.compact(startDate), to = Ymd.compact(endDate);
        if (from == null || from.isEmpty() || to == null || to.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "조회 시작일과 종료일을 모두 입력해 주세요.");
        }
        java.time.LocalDate first = java.time.LocalDate.parse(from, java.time.format.DateTimeFormatter.BASIC_ISO_DATE);
        java.time.LocalDate last = java.time.LocalDate.parse(to, java.time.format.DateTimeFormatter.BASIC_ISO_DATE);
        if (last.isBefore(first) || java.time.temporal.ChronoUnit.DAYS.between(first, last) >= MAX_RANGE_DAYS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "조회 기간은 시작일부터 종료일까지 " + MAX_RANGE_DAYS + "일 이내여야 합니다.");
        }
        return new String[] { from, to };
    }

    public ScheduleDto getSchedule(@NonNull Long schdlSn) {
        Schedule entity = scheduleRepository.findById(schdlSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // 월별·부서 목록과 같은 공개 범위다. 인증된 같은 부서원에게 공유한 일정만 읽게 하며 쓰기 소유권은 유지한다.
        boolean sharedWithCurrentDepartment = "1".equals(entity.getSchdlSeCd())
                && nuri.business.security.util.SecurityUtil.getCurrentLoginId()
                .filter(loginId -> !loginId.isBlank())
                .filter(loginId -> Objects.equals(entity.getSchdlDeptId(), resolveDeptId(loginId)))
                .isPresent();
        // [V2_152] 전사 일정은 로그인 사용자 모두에게 공유된다(월별 달력과 같은 범위).
        boolean sharedCompanyWide = COMPANY_WIDE.equals(entity.getSchdlSeCd())
                && nuri.business.security.util.SecurityUtil.getCurrentLoginId().filter(loginId -> !loginId.isBlank()).isPresent();
        if (!sharedWithCurrentDepartment && !sharedCompanyWide) {
            nuri.business.security.util.SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "SCHEDULE_READ_ALL");
        }
        return convertToDto(entity);
    }

    /**
     * [2026-10-18] 등록·수정의 시작일은 필수다. 월별 달력({@code findMonthlySchedules})과 기간 조회가 시작일로 거르므로
     * 시작일 없이 저장된 일정은 어느 달력에도 나타나지 않았다. 화면은 이 칸을 필수로 받아 왔고, API 를 직접 부르는 경로만
     * 비어 들어왔다. 응답 계약은 그대로 둔다 — 시작일 없이 저장된 기존 일정도 목록에서 계속 읽혀야 한다({@code ScheduleDto}).
     */
    private static final java.util.regex.Pattern STORAGE_DATE = java.util.regex.Pattern.compile(Ymd.OPTIONAL_PATTERN);

    private static void requireStartDate(ScheduleDto dto) {
        if (dto.getSchdlBgngYmd() == null || dto.getSchdlBgngYmd().isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정 시작일을 입력하세요.");
        }
    }

    private static String requireScheduleName(ScheduleDto dto) {
        if (dto.getSchdlNm() == null || dto.getSchdlNm().isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "일정명을 입력해 주세요.");
        }
        return dto.getSchdlNm().trim();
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

    @Transactional
    public Long createSchedule(String userId, ScheduleDto dto) {
        requireStartDate(dto);
        assertScope(dto.getSchdlSeCd());
        String schdlNm = requireScheduleName(dto);
        String startYmd = normalizeAndValidateDate(dto.getSchdlBgngYmd());
        String endYmd = validateEndDateOrder(startYmd, dto.getSchdlEndYmd());
        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
        }
        // [소유자 고정] 조회(searchSchedules/findMonthlySchedules/findVisibleSchedulesByDateRange)와 소유 판정이
        //   담당자·소속 부서 기준으로 동작한다. 담당자를 클라이언트 DTO 값으로 두면
        //   ① 미전송 시 null 이 되어 등록해도 어떤 목록에도 나타나지 않고(저장축↔조회축 단절),
        //   ② 타인의 loginId 를 실어 보내 남의 일정으로 위조할 수 있다(매스어사인먼트).
        //   그래서 인증 주체(loginId)로 고정한다 — BE 헌법 제8조 2항(소유 컬럼이 실제 저장하는 축과 일치),
        //   BoardService.createPost 의 저자 위조 차단과 동일한 패턴.
        Schedule entity = Schedule.builder()
                .schdlSeCd(dto.getSchdlSeCd())
                // [부서 귀속] 소속 조직은 서버가 정한다. 클라이언트 값을 신뢰하면 남의 부서 일정으로
                //   끼워 넣을 수 있고, 미전송 시 null 이 되어 부서 목록에서 사라진다.
                .schdlDeptId(resolveDeptId(userId))
                .schdlKndCd(dto.getSchdlKndCd())
                .schdlNm(schdlNm)
                .schdlCn(dto.getSchdlCn())
                .schdlBgngYmd(startYmd)
                .schdlEndYmd(endYmd)
                .schdlPlcNm(dto.getSchdlPlcNm())
                .schdlImprtCd(dto.getSchdlImprtCd())
                .schdlPicId(userId)
                .schdlIpAddr(dto.getSchdlIpAddr())
                .reptSeCd(dto.getReptSeCd())
                .atchFileSn(atchFileSn)
                .build();
        // frstRgtrId 는 표준 Auditing(@CreatedBy)이 설정하므로 빌더에서 제외
        return scheduleRepository.save(entity).getSchdlSn();
    }

    @Transactional
    public void updateSchedule(Long schdlSn, String userId, ScheduleDto dto) {
        Schedule entity = scheduleRepository.findById(Objects.requireNonNull(schdlSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        nuri.business.security.util.SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "SCHEDULE_UPDATE_ALL"); // [IDOR] 소유자/관리자만 수정
        // [2026-10-18] 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다(인가 판정 뒤).
        nuri.foundation.core.util.EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        requireStartDate(dto);
        // [V2_152] 전사 일정을 고치거나 전사로 바꾸는 일은 대행 권한 보유자만 — 등록자라는 이유로 전사 공지를 고치지 못한다.
        assertCompanyWideUpdate(entity.getSchdlSeCd());
        assertScope(dto.getSchdlSeCd());
        String schdlNm = requireScheduleName(dto);
        String startYmd = normalizeAndValidateDate(dto.getSchdlBgngYmd());
        String endYmd = validateEndDateOrder(startYmd, dto.getSchdlEndYmd());

        Long previousAtchFileSn = entity.getAtchFileSn();
        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null && !Objects.equals(previousAtchFileSn, atchFileSn)) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
        }

        boolean becomesDepartmentShared = "1".equals(dto.getSchdlSeCd()) && !"1".equals(entity.getSchdlSeCd());
        entity.updateAll(
                schdlNm,
                dto.getSchdlCn(),
                dto.getSchdlSeCd(),
                dto.getSchdlKndCd(),
                startYmd,
                endYmd,
                dto.getSchdlPlcNm(),
                dto.getSchdlImprtCd(),
                // [소유자 불변] 담당자는 등록 시 인증 주체로 고정되며 수정으로 재지정하지 않는다.
                //   DTO 값을 그대로 넘기면 ① null 전송 시 담당자가 지워져 목록(schdlPicId 필터)에서 사라지고
                //   ② 타인 loginId 로 바꿔 남의 일정으로 넘길 수 있다. create 만 막으면 이 경로로 우회된다.
                entity.getSchdlPicId(),
                dto.getReptSeCd(),
                atchFileSn);
        // 등록 뒤 소유자의 부서가 바뀌었으면 옛 부서에 공유된다. 대행 수정자의 부서로 옮기면 다른 부서에 내용이 열리므로 소유자 기준이다.
        if (becomesDepartmentShared) {
            entity.shareWithDepartment(resolveDeptId(entity.getFrstRgtrId()));
        }
        
        entity.setLastMdfrId(userId);
        if (previousAtchFileSn != null && !Objects.equals(previousAtchFileSn, entity.getAtchFileSn())) {
            scheduleRepository.flush();
            attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
        }
    }

    @Transactional
    public void deleteSchedule(@NonNull Long schdlSn, String userId) {
        Schedule entity = scheduleRepository.findById(schdlSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));

        // [IDOR/정체성 수정] 기존 가드는 userId(컨트롤러 esntlId)와 frstRgtrId(loginId)를 비교해 항상 deny-all 이었다.
        // SecurityUtil 이 SecurityContext 에서 loginId 를 읽어 소유자/관리자를 올바로 판정한다.
        nuri.business.security.util.SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "SCHEDULE_DELETE_ALL");
        // [V2_152] 전사 일정은 삭제 대행 권한 보유자만 지운다.
        assertCompanyWideDelete(entity.getSchdlSeCd());

        Long atchFileSn = entity.getAtchFileSn();
        scheduleRepository.delete(entity);
        if (atchFileSn != null) {
            scheduleRepository.flush();
            attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
        }
    }

    private ScheduleDto convertToDto(Schedule entity) {
        ScheduleDto dto = scheduleMapper.toDto(entity);
        dto.setEditable(canModify(entity, "SCHEDULE_UPDATE", "SCHEDULE_UPDATE_ALL"));
        dto.setDeletable(canModify(entity, "SCHEDULE_DELETE", "SCHEDULE_DELETE_ALL"));
        return dto;
    }

    /**
     * 수정·삭제 가능 여부 — {@code assertOwnerOrPermission(frstRgtrId, 전체권한)} 과 컨트롤러 기능 권한을 예외 대신 boolean 으로
     * 계산한다(2026-09-26 DIP B4 P5). 부서 일정은 같은 부서 사람에게 보이지만 고칠 수 있는 사람은 등록자·관리자뿐이라,
     * 화면이 소유를 모르고 버튼을 그리면 누를 때마다 403 이 났다. 표시용 힌트이고 인가는 쓰기 경로가 집행한다.
     */
    private boolean canModify(Schedule entity, String operationPermission, String overridePermission) {
        if (!nuri.business.security.util.SecurityUtil.hasPermission(operationPermission)) {
            return false;
        }
        if (nuri.business.security.util.SecurityUtil.hasPermission(overridePermission)) {
            return true;
        }
        // [V2_152] 전사 일정은 대행 권한 보유자만 고치고 지운다(쓰기 경로와 같은 판정).
        if (COMPANY_WIDE.equals(entity.getSchdlSeCd())) {
            return false;
        }
        String owner = entity.getFrstRgtrId();
        return org.springframework.util.StringUtils.hasText(owner)
                && nuri.business.security.util.SecurityUtil.getCurrentLoginId().filter(owner::equals).isPresent();
    }
}
