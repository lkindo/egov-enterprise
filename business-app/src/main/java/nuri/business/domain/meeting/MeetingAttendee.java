package nuri.business.domain.meeting;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 회의에 온 사람. 이 행이 있는 동안만 회의록을 본다. */
@Entity
@Table(name = "tb_mtg_atd")
@IdClass(MeetingAttendeeId.class)
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class MeetingAttendee extends BaseEntity {

    @Id
    @Column(name = "mtg_sn")
    private Long mtgSn;

    @Id
    @Column(name = "user_insd_idntfr", length = 20)
    private String userInsdIdntfr;

    /** 지금 차수의 회의록을 읽었다고 표시한 때. 다시 열면 비운다. */
    private LocalDateTime idntyDt;

    public static MeetingAttendee of(Long mtgSn, String esntlId) {
        MeetingAttendee attendee = new MeetingAttendee();
        attendee.mtgSn = Objects.requireNonNull(mtgSn, "mtgSn");
        attendee.userInsdIdntfr = Objects.requireNonNull(esntlId, "esntlId");
        return attendee;
    }

    /** 처음 누른 때를 남긴다. */
    public void acknowledge(LocalDateTime now) {
        if (idntyDt == null) {
            this.idntyDt = Objects.requireNonNull(now, "now");
        }
    }
}
