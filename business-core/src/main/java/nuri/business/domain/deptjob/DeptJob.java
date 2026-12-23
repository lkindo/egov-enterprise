package nuri.business.domain.deptjob;

import nuri.foundation.domain.common.BaseEntity;
import nuri.foundation.domain.common.IntegralStringConverter;
import jakarta.persistence.*;
import java.time.LocalDateTime;
import lombok.*;

@Entity
@Table(name = "tb_dept_task_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DeptJob extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long deptTaskSn;

    /** 낙관적 잠금 버전(V2_133). 화면이 읽은 값과 다르면 다른 사람이 먼저 고친 것이다(서비스가 409 로 거부한다). */
    @Version
    private Integer version;

    @Column(name = "dept_task_box_sn")
    private Long deptTaskBoxSn;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "dept_task_box_sn", referencedColumnName = "dept_task_box_sn", insertable = false, updatable = false,
        foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
    private DeptJobBox deptJobBox;

    @Column(length = 100)
    private String deptTaskNm;

    @Column(length = 4000)
    private String deptTaskCn;

    @Column(length = 20)
    private String picId;

    @Convert(converter = IntegralStringConverter.class)
    @Column(name = "prrty_rnk", precision = 10, scale = 0)
    private String prrtyRnk; // 1: 높음, 2: 보통, 3: 낮음
    @Column(name = "atch_file_sn")
    private Long atchFileSn;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "atch_file_sn", referencedColumnName = "atch_file_sn", insertable = false, updatable = false,
        foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
    private nuri.business.domain.file.FileMaster fileMaster;

    /** 상태({@link DeptJobStatus}). 새 업무는 할 일로 시작하고 {@link #changeStatus} 로만 바꾼다. */
    @Column(name = "dept_task_stts_cd", nullable = false, length = 12)
    private String deptTaskSttsCd = DeptJobStatus.TODO;

    /** 마감일(yyyyMMdd). 없으면 마감이 없는 업무다. */
    @Column(name = "ddln_ymd", length = 8)
    private String ddlnYmd;

    /** 완료 상태로 바꾼 시각. 완료 상태일 때만 가지며, 옮겨 온 완료 업무는 모를 수 있어 비어 있기도 하다. */
    @Column(name = "cmptn_dt")
    private LocalDateTime cmptnDt;

    /**
     * 마감 알림을 마지막으로 보낸 시각. 엔티티 저장은 이 열을 쓰지 않는다 — 쓰기는 예약 실행의 한 문장
     * ({@link DeptJobRepository#markReminded})뿐이다. 그래서 알림을 보내도 버전이 오르지 않아 열어 둔 수정 화면의 저장이
     * 409 가 되지 않고, 업무 저장이 표시를 지워 같은 날 다시 보내는 일도 없다.
     */
    @Column(name = "noti_dt", insertable = false, updatable = false)
    private LocalDateTime notiDt;

    // 팩토리 create() 전용 private 생성자 (own 필드 설정)
    private DeptJob(Long deptTaskSn, Long deptTaskBoxSn, String deptTaskNm, String deptTaskCn,
            String picId, String prrtyRnk, Long atchFileSn, String ddlnYmd) {
        this.deptTaskSn = deptTaskSn;
        this.deptTaskBoxSn = deptTaskBoxSn;
        this.deptTaskNm = deptTaskNm;
        this.deptTaskCn = deptTaskCn;
        this.picId = picId;
        this.prrtyRnk = prrtyRnk;
        this.atchFileSn = atchFileSn;
        this.ddlnYmd = ddlnYmd;
    }

    @Builder
    public static DeptJob create(Long deptTaskSn, Long deptTaskBoxSn, String deptTaskNm, String deptTaskCn,
            String picId, String prrtyRnk, Long atchFileSn, String ddlnYmd) {
        return new DeptJob(deptTaskSn, deptTaskBoxSn, deptTaskNm, deptTaskCn, picId, prrtyRnk, atchFileSn, ddlnYmd);
    }

    public void update(Long deptTaskBoxSn, String deptTaskNm, String deptTaskCn, String picId, String prrtyRnk,
            Long atchFileSn) {
        this.deptTaskBoxSn = deptTaskBoxSn;
        this.deptTaskNm = deptTaskNm;
        this.deptTaskCn = deptTaskCn;
        this.picId = picId;
        this.prrtyRnk = prrtyRnk;
        this.atchFileSn = atchFileSn;
    }

    /** 담당자만 바꾼다(2026-10-01 결정 22). 내용·첨부는 건드리지 않는다 — 재지정하는 등록자에게는 수정 권한이 없다. */
    public void reassign(String picId) {
        this.picId = picId;
    }

    /** 상태를 바꾸고 완료일시를 맞춘다 — 완료가 되면 {@code now} 를 남기고 그 밖의 상태가 되면 비운다. */
    public void changeStatus(String statusCode, LocalDateTime now) {
        this.deptTaskSttsCd = statusCode;
        this.cmptnDt = DeptJobStatus.DONE.equals(statusCode) ? now : null;
    }

    /** 마감일을 바꾼다. null 이면 지운다. */
    public void changeDeadline(String ddlnYmd) {
        this.ddlnYmd = ddlnYmd;
    }

    public boolean isDone() {
        return DeptJobStatus.DONE.equals(deptTaskSttsCd);
    }

    // ----- [Legacy Getter/Setter & Builder Aliases] -----
    // 레거시 별칭 완전 철폐 (표준화 동기화)
}
