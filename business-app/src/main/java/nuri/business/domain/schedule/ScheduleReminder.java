package nuri.business.domain.schedule;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Optional;

/** 미리 알림을 보낼 때({@code bfhd_noti_se_cd}). 종일 일정은 시작 시각이 없어 오전 9시를 기준으로 삼는다. */
public enum ScheduleReminder {

    /** 10분 전. */
    MIN10(Duration.ofMinutes(10)),
    /** 30분 전. */
    MIN30(Duration.ofMinutes(30)),
    /** 1시간 전. */
    HOUR1(Duration.ofHours(1)),
    /** 하루 전. 시각이 있으면 24시간 전, 종일이면 전날 오전 9시다. */
    DAY1(Duration.ofDays(1)),
    /** 시작일 오전 9시. 종일 일정만 고른다. */
    DAY0(null);

    /** 요청으로 받을 수 있는 값. 빈 문자열은 미리 알림을 끈다는 뜻이다. */
    public static final String PATTERN = "^(?:|MIN10|MIN30|HOUR1|DAY1|DAY0)(?![\\s\\S])";

    private static final int ALL_DAY_HOUR = 9;

    private final Duration before;

    ScheduleReminder(Duration before) {
        this.before = before;
    }

    public static Optional<ScheduleReminder> of(String code) {
        return Arrays.stream(values()).filter(reminder -> reminder.name().equals(code)).findFirst();
    }

    public boolean supports(SchedulePeriod period) {
        return period.allDay() ? this == DAY1 || this == DAY0 : this != DAY0;
    }

    /** 보낼 시각. 이 기간에 고를 수 있는 값일 때만 부른다. */
    public LocalDateTime dueAt(SchedulePeriod period) {
        if (!supports(period)) {
            throw new IllegalArgumentException(this + " 는 이 일정에 쓸 수 없는 미리 알림입니다");
        }
        if (!period.allDay()) {
            return period.start().minus(before);
        }
        LocalDateTime morning = period.beginDate().atTime(ALL_DAY_HOUR, 0);
        return this == DAY1 ? morning.minusDays(1) : morning;
    }
}
