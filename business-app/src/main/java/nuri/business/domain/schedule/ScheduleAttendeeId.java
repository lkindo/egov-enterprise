package nuri.business.domain.schedule;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;
import java.io.Serializable;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.EqualsAndHashCode;
import lombok.Getter;
import lombok.NoArgsConstructor;

/** 일정 참석자의 기본 키 — 일정과 사람(esntlId). 같은 사람이 한 일정에 두 번 들어가지 않는다. */
@Embeddable
@Getter
@EqualsAndHashCode
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class ScheduleAttendeeId implements Serializable {
    private static final long serialVersionUID = 1L;

    @Column(name = "schdl_sn", nullable = false)
    private Long schdlSn;

    @Column(name = "user_insd_idntfr", length = 20, nullable = false)
    private String userInsdIdntfr;

    public ScheduleAttendeeId(Long schdlSn, String userInsdIdntfr) {
        this.schdlSn = Objects.requireNonNull(schdlSn);
        this.userInsdIdntfr = Objects.requireNonNull(userInsdIdntfr);
    }
}
