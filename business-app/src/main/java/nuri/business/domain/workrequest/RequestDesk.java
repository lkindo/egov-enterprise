package nuri.business.domain.workrequest;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import jakarta.persistence.Version;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 업무 요청을 받는 창구. 지난 요청이 가리키므로 지우지 않고 사용 여부만 바꾼다. */
@Entity
@Table(name = "tb_dmnd_cnter_info", uniqueConstraints = @UniqueConstraint(
        name = "uk_tb_dmnd_cnter_info_dmnd_cnter_nm", columnNames = "dmnd_cnter_nm"))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class RequestDesk extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "dmnd_cnter_sn")
    private Long dmndCnterSn;

    /** 담당자 명단만 바뀌어도 오른다({@link RequestDeskRepositoryCustom#touch}). */
    @Version
    private Integer version;

    @Column(nullable = false, length = 100)
    private String dmndCnterNm;

    /** 요청하는 사람에게 보이는 안내글. */
    @Column(length = 4000)
    private String dmndCnterExpln;

    @Column(nullable = false, length = 1)
    private String useYn;

    public static RequestDesk open(String name, String guide, boolean usable) {
        RequestDesk desk = new RequestDesk();
        desk.change(name, guide, usable);
        return desk;
    }

    public void change(String name, String guide, boolean usable) {
        this.dmndCnterNm = name;
        this.dmndCnterExpln = guide;
        this.useYn = usable ? "Y" : "N";
    }

    public boolean usable() {
        return "Y".equals(useYn);
    }
}
