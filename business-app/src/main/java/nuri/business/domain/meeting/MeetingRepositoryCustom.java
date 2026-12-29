package nuri.business.domain.meeting;

public interface MeetingRepositoryCustom {

    /** 잠근 회의록의 버전을 올린다. 참석자·안건·할 일은 다른 표라 그것만 바꾸면 회의 행의 버전이 그대로 남는다. */
    void touch(Meeting locked);
}
