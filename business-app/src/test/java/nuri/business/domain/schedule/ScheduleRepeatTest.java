package nuri.business.domain.schedule;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import nuri.business.domain.schedule.ScheduleRepeat.Unit;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

@DisplayName("반복 일정의 날짜")
class ScheduleRepeatTest {

    private static ScheduleRepeat repeat(Unit unit, int every, String days, String last) {
        Set<DayOfWeek> chosen = days == null ? Set.of()
                : Arrays.stream(days.split(" ")).map(DayOfWeek::valueOf).collect(Collectors.toSet());
        return new ScheduleRepeat(unit, every, chosen, LocalDate.parse(last));
    }

    @ParameterizedTest(name = "{0} {1}마다 {2}, {3}부터 {4}까지")
    @CsvSource(nullValues = "-", value = {
            "DAY, 1, -, 2026-12-30, 2027-01-02, 2026-12-30 2026-12-31 2027-01-01 2027-01-02",
            "DAY, 3, -, 2026-12-30, 2027-01-05, 2026-12-30 2027-01-02 2027-01-05",
            // 2026-12-28 은 월요일이다.
            "WEEK, 1, MONDAY, 2026-12-28, 2027-01-11, 2026-12-28 2027-01-04 2027-01-11",
            "WEEK, 1, FRIDAY MONDAY, 2027-01-01, 2027-01-09, 2027-01-01 2027-01-04 2027-01-08",
            // 주는 월요일에 시작한다. 일요일에 시작한 격주 반복의 다음 월요일은 이미 다음 주라 건너뛴다.
            "WEEK, 2, SUNDAY MONDAY, 2027-01-03, 2027-01-31, 2027-01-03 2027-01-11 2027-01-17 2027-01-25 2027-01-31",
            "MONTH, 1, -, 2026-12-15, 2027-03-14, 2026-12-15 2027-01-15 2027-02-15",
            // 31일이 없는 달은 말일로 당기지 않고 건너뛴다.
            "MONTH, 1, -, 2026-12-31, 2027-05-31, 2026-12-31 2027-01-31 2027-03-31 2027-05-31",
            "MONTH, 2, -, 2028-02-29, 2028-08-29, 2028-02-29 2028-04-29 2028-06-29 2028-08-29",
            "MONTH, 12, -, 2028-02-29, 2029-02-28, 2028-02-29",
    })
    void countsDates(Unit unit, int every, String days, String first, String last, String expected) {
        assertThat(repeat(unit, every, days, last).datesFrom(LocalDate.parse(first)))
                .containsExactlyElementsOf(Arrays.stream(expected.split(" ")).map(LocalDate::parse).toList());
    }

    @Test
    @DisplayName("상한을 넘는 반복도 하나만 더 세고 멈춘다")
    void stopsJustPastTheLimit() {
        LocalDate first = LocalDate.of(2027, 1, 1);
        List<LocalDate> daily = repeat(Unit.DAY, 1, null, "2028-01-01").datesFrom(first);
        assertThat(daily).hasSize(ScheduleRepeat.MAX_OCCURRENCES + 1);
        List<LocalDate> everyWeekday = repeat(Unit.WEEK, 1, "MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY", "2028-01-01")
                .datesFrom(first);
        assertThat(everyWeekday).hasSizeGreaterThan(ScheduleRepeat.MAX_OCCURRENCES).hasSizeLessThan(ScheduleRepeat.MAX_OCCURRENCES + 8)
                .isSorted();
    }

    @Test
    @DisplayName("끝나는 날은 시작일부터 1년 안이고, 매주 반복은 시작일의 요일을 골라야 한다")
    void checksTheEndAndTheFirstDay() {
        LocalDate first = LocalDate.of(2026, 12, 28);
        assertThat(repeat(Unit.DAY, 1, null, "2027-12-28").endsWithinAYearOf(first)).isTrue();
        assertThat(repeat(Unit.DAY, 1, null, "2027-12-29").endsWithinAYearOf(first)).isFalse();
        assertThat(repeat(Unit.DAY, 1, null, "2026-12-27").endsWithinAYearOf(first)).isFalse();
        assertThat(repeat(Unit.WEEK, 1, "MONDAY", "2027-02-01").includes(first)).isTrue();
        assertThat(repeat(Unit.WEEK, 1, "TUESDAY", "2027-02-01").includes(first)).isFalse();
        assertThat(repeat(Unit.WEEK, 1, null, "2027-02-01").includes(first)).isFalse();
        assertThat(repeat(Unit.MONTH, 1, null, "2027-02-01").includes(first)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 13, -1})
    @DisplayName("간격은 1에서 12까지다")
    void rejectsWrongInterval(int every) {
        assertThatThrownBy(() -> repeat(Unit.DAY, every, null, "2027-01-01")).isInstanceOf(IllegalArgumentException.class);
    }
}
