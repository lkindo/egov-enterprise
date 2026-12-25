package nuri.business.domain.workrequest;

/** 처리 기록의 종류. {@link #TALK} 만 사람이 쓴 말이고 나머지는 일어난 일이라 지우지 못한다. */
public enum WorkRequestRecordType {
    TALK, RQST, EDIT, ASSIGN, TRANSFER, RELEASE, RJCT, DONE, REOPEN, RTRCN
}
