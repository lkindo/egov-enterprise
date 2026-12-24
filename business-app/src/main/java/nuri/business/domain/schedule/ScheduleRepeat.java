package nuri.business.domain.schedule;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/**
 * 반복 일정의 날짜를 세는 규칙. 저장하지 않고 등록할 때만 쓴다.
 *
 * <p>첫 회차는 언제나 시작일이다. 매주는 월요일에 시작하는 주를 센다. 매월은 시작일과 같은 날이며 그 날이 없는 달은 건너뛴다.</p>
 *
 * @param every 몇 일·몇 주·몇 개월마다인가
 * @param days 매주일 때 고른 요일. 그 밖에는 비어 있다
 */
public record ScheduleRepeat(Unit unit, int every, Set<DayOfWeek> days, LocalDate last) {

    /** 되풀이하는 단위. 요청으로 받는 값이다. */
    public enum Unit { DAY, WEEK, MONTH }

    public static final String UNIT_PATTERN = "^(?:DAY|WEEK|MONTH)(?![\\s\\S])";
    public static final int MAX_EVERY = 12;
    public static final int MIN_OCCURRENCES = 2;
    /** 저장 한 번이 회차와 참석자 수만큼 행을 만들므로 상한을 둔다. */
    public static final int MAX_OCCURRENCES = 100;

    public ScheduleRepeat {
        Objects.requireNonNull(unit, "unit");
        Objects.requireNonNull(last, "last");
        days = days.isEmpty() ? Set.of() : Set.copyOf(EnumSet.copyOf(days));
        if (every < 1 || every > MAX_EVERY) {
            throw new IllegalArgumentException("반복 간격은 1에서 " + MAX_EVERY + "까지입니다");
        }
    }

    /** 끝나는 날은 시작일부터 1년 안이다. */
    public boolean endsWithinAYearOf(LocalDate first) {
        return !last.isBefore(first) && !last.isAfter(first.plusYears(1));
    }

    /** 매주 반복에서 시작일의 요일을 골랐는가. 고르지 않으면 첫 회차만 규칙과 다른 날이 된다. */
    public boolean includes(LocalDate first) {
        return unit != Unit.WEEK || days.contains(first.getDayOfWeek());
    }

    /** 회차의 시작일. 상한보다 하나 많을 때까지만 세므로 부르는 쪽이 넘쳤는지 알 수 있다. */
    public List<LocalDate> datesFrom(LocalDate first) {
        List<LocalDate> dates = new ArrayList<>();
        LocalDate week = first.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        for (int step = 0; dates.size() <= MAX_OCCURRENCES; step += every) {
            LocalDate from = switch (unit) {
                case DAY -> first.plusDays(step);
                case WEEK -> week.plusWeeks(step);
                case MONTH -> first.withDayOfMonth(1).plusMonths(step);
            };
            if (from.isAfter(last)) {
                break;
            }
            switch (unit) {
                case DAY -> dates.add(from);
                case WEEK -> days.stream().sorted().map(day -> from.with(TemporalAdjusters.nextOrSame(day)))
                        .filter(date -> !date.isBefore(first) && !date.isAfter(last)).forEach(dates::add);
                case MONTH -> {
                    int day = first.getDayOfMonth();
                    if (day <= from.lengthOfMonth() && !from.withDayOfMonth(day).isAfter(last)) {
                        dates.add(from.withDayOfMonth(day));
                    }
                }
            }
        }
        return dates;
    }
}
