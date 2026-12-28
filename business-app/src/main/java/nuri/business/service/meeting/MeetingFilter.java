package nuri.business.service.meeting;

import nuri.business.domain.meeting.MeetingStatus;

/** 회의록 목록의 상태 거르기. */
public enum MeetingFilter {
    ALL(null), DRAFT(MeetingStatus.DRAFT), CFMTN(MeetingStatus.CFMTN);

    private final MeetingStatus status;

    MeetingFilter(MeetingStatus status) {
        this.status = status;
    }

    String code() {
        return status == null ? null : status.name();
    }
}
