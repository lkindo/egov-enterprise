package nuri.business.domain.workrequest;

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

/** 창구의 담당자를 넣거나 뺀 기록. 계정이 지워져도 남도록 사람은 번호로만 두고 외래키로 잇지 않는다. */
@Entity
@Table(name = "tb_dmnd_cnter_chg_hstry")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class RequestDeskChange extends BaseEntity {

    public static final String ADD = "ADD";
    public static final String REMOVE = "REMOVE";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "dmnd_cnter_chg_hstry_sn")
    private Long dmndCnterChgHstrySn;

    @Column(name = "dmnd_cnter_sn", nullable = false, updatable = false)
    private Long dmndCnterSn;

    @Column(nullable = false, updatable = false, length = 12)
    private String chgTypeCd;

    /** 넣거나 뺀 담당자의 내부 번호. */
    @Column(name = "pic_id", nullable = false, updatable = false, length = 20)
    private String picId;

    /** 바꾼 사람의 내부 번호. */
    @Column(updatable = false, length = 20)
    private String chgUserIdntfr;

    public static RequestDeskChange of(Long dmndCnterSn, String type, String picId, String changedBy) {
        RequestDeskChange change = new RequestDeskChange();
        change.dmndCnterSn = Objects.requireNonNull(dmndCnterSn, "dmndCnterSn");
        change.chgTypeCd = Objects.requireNonNull(type, "type");
        change.picId = Objects.requireNonNull(picId, "picId");
        change.chgUserIdntfr = changedBy;
        return change;
    }
}
