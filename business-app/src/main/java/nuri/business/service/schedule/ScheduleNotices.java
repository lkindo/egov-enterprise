package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiConsumer;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.SchedulePeriod;
import nuri.foundation.core.notification.NotificationTopic;

/**
 * 한 번의 저장으로 알릴 일을 사람마다 모은다. 반복 일정을 함께 바꿔도 한 사람에게 하나만 가게 한다.
 *
 * <p>사람마다 실제로 일어난 일만 담으므로, 고른 내용은 언제나 그 사람이 볼 수 있거나 볼 수 있었던 회차의 것이다. 이미 끝난 회차는
 * 부르는 쪽이 넣지 않는다.</p>
 */
final class ScheduleNotices {

    static final String CALENDAR_URL = "/smart-toolkit/schedule";

    /** 여러 일이 겹치면 앞의 것을 고른다. */
    enum Kind {
        INVITED(ScheduleNotificationTopics.CHANGE, "일정에 초대되었습니다"),
        EXCLUDED(ScheduleNotificationTopics.CHANGE, "일정 참석자에서 제외되었습니다"),
        MOVED(ScheduleNotificationTopics.CHANGE, "일정의 날짜나 시각이 바뀌었습니다"),
        RELOCATED(ScheduleNotificationTopics.CHANGE, "일정의 장소가 바뀌었습니다"),
        CANCELLED(ScheduleNotificationTopics.CHANGE, "일정이 취소되었습니다"),
        DECLINED(ScheduleNotificationTopics.ANSWER, "참석자가 불참으로 답했습니다");

        private final NotificationTopic topic;
        private final String title;

        Kind(NotificationTopic topic, String title) {
            this.topic = topic;
            this.title = title;
        }
    }

    record Message(NotificationTopic topic, String title, String content, String url) {
    }

    /** 알릴 일정 한 회차. 제외·취소는 바꾸기 전의 내용과 달력 주소를 싣는다 — 이제 볼 수 없는 사람에게 새 내용이 가지 않는다. */
    record Occurrence(String name, SchedulePeriod period, String url) {

        static Occurrence of(Schedule schedule) {
            return new Occurrence(schedule.getSchdlNm(), schedule.period(), CALENDAR_URL + "/" + schedule.getSchdlSn());
        }

        static Occurrence gone(String name, SchedulePeriod period) {
            return new Occurrence(name, period, CALENDAR_URL);
        }

        private boolean startsBefore(Occurrence other) {
            return startOf(period).isBefore(startOf(other.period));
        }

        private static LocalDateTime startOf(SchedulePeriod period) {
            return period == null ? LocalDateTime.MAX : period.start();
        }

        String describe(int others) {
            String title = ScheduleAttendees.blankToNull(name) == null ? "(제목 없음)" : name;
            return (period == null ? title : title + " (" + period.text() + ")") + (others > 0 ? " 외 " + others + "회" : "");
        }
    }

    private record Tally(Occurrence earliest, int count) {
        Tally with(Occurrence next) {
            return new Tally(next.startsBefore(earliest) ? next : earliest, count + 1);
        }
    }

    private final Map<String, Map<Kind, Tally>> byPerson = new LinkedHashMap<>();

    void add(Kind kind, Collection<String> people, Occurrence occurrence) {
        for (String person : people) {
            byPerson.computeIfAbsent(person, ignored -> new EnumMap<>(Kind.class))
                    .merge(kind, new Tally(occurrence, 1), (tally, first) -> tally.with(occurrence));
        }
    }

    List<String> people() {
        return List.copyOf(byPerson.keySet());
    }

    void forEach(Collection<String> receivers, BiConsumer<String, Message> consumer) {
        for (String person : receivers) {
            var chosen = byPerson.get(person).entrySet().iterator().next();
            Tally tally = chosen.getValue();
            consumer.accept(person, new Message(chosen.getKey().topic, chosen.getKey().title, tally.earliest().describe(tally.count() - 1),
                    tally.earliest().url()));
        }
    }
}
