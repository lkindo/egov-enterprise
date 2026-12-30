package nuri.business.service.schedule;

import java.time.LocalTime;
import java.time.temporal.ChronoUnit;
import java.util.Collection;
import java.util.Set;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.SchedulePeriod;

/**
 * 날짜를 뺀 일정의 내용. 반복의 회차 둘이 같은 내용인지 견준다.
 *
 * <p>하나라도 다르면 함께 고치지 않는다. 공유 범위·부서·참석자가 다른 회차에 새 내용이나 첨부를 붙이면 볼 수 없던 사람에게 열린다.</p>
 *
 * @param days 며칠에 걸치는가. 종료일이 비었으면 하루다
 */
record ScheduleContents(String name, String text, String place, String scope, String deptId, String organizer, String manager, String kind, String importance,
                        String legacyRepeatCode, Long attachment, String reminder, LocalTime begin, LocalTime end, long days,
                        Set<String> attendees) {

    static ScheduleContents of(Schedule schedule, Collection<String> attendees) {
        SchedulePeriod period = schedule.period();
        return new ScheduleContents(schedule.getSchdlNm(), text(schedule.getSchdlCn()), text(schedule.getSchdlPlcNm()),
                text(schedule.getSchdlSeCd()), text(schedule.getSchdlDeptId()),
                schedule.getPsnSeCd(), schedule.getSchdlPicId(), text(schedule.getSchdlKndCd()),
                text(schedule.getSchdlImprtCd()), text(schedule.getReptSeCd()), schedule.getAtchFileSn(), text(schedule.getBfhdNotiSeCd()),
                period == null ? null : period.beginTime(), period == null ? null : period.endTime(),
                period == null ? -1 : ChronoUnit.DAYS.between(period.beginDate(), period.endDate()), Set.copyOf(attendees));
    }

    /** 참석자가 보지 않은 시각에 답하지 않게, 시각과 길이가 같은지만 견준다. */
    boolean sameTimes(ScheduleContents other) {
        return days == other.days && java.util.Objects.equals(begin, other.begin) && java.util.Objects.equals(end, other.end);
    }

    private static String text(String value) {
        return ScheduleAttendees.blankToNull(value);
    }
}
