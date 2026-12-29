package nuri.business.domain.meeting;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 회의록을 확정하거나 다시 연 기록. */
@Entity
@Table(name = "tb_mtg_chg_hstry")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class MeetingChange extends BaseEntity {

    public enum Type { CFMTN, REOPEN }

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "mtg_chg_hstry_sn")
    private Long mtgChgHstrySn;

    @Column(name = "mtg_sn", nullable = false, updatable = false)
    private Long mtgSn;

    @Column(nullable = false, updatable = false, length = 12)
    private String chgTypeCd;

    /** 확정했으면 그 차수, 다시 열었으면 연 차수. */
    @Column(nullable = false, updatable = false)
    private int cfmtnCycl;

    /** 한 사람의 내부 번호. 계정이 지워지면 비운다. */
    @Column(length = 20)
    private String userInsdIdntfr;

    @Column(updatable = false, length = 4000)
    private String chgRsn;

    public static MeetingChange of(Meeting meeting, Type type, String actorId, String reason) {
        MeetingChange change = new MeetingChange();
        change.mtgSn = Objects.requireNonNull(meeting.getMtgSn(), "mtgSn");
        change.cfmtnCycl = meeting.getCfmtnCycl();
        change.chgTypeCd = type.name();
        change.userInsdIdntfr = actorId;
        change.chgRsn = reason;
        return change;
    }
}
