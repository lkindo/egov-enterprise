package nuri.business.domain.deptjob;

/** 부서 업무의 상태 코드({@code dept_task_stts_cd}). 어느 상태에서든 다른 상태로 바꿀 수 있다. */
public final class DeptJobStatus {

    /** 할 일. 새 업무의 상태다. */
    public static final String TODO = "TODO";
    /** 진행 중. */
    public static final String DOING = "DOING";
    /** 완료. */
    public static final String DONE = "DONE";

    /** 요청으로 받을 수 있는 상태. DB 제약과 같은 세 값이다. */
    public static final String PATTERN = "^(?:TODO|DOING|DONE)$";

    private DeptJobStatus() {
    }
}
