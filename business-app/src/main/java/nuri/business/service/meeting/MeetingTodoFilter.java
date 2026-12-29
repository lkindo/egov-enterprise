package nuri.business.service.meeting;

/** 내 할 일을 거르는 조건. */
public enum MeetingTodoFilter {
    ALL,
    /** 아직 끝내지 않은 일 */
    OPEN,
    /** 부서 업무로 만들어 그 업무에서 끝내는 일 */
    JOB,
    /** 끝냈다고 적은 일 */
    DONE
}
