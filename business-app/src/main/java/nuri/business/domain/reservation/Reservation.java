package nuri.business.domain.reservation;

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

/** 자원 하나를 정한 시간 동안 쓰는 예약. 취소해도 지우지 않고 취소한 때를 남긴다. */
@Entity
@Table(name = "tb_rsvt_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class Reservation extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "rsvt_sn")
    private Long rsvtSn;

    @Version
    private Integer version;

    @Column(name = "rsrc_sn", nullable = false)
    private Long rsrcSn;

    /** 예약자의 내부 번호. 관리자가 고쳐도 바뀌지 않는다. */
    @Column(nullable = false, updatable = false, length = 20)
    private String bkrId;

    /** 사용 목적. 예약자와 관리자에게만 보인다. */
    @Column(nullable = false, length = 100)
    private String rsvtNm;

    @Column(nullable = false)
    private LocalDateTime rsvtBgngDt;

    @Column(nullable = false)
    private LocalDateTime rsvtEndDt;

    /** 취소한 때. 비어 있으면 살아 있는 예약이다. */
    private LocalDateTime rsvtRtrcnDt;

    /** 관리자가 취소한 이유. */
    @Column(length = 4000)
    private String rtrcnRsn;

    public static Reservation book(Long rsrcSn, String bookerId, String purpose, ReservationPeriod period) {
        Reservation reservation = new Reservation();
        reservation.bkrId = Objects.requireNonNull(bookerId, "bookerId");
        reservation.change(rsrcSn, purpose, period);
        return reservation;
    }

    public void change(Long rsrcSn, String purpose, ReservationPeriod period) {
        this.rsrcSn = Objects.requireNonNull(rsrcSn, "rsrcSn");
        this.rsvtNm = Objects.requireNonNull(purpose, "purpose");
        this.rsvtBgngDt = period.begin();
        this.rsvtEndDt = period.end();
    }

    public void cancel(LocalDateTime at, String reason) {
        this.rsvtRtrcnDt = Objects.requireNonNull(at, "at");
        this.rtrcnRsn = reason;
    }

    public ReservationPeriod period() {
        return new ReservationPeriod(rsvtBgngDt, rsvtEndDt);
    }

    public boolean cancelled() {
        return rsvtRtrcnDt != null;
    }
}
