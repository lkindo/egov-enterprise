package nuri.business.service.schedule;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.SchedulePeriod;
import nuri.business.domain.schedule.ScheduleReminder;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.validation.Ymd;

/** 검증을 마친 저장 값. 요청이 보내지 않은 시각·미리 알림은 지금 값으로 채운 결과다. */
record ScheduleDraft(String scope, String name, String beginYmd, String endYmd, String beginHm, String endHm,
                     SchedulePeriod period, String reminderCode) {

    /**
     * 일정 구분 — 부서 공유(1)·개인(2)·전사(3). 전사 일정은 로그인 사용자 모두의 달력에 보이고, 만들고 고치고 지우는 일은
     * 일정 수정·삭제 대행 권한 보유자만 한다(등록자라도 권한이 없으면 못 한다, H3).
     */
    static final String DEPARTMENT = "1";
    static final String COMPANY_WIDE = "3";
    private static final Set<String> SCOPES = Set.of(DEPARTMENT, "2", COMPANY_WIDE);
    private static final Pattern STORAGE_DATE = Pattern.compile(Ymd.OPTIONAL_PATTERN);
    private static final Pattern STORAGE_TIME = Pattern.compile(SchedulePeriod.TIME_PATTERN);
    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;

    /** 요청을 검증해 저장할 값을 정한다. {@code current} 가 null 이면 새 일정이다. */
    static ScheduleDraft of(ScheduleDto dto, Schedule current) {
        requireStartDate(dto);
        if (current != null) {
            // 전사 일정을 고치거나 전사로 바꾸는 일은 대행 권한 보유자만 — 등록자라는 이유로 전사 공지를 고치지 못한다.
            assertCompanyWideOrOfficial(current.getSchdlSeCd(), current.getPsnSeCd());
        }
        String scope = normalizeScope(dto.getSchdlSeCd());
        if (scope != null && !SCOPES.contains(scope)) {
            throw invalid("일정 공유 범위를 확인해 주세요.");
        }
        assertCompanyWideOrOfficial(scope, dto.getPsnSeCd());
        validateOrganizer(dto, current, scope);
        String name = requireScheduleName(dto);
        String beginYmd = normalizeAndValidateDate(dto.getSchdlBgngYmd());
        String endYmd = validateEndDateOrder(beginYmd, dto.getSchdlEndYmd());
        String beginHm = keepOrChange(dto.getSchdlBgngHm(), current == null ? null : current.getSchdlBgngHm());
        String endHm = keepOrChange(dto.getSchdlEndHm(), current == null ? null : current.getSchdlEndHm());
        SchedulePeriod period = validatePeriod(beginYmd, beginHm, endYmd, endHm);
        String reminderCode = keepOrChange(dto.getBfhdNotiSeCd(), current == null ? null : current.getBfhdNotiSeCd());
        if (reminderCode != null && ScheduleReminder.of(reminderCode).filter(reminder -> reminder.supports(period)).isEmpty()) {
            throw invalid(period.allDay() ? "종일 일정의 미리 알림은 하루 전이나 당일만 고를 수 있습니다." : "미리 알림을 확인해 주세요.");
        }
        return new ScheduleDraft(scope, name, beginYmd, endYmd, beginHm, endHm, period, reminderCode);
    }

    boolean shared() {
        return DEPARTMENT.equals(scope) || COMPANY_WIDE.equals(scope);
    }

    /** 날짜만 옮긴 같은 내용. 반복의 다른 회차에 쓴다. */
    ScheduleDraft movedBy(long days) {
        LocalDate begin = period.beginDate().plusDays(days);
        LocalDate end = period.endDate().plusDays(days);
        if (begin.getYear() < 1 || end.getYear() > 9999) {
            throw invalid("저장할 수 있는 날짜를 벗어난 일정이 있습니다. 날짜를 확인해 주세요.");
        }
        String movedBegin = begin.format(YMD);
        String movedEnd = endYmd == null ? null : end.format(YMD);
        return new ScheduleDraft(scope, name, movedBegin, movedEnd, beginHm, endHm,
                SchedulePeriod.of(movedBegin, beginHm, movedEnd, endHm), reminderCode);
    }

    /**
     * 미리 알림을 보낼 시각을 정한다. 시작이나 고른 때가 바뀐 저장만 다시 계산한다 — 종료 시각이나 내용만 고친 저장이 다시 계산하면,
     * 서버가 늦어 아직 보내지 못한 알림을 지운다. 다시 계산한 시각이 이미 지났으면 보내지 않는다.
     */
    void scheduleReminder(Schedule entity, SchedulePeriod before, LocalDateTime now) {
        boolean sameStart = before != null && before.allDay() == period.allDay() && before.start().equals(period.start());
        if (sameStart && Objects.equals(entity.getBfhdNotiSeCd(), reminderCode)) {
            return;
        }
        LocalDateTime dueAt = ScheduleReminder.of(reminderCode).map(reminder -> reminder.dueAt(period))
                .filter(due -> due.isAfter(now)).orElse(null);
        entity.changeReminder(reminderCode, dueAt);
    }

    LocalDate beginDate() {
        return period.beginDate();
    }

    static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    static BusinessException invalid(String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message);
    }

    /** 일정 구분을 정규화한다. 빈 문자열·공백은 미지정(null)으로 저장해 DB CHECK 제약과 맞춘다. 비어 있는 구분도 받는다. */
    private static String normalizeScope(String schdlSeCd) {
        return hasText(schdlSeCd) ? schdlSeCd.trim() : null;
    }

    /** 주관은 등록할 때만 정한다. 공식 일정은 등록자도 대행 권한과 고정된 공유 범위를 지켜야 한다. */
    private static void validateOrganizer(ScheduleDto dto, Schedule current, String scope) {
        String owner = dto.getPsnSeCd() == null ? Schedule.PERSONAL : dto.getPsnSeCd();
        if (current != null && !owner.equals(current.getPsnSeCd() == null ? Schedule.PERSONAL : current.getPsnSeCd())) {
            throw invalid("기존 일정의 주관을 바꿀 수 없습니다. 일정을 다시 불러와 주세요.");
        }
        if (Boolean.TRUE.equals(dto.getTakeCharge()) && (current == null || !current.isOfficial())) {
            throw invalid("공식 일정을 수정할 때만 담당을 인수할 수 있습니다.");
        }
        if (Schedule.PERSONAL.equals(owner)) {
            return;
        }
        if (!(Schedule.DEPARTMENT.equals(owner) && DEPARTMENT.equals(scope))
                && !(Schedule.COMPANY.equals(owner) && COMPANY_WIDE.equals(scope))) {
            throw invalid("공식 일정은 주관 조직과 같은 범위로만 공유합니다.");
        }
    }

    private static void assertCompanyWideOrOfficial(String scope, String organizer) {
        if (COMPANY_WIDE.equals(scope) || (organizer != null && !Schedule.PERSONAL.equals(organizer))) {
            SecurityUtil.assertPermission("SCHEDULE_UPDATE_ALL");
        }
    }

    /**
     * 등록·수정의 시작일은 필수다. 월별 달력({@code findMonthlySchedules})과 기간 조회가 시작일로 거르므로 시작일 없이 저장된
     * 일정은 어느 달력에도 나타나지 않는다. 응답 계약은 시작일을 비울 수 있게 둔다 — 시작일 없이 저장된 기존 일정도 목록에서
     * 계속 읽혀야 한다({@code ScheduleDto}).
     */
    private static void requireStartDate(ScheduleDto dto) {
        if (!hasText(dto.getSchdlBgngYmd())) {
            throw invalid("일정 시작일을 입력하세요.");
        }
    }

    private static String requireScheduleName(ScheduleDto dto) {
        if (!hasText(dto.getSchdlNm())) {
            throw invalid("일정명을 입력해 주세요.");
        }
        return dto.getSchdlNm().trim();
    }

    private static String normalizeAndValidateDate(String value) {
        if (value == null || value.isEmpty()) {
            return null;
        }
        if (!STORAGE_DATE.matcher(value).matches()) {
            throw invalid("유효하지 않은 날짜 형식입니다: " + value);
        }
        return value;
    }

    private static String validateEndDateOrder(String startYmd, String rawEndDate) {
        String endYmd = normalizeAndValidateDate(rawEndDate);
        if (endYmd != null && endYmd.compareTo(startYmd) < 0) {
            throw invalid("일정 종료일은 시작일보다 빠를 수 없습니다.");
        }
        return endYmd;
    }

    /** 보내지 않으면(null) 지금 값을 유지하고, 빈 문자열이면 비우고, 값이면 바꾼다. */
    private static String keepOrChange(String requested, String current) {
        if (requested == null) {
            return current;
        }
        return requested.isEmpty() ? null : requested;
    }

    private static SchedulePeriod validatePeriod(String beginYmd, String beginHm, String endYmd, String endHm) {
        if ((beginHm == null) != (endHm == null)) {
            throw invalid("시작 시각과 종료 시각을 모두 입력해 주세요.");
        }
        if (beginHm != null && !(STORAGE_TIME.matcher(beginHm).matches() && STORAGE_TIME.matcher(endHm).matches())) {
            throw invalid("시각은 HHmm 형식이어야 합니다.");
        }
        SchedulePeriod period = SchedulePeriod.of(beginYmd, beginHm, endYmd, endHm);
        if (period == null || !period.ordered()) {
            throw invalid("일정 종료 시각은 시작 시각보다 늦어야 합니다.");
        }
        return period;
    }
}
