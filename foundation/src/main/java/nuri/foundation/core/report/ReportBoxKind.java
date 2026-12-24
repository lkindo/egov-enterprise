package nuri.foundation.core.report;

/** 보고함에 섞이는 보고의 종류. 등록 시각이 같을 때는 이 순서로 늘어놓는다. */
public enum ReportBoxKind {
    /** 받는 사람을 정한 업무 보고. */
    WORK,
    /** 메모 보고. */
    MEMO
}
