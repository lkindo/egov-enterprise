package nuri.business.domain.workrequest;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 요청에서 주고받은 말과 처리한 기록 한 줄. */
@Entity
@Table(name = "tb_task_dmnd_prcs_hstry")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class WorkRequestRecord extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "task_dmnd_prcs_hstry_sn")
    private Long taskDmndPrcsHstrySn;

    @Column(name = "task_dmnd_sn", nullable = false, updatable = false)
    private Long taskDmndSn;

    @Column(nullable = false, updatable = false, length = 12)
    private String prcsSeCd;

    /** 말이나 사유. 지운 말은 비운다. */
    @Column(length = 4000)
    private String prcsCn;

    /** 쓰거나 처리한 사람의 내부 번호. 계정이 지워지면 비운다. */
    @Column(length = 20)
    private String userInsdIdntfr;

    /** 맡게 된 사람의 내부 번호. 계정이 지워지면 비운다. */
    @Column(name = "pic_id", length = 20)
    private String picId;

    /** 이 기록 뒤에 요청이 있던 창구. */
    @Column(name = "dmnd_cnter_sn", nullable = false, updatable = false)
    private Long dmndCnterSn;

    private LocalDateTime delDt;

    public static WorkRequestRecord of(WorkRequest request, WorkRequestRecordType type, String actorId, String content, String handlerId) {
        WorkRequestRecord record = new WorkRequestRecord();
        record.taskDmndSn = Objects.requireNonNull(request.getTaskDmndSn(), "taskDmndSn");
        record.dmndCnterSn = Objects.requireNonNull(request.getDmndCnterSn(), "dmndCnterSn");
        record.prcsSeCd = type.name();
        record.userInsdIdntfr = actorId;
        record.prcsCn = content;
        record.picId = handlerId;
        return record;
    }

    public boolean talk() {
        return WorkRequestRecordType.TALK.name().equals(prcsSeCd);
    }

    /** 자기가 쓴 말을 지운다. 내용은 DB 에도 남기지 않는다. */
    public void erase(LocalDateTime now) {
        this.prcsCn = null;
        this.delDt = Objects.requireNonNull(now, "now");
    }
}
