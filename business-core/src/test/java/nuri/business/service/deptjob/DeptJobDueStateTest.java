package nuri.business.service.deptjob;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.LocalDate;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

@DisplayName("업무 기한 판정")
class DeptJobDueStateTest {

    @ParameterizedTest
    @CsvSource(value = {
            "20261230, OVERDUE", "20261231, TODAY", "20270101, TOMORROW", "20270102, NULL", "'', NULL", "NULL, NULL"},
            nullValues = "NULL")
    @DisplayName("지난 날·오늘·내일만 판정하고 해가 바뀌어도 이어진다")
    void judgesAgainstToday(String deadline, String expected) {
        assertThat(DeptJobDueState.of(false, deadline, LocalDate.of(2026, 12, 31))).isEqualTo(expected);
        assertThat(DeptJobDueState.of(true, deadline, LocalDate.of(2026, 12, 31))).isNull();
    }

    @ParameterizedTest
    @CsvSource({"2026-12-22T15:30:00Z, TODAY", "2026-12-22T14:59:59Z, TOMORROW"})
    @DisplayName("한국 시각 0시 30분이면 UTC 로는 전날이어도 그날을 오늘로 본다")
    void usesKoreanDate(Instant instant, String expected) {
        assertThat(DeptJobDueState.of(false, "20261223", ServiceTime.toLocal(instant).toLocalDate())).isEqualTo(expected);
    }
}
