package nuri.business.domain.meeting;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/**
 * 회의 한 번의 회의록(ADR-0087).
 *
 * <p>확정할 때마다 차수({@link #cfmtnCycl})가 오른다. 참석자의 확인과 할 일의 끝냄은 화면이 본 차수를 함께 보내므로, 다시 연 뒤 고친 회의록에 앞
 * 차수의 표시가 남지 않는다. 할 수 있는 사람인지는 서비스가 본다.</p>
 */
@Entity
@Table(name = "tb_mtg_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class Meeting extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "mtg_sn")
    private Long mtgSn;

    @Version
    private Integer version;

    /** 작성자의 내부 번호. 계정이 지워지면 비운다. */
    @Column(length = 20)
    private String userInsdIdntfr;

    @Column(nullable = false, length = 256)
    private String mtgNm;

    @Column(nullable = false, length = 8)
    private String mtgYmd;

    @Column(nullable = false, length = 4)
    private String mtgBgngHm;

    @Column(nullable = false, length = 4)
    private String mtgEndHm;

    @Column(length = 100)
    private String mtgPlcNm;

    private Long atchFileSn;

    @Column(nullable = false, length = 12)
    private String mtgSttsCd;

    @Column(nullable = false)
    private int cfmtnCycl;

    /** 지금 차수를 확정한 때. 작성 중이면 비어 있다. */
    private LocalDateTime cfmtnDt;

    /** 회의의 기본 정보. */
    public record Basics(String name, String ymd, String beginHm, String endHm, String place, Long atchFileSn) {
    }

    public static Meeting start(String authorId, Basics basics) {
        Meeting meeting = new Meeting();
        meeting.userInsdIdntfr = Objects.requireNonNull(authorId, "authorId");
        meeting.mtgSttsCd = MeetingStatus.DRAFT.name();
        meeting.edit(basics);
        return meeting;
    }

    public MeetingStatus status() {
        return MeetingStatus.valueOf(mtgSttsCd);
    }

    public boolean draft() {
        return status() == MeetingStatus.DRAFT;
    }

    public void edit(Basics basics) {
        this.mtgNm = Objects.requireNonNull(basics.name(), "name");
        this.mtgYmd = Objects.requireNonNull(basics.ymd(), "ymd");
        this.mtgBgngHm = Objects.requireNonNull(basics.beginHm(), "beginHm");
        this.mtgEndHm = Objects.requireNonNull(basics.endHm(), "endHm");
        this.mtgPlcNm = basics.place();
        this.atchFileSn = basics.atchFileSn();
    }

    public void confirm(LocalDateTime now) {
        this.mtgSttsCd = MeetingStatus.CFMTN.name();
        this.cfmtnCycl++;
        this.cfmtnDt = Objects.requireNonNull(now, "now");
    }

    public void reopen() {
        this.mtgSttsCd = MeetingStatus.DRAFT.name();
        this.cfmtnDt = null;
    }
}
