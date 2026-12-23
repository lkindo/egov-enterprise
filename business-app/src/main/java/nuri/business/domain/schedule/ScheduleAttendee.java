package nuri.business.domain.schedule;

import jakarta.persistence.Column;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Entity;
import jakarta.persistence.PostLoad;
import jakarta.persistence.PostPersist;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;
import org.springframework.data.domain.Persistable;

/**
 * 일정 참석자 한 사람. 등록자는 여기 넣지 않는다.
 *
 * <p>일정과 매핑으로 잇지 않는다. 이으면 답할 때 일정의 버전이 함께 올라, 그때 일정을 고치던 사람의 저장이 409 가 된다.</p>
 */
@Entity
@Table(name = "tb_schdl_atd")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class ScheduleAttendee extends BaseEntity implements Persistable<ScheduleAttendeeId> {

    @EmbeddedId
    private ScheduleAttendeeId id;

    /** 응답({@link AttendanceResponse}). */
    @Column(name = "atnd_rspns_cd", nullable = false, length = 12)
    private String atndRspnsCd = AttendanceResponse.WAIT;

    /** 답한 시각. 미응답이면 비어 있다. */
    @Column(name = "rspns_dt")
    private LocalDateTime rspnsDt;

    /** 키를 미리 알고 넣으므로, 새 행임을 밝혀야 저장이 병합이 아니라 입력이 된다. */
    @Transient
    private boolean fresh = true;

    public static ScheduleAttendee invite(Long schdlSn, String esntlId) {
        ScheduleAttendee attendee = new ScheduleAttendee();
        attendee.id = new ScheduleAttendeeId(schdlSn, esntlId);
        return attendee;
    }

    public String esntlId() {
        return id.getUserInsdIdntfr();
    }

    public boolean declined() {
        return AttendanceResponse.DECLINE.equals(atndRspnsCd);
    }

    public void respond(String response, LocalDateTime at) {
        this.atndRspnsCd = Objects.requireNonNull(response, "response");
        this.rspnsDt = Objects.requireNonNull(at, "at");
    }

    /** 날짜나 시각이 바뀌면 옛 시각에 대한 답을 지운다. */
    public void askAgain() {
        this.atndRspnsCd = AttendanceResponse.WAIT;
        this.rspnsDt = null;
    }

    @Override
    @Transient
    public boolean isNew() {
        return fresh;
    }

    @PostLoad
    @PostPersist
    void markStored() {
        this.fresh = false;
    }
}
