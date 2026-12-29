package nuri.business.domain.auth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.LocalDateTime;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/**
 * 점검을 시작한 때의 사본 한 줄과 그 판정. 사본 열은 점검을 시작할 때 SQL 이 한꺼번에 담고 여기서는 고치지 않는다 — 부서를 옮기거나 계정이
 * 지워진 뒤에도 무엇을 보고 판정했는지 남아야 한다.
 */
@Entity
@Table(name = "tb_acs_chck_trgt")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class AccessReviewTarget extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "acs_chck_trgt_sn")
    private Long acsChckTrgtSn;

    @Column(nullable = false, updatable = false)
    private Long acsChckSn;

    /** 그 사람의 esntlId. 지워진 계정이면 비어 있다. */
    @Column(length = 20, updatable = false)
    private String scrtyDcsnTrgtId;

    @Column(nullable = false, length = 20, updatable = false)
    private String userId;

    @Column(length = 100, updatable = false)
    private String userNm;

    @Column(length = 200, updatable = false)
    private String ognzNm;

    @Column(length = 12, updatable = false)
    private String userSttsCd;

    @Column(updatable = false)
    private LocalDateTime lastLgnDt;

    @Column(length = 20, updatable = false)
    private String authrtCd;

    @Column(length = 100, updatable = false)
    private String authrtNm;

    @Column(length = 8, updatable = false)
    private String authrtEndYmd;

    /** 시작한 때 이 배정의 마지막 변경 이력. 이력이 없으면 0 이다. */
    @Column(updatable = false)
    private Long authrtChgHstrySn;

    @Column(updatable = false)
    private Integer inqNocs;

    @Column(updatable = false)
    private Integer dwnldCnt;

    @Column(updatable = false)
    private Integer ovtmInqNocs;

    @Column(updatable = false)
    private Integer etcNocs;

    @Enumerated(EnumType.STRING)
    @Column(length = 12)
    private AccessReviewDecision jgmtCd;

    @Column(length = 4000)
    private String jgmtCn;

    private LocalDateTime jgmtDt;

    @Column(length = 20)
    private String jgmtUserId;

    @Column(nullable = false, length = 1)
    private String onslfYn;

    @Column(nullable = false, length = 1)
    private String chgYn;

    @Column(length = 4000)
    private String actnCn;

    /**
     * 판정을 적는다. 앞 판정에 적은 조치는 지운다 — 다른 사유로 다시 확인할 일에 앞의 조치가 남으면 확인하지 않고도 점검이 끝난다.
     *
     * @param changed 유지로 판정할 때 배정이 이미 시작한 때와 달랐는가
     * @param self 판정하는 사람의 줄인가. 한 번 적히면 다른 사람이 다시 판정해도 지우지 않는다
     */
    public void decide(AccessReviewDecision decision, String reason, boolean changed, boolean self, String deciderId, LocalDateTime at) {
        this.jgmtCd = decision;
        this.jgmtCn = reason;
        this.jgmtUserId = deciderId;
        this.jgmtDt = at;
        this.chgYn = changed ? "Y" : "N";
        this.actnCn = null;
        if (self) {
            this.onslfYn = "Y";
        }
    }

    public void recordAction(String action) {
        this.actnCn = action;
    }

    /** 판정하지 않았거나, 확인 필요로 두고 조치를 적지 않은 줄. */
    public boolean unfinished() {
        return jgmtCd == null || (jgmtCd == AccessReviewDecision.CHECK && actnCn == null);
    }
}
