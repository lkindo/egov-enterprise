package nuri.business.domain.report;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/**
 * 업무 보고를 받는 사람 한 명과 그 사람이 읽은 때·의견. 보고를 지우면 외래키가 함께 지운다.
 *
 * <p>보고와 매핑으로 잇지 않는다. 이으면 읽거나 의견을 남길 때 보고의 버전이 함께 오른다.</p>
 */
@Entity
@Table(name = "tb_rpt_rcvr", uniqueConstraints = @UniqueConstraint(name = "uk_tb_rpt_rcvr_rptp_sn_rcvr_id", columnNames = {"rptp_sn", "rcvr_id"}))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class WorkReportReceiver extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "rcvr_sn")
    private Long rcvrSn;

    @Column(name = "rptp_sn", nullable = false, updatable = false)
    private Long rptpSn;

    /** 받는 사람의 esntlId. 계정을 지우면 비우고 의견은 남긴다({@link WorkReportReceiverRepository#releaseReceivers}). */
    @Column(name = "rcvr_id", length = 20)
    private String rcvrId;

    /** 처음 연 때. 작성자가 내용을 고치면 비워 다시 안 읽은 보고가 되게 한다. */
    @Column(name = "inq_dt")
    private LocalDateTime inqDt;

    @Column(name = "opnn_cn", length = 4000)
    private String opnnCn;

    @Column(name = "opnn_reg_dt")
    private LocalDateTime opnnRegDt;

    public static WorkReportReceiver of(Long rptpSn, String esntlId) {
        WorkReportReceiver receiver = new WorkReportReceiver();
        receiver.rptpSn = Objects.requireNonNull(rptpSn, "rptpSn");
        receiver.rcvrId = Objects.requireNonNull(esntlId, "esntlId");
        return receiver;
    }

    public boolean answered() {
        return opnnCn != null;
    }

    public void answer(String opinion, LocalDateTime at) {
        this.opnnCn = Objects.requireNonNull(opinion, "opinion");
        this.opnnRegDt = Objects.requireNonNull(at, "at");
    }
}
