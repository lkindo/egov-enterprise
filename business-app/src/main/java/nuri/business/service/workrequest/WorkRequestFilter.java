package nuri.business.service.workrequest;

import java.util.List;
import java.util.stream.Stream;
import nuri.business.domain.workrequest.WorkRequestStatus;

/** 목록을 상태로 거르는 값. */
public enum WorkRequestFilter {
    /** 끝나지 않은 요청 */
    OPEN(WorkRequestStatus.OPEN),
    WAIT(List.of(WorkRequestStatus.WAIT.name())),
    DOING(List.of(WorkRequestStatus.DOING.name())),
    /** 완료·반려·취소 */
    CLOSED(List.of(WorkRequestStatus.DONE.name(), WorkRequestStatus.RJCT.name(), WorkRequestStatus.RTRCN.name())),
    ALL(Stream.of(WorkRequestStatus.values()).map(Enum::name).toList());

    private final List<String> statuses;

    WorkRequestFilter(List<String> statuses) {
        this.statuses = statuses;
    }

    List<String> statuses() {
        return statuses;
    }

    /** 처리를 기다리는 요청만 고르는가. 오래 기다린 것부터 보인다. */
    boolean waiting() {
        return WorkRequestStatus.OPEN.containsAll(statuses);
    }
}
