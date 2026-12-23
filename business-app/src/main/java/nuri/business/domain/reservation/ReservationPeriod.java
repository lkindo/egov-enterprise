package nuri.business.domain.reservation;

import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.Objects;

/**
 * 예약 시간. 시작은 넣고 종료는 넣지 않는다 — 10시에 끝나는 예약과 10시에 시작하는 예약은 겹치지 않는다. 한국 벽시계이고 분 단위다.
 */
public record ReservationPeriod(LocalDateTime begin, LocalDateTime end) {

    /** 한 번의 예약이 자원을 오래 묶지 않게 하는 상한. */
    public static final int MAX_DAYS = 14;
    /** 오늘부터 며칠 뒤까지 시작할 수 있는가. */
    public static final int MAX_AHEAD_DAYS = 180;

    public ReservationPeriod {
        Objects.requireNonNull(begin, "begin");
        Objects.requireNonNull(end, "end");
    }

    public boolean ordered() {
        return begin.isBefore(end);
    }

    public boolean onTheMinute() {
        return begin.equals(begin.truncatedTo(ChronoUnit.MINUTES)) && end.equals(end.truncatedTo(ChronoUnit.MINUTES));
    }

    public boolean tooLong() {
        return Duration.between(begin, end).compareTo(Duration.ofDays(MAX_DAYS)) > 0;
    }

    /** 시작일이 오늘부터 정한 날수 안인가. */
    public boolean beginsWithinReach(LocalDate today) {
        LocalDate day = begin.toLocalDate();
        return !day.isBefore(today) && !day.isAfter(today.plusDays(MAX_AHEAD_DAYS));
    }

    public boolean startedAt(LocalDateTime now) {
        return !begin.isAfter(now);
    }

    public boolean endedAt(LocalDateTime now) {
        return !end.isAfter(now);
    }
}
