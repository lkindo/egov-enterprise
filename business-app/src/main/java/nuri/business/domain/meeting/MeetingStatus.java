package nuri.business.domain.meeting;

/** 회의록의 상태. */
public enum MeetingStatus {
    /** 작성 중. 작성자만 고친다. */
    DRAFT,
    /** 확정. 내용과 첨부를 바꾸지 못한다. */
    CFMTN
}
