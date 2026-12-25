package nuri.business.domain.workrequest;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/**
 * 창구에 부탁한 업무 요청.
 *
 * <p>누가 한 번이라도 맡으면({@link #rcptDt}) 내용과 첨부를 고정한다. 넘기기·담당자의 계정 삭제·다시 열기로 접수 대기에 돌아와도
 * 처리 기록이 가리키는 내용이 달라지지 않게 한다. 할 수 있는 사람인지는 서비스가 본다.</p>
 */
@Entity
@Table(name = "tb_task_dmnd_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class WorkRequest extends BaseEntity {

    /** 완료한 날부터 이 날수까지 다시 열 수 있다. 한국 날짜로 센다. */
    public static final int REOPEN_DAYS = 7;

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "task_dmnd_sn")
    private Long taskDmndSn;

    @Version
    private Integer version;

    /** 지금 요청이 있는 창구. */
    @Column(name = "dmnd_cnter_sn", nullable = false)
    private Long dmndCnterSn;

    /** 요청자의 내부 번호. 계정이 지워지면 비운다. */
    @Column(name = "dmnd_user_id", length = 20)
    private String dmndUserId;

    /** 지금 맡은 담당자의 내부 번호. */
    @Column(name = "pic_id", length = 20)
    private String picId;

    @Column(nullable = false, length = 256)
    private String dmndTtl;

    @Column(nullable = false, length = 4000)
    private String dmndCn;

    @Column(length = 8)
    private String hopeYmd;

    private Long atchFileSn;

    @Column(nullable = false, length = 12)
    private String dmndSttsCd;

    /** 처음 맡은 때. 한 번 적히면 지우지 않는다. */
    private LocalDateTime rcptDt;

    private LocalDateTime cmptnDt;

    public static WorkRequest ask(Long dmndCnterSn, String requesterId, String title, String content, String hopeYmd, Long atchFileSn) {
        WorkRequest request = new WorkRequest();
        request.dmndCnterSn = Objects.requireNonNull(dmndCnterSn, "dmndCnterSn");
        request.dmndUserId = Objects.requireNonNull(requesterId, "requesterId");
        request.dmndSttsCd = WorkRequestStatus.WAIT.name();
        request.edit(title, content, hopeYmd, atchFileSn);
        return request;
    }

    public WorkRequestStatus status() {
        return WorkRequestStatus.valueOf(dmndSttsCd);
    }

    /** 요청자가 고치거나 취소할 수 있는가. 접수 대기이고 아직 아무도 맡은 적이 없어야 한다. */
    public boolean untouched() {
        return status() == WorkRequestStatus.WAIT && rcptDt == null;
    }

    public void edit(String title, String content, String hopeYmd, Long atchFileSn) {
        this.dmndTtl = Objects.requireNonNull(title, "title");
        this.dmndCn = Objects.requireNonNull(content, "content");
        this.hopeYmd = hopeYmd;
        this.atchFileSn = atchFileSn;
    }

    public void assign(String handlerId, LocalDateTime now) {
        this.picId = Objects.requireNonNull(handlerId, "handlerId");
        this.dmndSttsCd = WorkRequestStatus.DOING.name();
        if (rcptDt == null) {
            this.rcptDt = Objects.requireNonNull(now, "now");
        }
    }

    public void transfer(Long toDesk) {
        this.dmndCnterSn = Objects.requireNonNull(toDesk, "toDesk");
        release();
    }

    /** 맡은 사람 없이 접수를 기다린다. */
    public void release() {
        this.picId = null;
        this.dmndSttsCd = WorkRequestStatus.WAIT.name();
    }

    public void cancel() {
        this.dmndSttsCd = WorkRequestStatus.RTRCN.name();
    }

    public void reject() {
        this.dmndSttsCd = WorkRequestStatus.RJCT.name();
    }

    public void complete(LocalDateTime now) {
        this.dmndSttsCd = WorkRequestStatus.DONE.name();
        this.cmptnDt = Objects.requireNonNull(now, "now");
    }

    public boolean reopenableOn(LocalDate today) {
        return status() == WorkRequestStatus.DONE && !today.isAfter(cmptnDt.toLocalDate().plusDays(REOPEN_DAYS));
    }

    /** @param sameHandler 맡던 사람이 이어서 처리할 수 있는가. 아니면 맡은 사람 없이 접수를 기다린다 */
    public void reopen(boolean sameHandler) {
        this.cmptnDt = null;
        if (sameHandler) {
            this.dmndSttsCd = WorkRequestStatus.DOING.name();
        } else {
            release();
        }
    }
}
