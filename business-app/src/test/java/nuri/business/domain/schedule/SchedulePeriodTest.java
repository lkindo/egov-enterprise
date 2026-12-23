package nuri.business.domain.schedule;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;
import java.util.regex.Pattern;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

@DisplayName("일정의 기간과 미리 알림을 보낼 때")
class SchedulePeriodTest {

    @Test
    @DisplayName("종료일이 비어 있으면 시작일로 본다 — 시작일을 채워 보낸 저장과 같은 기간이다")
    void missingEndDateMeansTheBeginDate() {
        assertThat(SchedulePeriod.of("20261224", null, null, null))
                .isEqualTo(SchedulePeriod.of("20261224", "", "", ""))
                .isEqualTo(SchedulePeriod.of("20261224", null, "20261224", null));
        assertThat(SchedulePeriod.of("20261224", "1400", "", "1300").ordered()).isFalse();
    }

    @ParameterizedTest
    @CsvSource({
            "20261224, 1400, 20261224, 1401, true", "20261224, 1400, 20261224, 1400, false",
            "20261224, 2300, 20261225, 0100, true", "20261224, 1400, 20261223, 1500, false",
            "20261224, , 20261224, , true", "20261224, , 20261223, , false"})
    @DisplayName("날짜와 시각을 합친 종료가 시작보다 늦어야 하고, 종일은 같은 날에 끝나도 된다")
    void endMustFollowTheStart(String beginYmd, String beginHm, String endYmd, String endHm, boolean ordered) {
        assertThat(SchedulePeriod.of(beginYmd, beginHm, endYmd, endHm).ordered()).isEqualTo(ordered);
    }

    @Test
    @DisplayName("시작일이 없거나 실제로 없는 날짜가 저장된 옛 일정은 기간을 모른다")
    void unknownDatesHaveNoPeriod() {
        assertThat(SchedulePeriod.of(null, null, "20261224", null)).isNull();
        assertThat(SchedulePeriod.of("20261301", null, null, null)).isNull();
        assertThatThrownBy(() -> SchedulePeriod.of("20261224", "1400", null, null)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("종일 일정은 종료일이 다 지나야 끝나고, 시각이 있으면 종료 시각에 끝난다")
    void endsAtTheRightMoment() {
        SchedulePeriod allDay = SchedulePeriod.of("20261224", null, "20261225", null);
        assertThat(allDay.ended(LocalDateTime.of(2026, 12, 25, 23, 59))).isFalse();
        assertThat(allDay.ended(LocalDateTime.of(2026, 12, 26, 0, 0))).isTrue();
        SchedulePeriod timed = SchedulePeriod.of("20261224", "1400", null, "1500");
        assertThat(timed.ended(LocalDateTime.of(2026, 12, 24, 14, 59))).isFalse();
        assertThat(timed.ended(LocalDateTime.of(2026, 12, 24, 15, 0))).isTrue();
    }

    @Test
    @DisplayName("늦은 미리 알림은 시작 전까지, 종일은 시작일이 끝나기 전까지 보낸다")
    void remindsUntilTheStart() {
        SchedulePeriod timed = SchedulePeriod.of("20261224", "1400", null, "1500");
        assertThat(timed.tooLateToRemind(LocalDateTime.of(2026, 12, 24, 13, 59))).isFalse();
        assertThat(timed.tooLateToRemind(LocalDateTime.of(2026, 12, 24, 14, 0))).isTrue();
        SchedulePeriod allDay = SchedulePeriod.of("20261224", null, "20261226", null);
        assertThat(allDay.tooLateToRemind(LocalDateTime.of(2026, 12, 24, 23, 59))).isFalse();
        assertThat(allDay.tooLateToRemind(LocalDateTime.of(2026, 12, 25, 0, 0))).isTrue();
    }

    @ParameterizedTest
    @CsvSource({"MIN10, 2026-12-24T13:50", "MIN30, 2026-12-24T13:30", "HOUR1, 2026-12-24T13:00", "DAY1, 2026-12-23T14:00"})
    void timedReminders(ScheduleReminder reminder, LocalDateTime due) {
        SchedulePeriod timed = SchedulePeriod.of("20261224", "1400", null, "1500");
        assertThat(reminder.supports(timed)).isTrue();
        assertThat(reminder.dueAt(timed)).isEqualTo(due);
    }

    @ParameterizedTest
    @CsvSource({"DAY0, 2026-12-24T09:00", "DAY1, 2026-12-23T09:00"})
    void allDayReminders(ScheduleReminder reminder, LocalDateTime due) {
        SchedulePeriod allDay = SchedulePeriod.of("20261224", null, null, null);
        assertThat(reminder.supports(allDay)).isTrue();
        assertThat(reminder.dueAt(allDay)).isEqualTo(due);
    }

    @Test
    @DisplayName("종일 일정은 몇 분 전을, 시각이 있는 일정은 당일 오전 9시를 고를 수 없다")
    void remindersDependOnAllDay() {
        SchedulePeriod allDay = SchedulePeriod.of("20261224", null, null, null);
        assertThat(ScheduleReminder.MIN10.supports(allDay)).isFalse();
        assertThat(ScheduleReminder.HOUR1.supports(allDay)).isFalse();
        assertThat(ScheduleReminder.DAY0.supports(SchedulePeriod.of("20261224", "1400", null, "1500"))).isFalse();
        assertThatThrownBy(() -> ScheduleReminder.MIN30.dueAt(allDay)).isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest
    @ValueSource(strings = {"2400", "1260", "930", "09:30", "0930\n", " "})
    void rejectsWrongTimes(String value) {
        assertThat(Pattern.compile(SchedulePeriod.TIME_PATTERN).matcher(value).matches()).isFalse();
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
            "20261224 |      |          |      | 2026-12-24 종일",
            "20261224 |      | 20261226 |      | 2026-12-24 ~ 2026-12-26 종일",
            "20261224 | 1400 |          | 1500 | 2026-12-24 14:00~15:00",
            "20261224 | 2300 | 20261225 | 0100 | 2026-12-24 23:00 ~ 2026-12-25 01:00"})
    void describesThePeriod(String beginYmd, String beginHm, String endYmd, String endHm, String text) {
        assertThat(SchedulePeriod.of(beginYmd, beginHm, endYmd, endHm).text()).isEqualTo(text);
    }
}
