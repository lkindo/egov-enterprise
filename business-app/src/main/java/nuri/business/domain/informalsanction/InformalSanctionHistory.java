package nuri.business.domain.informalsanction;

import jakarta.persistence.Column;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

import java.time.LocalDateTime;

@Entity
@Table(name = "tb_ifml_atrz_hstry")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class InformalSanctionHistory extends BaseEntity {
    @EmbeddedId
    private InformalSanctionHistoryId id;
    @Column(length = 256)
    private String docTtl;
    @Column(length = 4000)
    private String docCn;
    @Column(length = 12, nullable = false)
    private String taskSeCd;
    @Column(length = 8)
    private String reqYmd;
    @Column(length = 1, nullable = false)
    private String aprvYn;
    private LocalDateTime atrzDt;
    @Column(length = 4000)
    private String rjctRsnCn;
    /** 이 차수에 올린 첨부 묶음(V2_151). 차수를 만들 때 문서에서 옮기고 그 뒤로 바꾸지 않는다 — 결재자가 본 첨부의 증거다. */
    @Column(name = "atch_file_sn", updatable = false)
    private Long atchFileSn;
    /**
     * 이 차수에 올린 입력 양식(없으면 글로 쓴 차수). 문서 머리에는 두지 않고 지금 차수의 값도 여기서 읽는다 — 결재자가 본 값과 승인
     * 뒤에 쓰는 값이 하나여야 한다. 차수를 만들 때 적고 그 뒤로 바꾸지 않는다.
     */
    @Column(length = 12, updatable = false)
    private String formSeCd;
    /** 올릴 때의 양식 이름과 항목의 JSON 글. {@link #formSeCd} 와 함께 있거나 함께 없다. */
    @Column(length = 4000, updatable = false)
    private String inptCn;

    public static InformalSanctionHistory create(InformalSanction sanction) {
        InformalSanctionHistory history = new InformalSanctionHistory();
        history.id = new InformalSanctionHistoryId(sanction.getIfmlAtrzSn(), sanction.getAtrzCycl());
        history.docTtl = sanction.getDocTtl();
        history.docCn = sanction.getDocCn();
        history.taskSeCd = sanction.getTaskSeCd();
        history.reqYmd = sanction.getReqYmd();
        history.atchFileSn = sanction.getAtchFileSn();
        history.updateResult(sanction);
        return history;
    }

    /** 이 차수에 올린 입력 양식을 적는다. 차수를 저장하기 전에만 부른다. 글로 쓴 차수면 둘 다 {@code null} 이다. */
    public InformalSanctionHistory withForm(String formSeCd, String inptCn) {
        this.formSeCd = inptCn == null ? null : formSeCd;
        this.inptCn = inptCn;
        return this;
    }

    /** 진행 중인 차수의 본문을 문서와 맞춘다(보완 답변으로 고친 경우). 제목과 결과 필드는 건드리지 않는다. */
    public void reviseBody(InformalSanction sanction) {
        this.docCn = sanction.getDocCn();
    }

    public void updateResult(InformalSanction sanction) {
        this.aprvYn = sanction.getAprvYn();
        this.atrzDt = sanction.getAtrzDt();
        this.rjctRsnCn = sanction.getRjctRsnCn();
    }
}
