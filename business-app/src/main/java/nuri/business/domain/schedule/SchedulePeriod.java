package nuri.business.domain.schedule;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Objects;

/**
 * 일정의 기간. 시각이 둘 다 없으면 종일이다. 모든 값은 한국 벽시계다.
 *
 * <p>종료일이 비어 있으면 시작일과 같은 날로 본다. 화면은 그런 일정을 고칠 때 종료일에 시작일을 채워 보내므로, 여기서 같은 값으로
 * 맞추지 않으면 이름만 고친 저장이 기간 변경으로 보여 참석 응답이 지워지고 알림이 간다.</p>
 */
public record SchedulePeriod(LocalDate beginDate, LocalTime beginTime, LocalDate endDate, LocalTime endTime) {

    /** 시각 입력. 빈 문자열은 시각을 지운다는 뜻이고, 끝의 부정 전방탐색은 줄바꿈이 붙은 값을 막는다. */
    public static final String TIME_PATTERN = "^(?:|(?:[01][0-9]|2[0-3])[0-5][0-9])(?![\\s\\S])";

    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;
    private static final DateTimeFormatter HM = DateTimeFormatter.ofPattern("HHmm");
    private static final DateTimeFormatter DATE_TEXT = DateTimeFormatter.ISO_LOCAL_DATE;
    private static final DateTimeFormatter TIME_TEXT = DateTimeFormatter.ofPattern("HH:mm");

    public SchedulePeriod {
        Objects.requireNonNull(beginDate, "beginDate");
        Objects.requireNonNull(endDate, "endDate");
        if ((beginTime == null) != (endTime == null)) {
            throw new IllegalArgumentException("시작 시각과 종료 시각은 함께 있거나 함께 없어야 합니다");
        }
    }

    /** 저장된 값이나 검증을 마친 요청에서 만든다. 시작일이 없거나 실제로 없는 날짜가 저장된 옛 일정은 기간을 알 수 없어 null 이다. */
    public static SchedulePeriod of(String beginYmd, String beginHm, String endYmd, String endHm) {
        if (blank(beginYmd)) {
            return null;
        }
        try {
            LocalDate begin = LocalDate.parse(beginYmd, YMD);
            return new SchedulePeriod(begin, time(beginHm), blank(endYmd) ? begin : LocalDate.parse(endYmd, YMD), time(endHm));
        } catch (DateTimeParseException notADate) {
            return null;
        }
    }

    public boolean allDay() {
        return beginTime == null;
    }

    /** 종료가 시작보다 늦은가. 종일 일정은 같은 날에 끝나도 된다. */
    public boolean ordered() {
        return allDay() ? !endDate.isBefore(beginDate) : end().isAfter(start());
    }

    public LocalDateTime start() {
        return allDay() ? beginDate.atStartOfDay() : beginDate.atTime(beginTime);
    }

    /** 끝나는 순간. 종일 일정은 종료일이 다 지나야 끝난다. */
    public LocalDateTime end() {
        return allDay() ? endDate.plusDays(1).atStartOfDay() : endDate.atTime(endTime);
    }

    public boolean ended(LocalDateTime now) {
        return !end().isAfter(now);
    }

    /** 미리 알릴 때가 지났는가. 시각이 있으면 시작한 뒤, 종일이면 시작일이 끝난 뒤다. */
    public boolean tooLateToRemind(LocalDateTime now) {
        return !(allDay() ? beginDate.plusDays(1).atStartOfDay() : start()).isAfter(now);
    }

    /** 알림에 싣는 일시. */
    public String text() {
        String begin = beginDate.format(DATE_TEXT);
        boolean oneDay = beginDate.equals(endDate);
        if (allDay()) {
            return oneDay ? begin + " 종일" : begin + " ~ " + endDate.format(DATE_TEXT) + " 종일";
        }
        String from = begin + " " + beginTime.format(TIME_TEXT);
        return oneDay ? from + "~" + endTime.format(TIME_TEXT)
                : from + " ~ " + endDate.format(DATE_TEXT) + " " + endTime.format(TIME_TEXT);
    }

    private static LocalTime time(String hm) {
        return blank(hm) ? null : LocalTime.parse(hm, HM);
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }
}
