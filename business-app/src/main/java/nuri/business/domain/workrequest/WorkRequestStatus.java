package nuri.business.domain.workrequest;

import java.util.List;

/** 업무 요청의 상태. 끝나지 않은 것은 접수 대기와 진행 중뿐이다. */
public enum WorkRequestStatus {
    /** 접수 대기 */
    WAIT,
    /** 진행 중 */
    DOING,
    /** 완료 */
    DONE,
    /** 반려 */
    RJCT,
    /** 요청자가 취소 */
    RTRCN;

    public static final List<String> OPEN = List.of(WAIT.name(), DOING.name());

    public boolean open() {
        return this == WAIT || this == DOING;
    }
}
