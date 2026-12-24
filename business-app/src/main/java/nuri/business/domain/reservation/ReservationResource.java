package nuri.business.domain.reservation;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import jakarta.persistence.Version;
import java.math.BigInteger;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 예약해서 쓰는 회의실이나 차량. 지난 예약이 가리키므로 지우지 않고 사용 여부만 바꾼다. */
@Entity
@Table(name = "tb_rsrc_info", uniqueConstraints = @UniqueConstraint(
        name = "uk_tb_rsrc_info_rsrc_se_cd_rsrc_nm", columnNames = {"rsrc_se_cd", "rsrc_nm"}))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class ReservationResource extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "rsrc_sn")
    private Long rsrcSn;

    @Version
    private Integer version;

    /** 자원의 구분({@link ReservationResourceType}). */
    @Column(nullable = false, updatable = false, length = 12)
    private String rsrcSeCd;

    @Column(nullable = false, length = 300)
    private String rsrcNm;

    @Column(length = 300)
    private String rsrcPstnNm;

    /** 수용 인원. 비어 있으면 정하지 않은 것이다. 표준 도메인 수N10 이 numeric 이라 정수로는 {@link #getActcNope()} 로 내보낸다. */
    @Column(precision = 10, scale = 0)
    @Getter(AccessLevel.NONE)
    private BigInteger actcNope;

    @Column(length = 4000)
    private String rsrcExpln;

    @Column(nullable = false, length = 1)
    private String useYn;

    public static ReservationResource register(ReservationResourceType type, String name, String place, Integer capacity,
                                               String description, boolean usable) {
        ReservationResource resource = new ReservationResource();
        resource.rsrcSeCd = type.name();
        resource.change(name, place, capacity, description, usable);
        return resource;
    }

    public void change(String name, String place, Integer capacity, String description, boolean usable) {
        this.rsrcNm = name;
        this.rsrcPstnNm = place;
        this.actcNope = capacity == null ? null : BigInteger.valueOf(capacity);
        this.rsrcExpln = description;
        this.useYn = usable ? "Y" : "N";
    }

    public Integer getActcNope() {
        return actcNope == null ? null : actcNope.intValueExact();
    }

    public boolean usable() {
        return "Y".equals(useYn);
    }
}
