package nuri.business.service.meeting;

import java.util.Collection;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.meeting.dto.MeetingDto;

/** 할 일로 만든 부서 업무가 지금 있는지. 볼 수 없는 업무면 있다는 사실만 안다. */
record MeetingJobs(Map<Long, Optional<String>> statuses) {

    static MeetingJobs of(DeptJobService deptJobs, Collection<Long> deptTaskSns) {
        return new MeetingJobs(deptJobs.visibleStatuses(deptTaskSns.stream().filter(Objects::nonNull).distinct().toList()));
    }

    /** 이어진 업무가 지금 있는가. */
    boolean present(Long deptTaskSn) {
        return deptTaskSn != null && statuses.containsKey(deptTaskSn);
    }

    MeetingDto.MeetingTodoJob describe(Long deptTaskSn) {
        if (deptTaskSn == null) {
            return null;
        }
        Optional<String> status = statuses.getOrDefault(deptTaskSn, Optional.empty());
        return new MeetingDto.MeetingTodoJob(present(deptTaskSn), status.isPresent() ? deptTaskSn : null, status.orElse(null));
    }
}
