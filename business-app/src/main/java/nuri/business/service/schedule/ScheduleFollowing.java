package nuri.business.service.schedule;

import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import nuri.business.domain.schedule.Schedule;
import nuri.business.domain.schedule.ScheduleRepository.Occurrence;
import nuri.business.service.schedule.dto.ScheduleOccurrenceDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/** 화면이 보여 준 이후 회차가 그대로인지 본다. 고치기·지우기·참석 응답이 함께 쓴다. */
final class ScheduleFollowing {

    private ScheduleFollowing() {
    }

    /**
     * 하나라도 없어졌거나 버전이 다르거나 같은 반복의 뒤 회차가 아니면 모두 거절한다. 다른 사람이 방금 고친 회차를 모르고 덮거나
     * 지우지 않게 하고, 없는 번호와 남의 번호를 같은 답으로 돌려보낸다.
     */
    static void assertAsSeen(Schedule opened, List<ScheduleOccurrenceDto> following, List<Occurrence> rows) {
        Map<Long, Integer> versions = new HashMap<>();
        following.forEach(occurrence -> versions.put(occurrence.schdlSn(), occurrence.version()));
        boolean asSeen = opened.getReptSchdlSn() != null && rows.size() == following.size() && rows.stream().allMatch(row ->
                opened.getReptSchdlSn().equals(row.reptSchdlSn()) && row.schdlSn() > opened.getSchdlSn()
                        && Objects.equals(versions.get(row.schdlSn()), row.version()));
        if (!asSeen) {
            throw changed();
        }
    }

    /** 화면을 연 뒤 끝난 회차는 기록이라 함께 바꾸지 않는다. 잠근 뒤의 시각으로 본다. */
    static void assertNotEnded(List<Schedule> rows, LocalDateTime now) {
        if (rows.stream().anyMatch(row -> ScheduleAttendees.endedAt(row.period(), now))) {
            throw changed();
        }
    }

    /** 무엇이 달라졌는지는 말하지 않는다. 볼 수 없는 회차의 번호를 넣어 보며 있는지나 언제인지 알아내지 못하게 한다. */
    static BusinessException changed() {
        return changed("이후 일정이 그 사이 바뀌었습니다. 저장하지 않았으니 다시 불러온 뒤 확인해 주세요.");
    }

    static BusinessException changed(String message) {
        return new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, message);
    }
}
