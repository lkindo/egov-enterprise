package nuri.business.domain.workrequest;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 창구의 담당자 한 사람. 이 명단이 창구의 요청을 보고 처리할 사람을 정한다. */
@Entity
@Table(name = "tb_dmnd_cnter_pic")
@IdClass(RequestDeskHandlerId.class)
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class RequestDeskHandler extends BaseEntity {

    @Id
    @Column(name = "dmnd_cnter_sn")
    private Long dmndCnterSn;

    /** 담당자의 내부 번호(esntlId). */
    @Id
    @Column(name = "pic_id", length = 20)
    private String picId;

    public static RequestDeskHandler of(Long dmndCnterSn, String picId) {
        RequestDeskHandler handler = new RequestDeskHandler();
        handler.dmndCnterSn = Objects.requireNonNull(dmndCnterSn, "dmndCnterSn");
        handler.picId = Objects.requireNonNull(picId, "picId");
        return handler;
    }
}
