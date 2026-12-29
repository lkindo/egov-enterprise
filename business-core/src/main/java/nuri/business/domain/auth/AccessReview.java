package nuri.business.domain.auth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.LocalDateTime;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 권한 배정이나 개인정보 조회 기록을 점검한 일 하나(ADR-0084). 완료하거나 취소하면 더 바꾸지 않는다. */
@Entity
@Table(name = "tb_acs_chck_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class AccessReview extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "acs_chck_sn")
    private Long acsChckSn;

    /** 줄만 판정해도 오른다({@link AccessReviewRepositoryCustom#touch}). */
    @Version
    private Integer version;

    @Column(nullable = false, length = 100)
    private String chckNm;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 12, updatable = false)
    private AccessReviewType chckSeCd;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 12)
    private AccessReviewStatus chckSttsCd;

    /** 고른 그룹·부서나 기간. 이름이 바뀌어도 무엇을 점검했는지 남게 시작한 때의 이름으로 적은 글이다. */
    @Column(nullable = false, length = 4000, updatable = false)
    private String chckCrtrCn;

    @Column(length = 8, updatable = false)
    private String inqBgngYmd;

    @Column(length = 8, updatable = false)
    private String inqEndYmd;

    @Column(nullable = false)
    private int trgtNocs;

    @Column(nullable = false, updatable = false)
    private LocalDateTime chckBgngDt;

    private LocalDateTime chckCmptnDt;

    /** 시작한 사람. 완료하면 완료한 사람으로 바꾼다(시작한 사람의 로그인 ID 는 최초등록자에 남는다). */
    @Column(nullable = false, length = 100)
    private String chckPicNm;

    @Column(length = 4000)
    private String snthsJgmtCn;

    private LocalDateTime rtrcnDt;

    @Column(length = 4000)
    private String rtrcnRsn;

    @Column(length = 64)
    private String hashVl;

    public static AccessReview start(AccessReviewType type, String name, String scope, String fromYmd, String toYmd,
                                     String starter, LocalDateTime at) {
        AccessReview review = new AccessReview();
        review.chckSeCd = type;
        review.chckSttsCd = AccessReviewStatus.DOING;
        review.chckNm = name;
        review.chckCrtrCn = scope;
        review.inqBgngYmd = fromYmd;
        review.inqEndYmd = toYmd;
        review.chckPicNm = starter;
        review.chckBgngDt = at;
        return review;
    }

    /** 담은 줄 수. 사본을 뜬 바로 뒤에 한 번 적는다. */
    public void copied(int targets) {
        this.trgtNocs = targets;
    }

    /** 완료. 확인값은 여기서 바뀐 값까지 담아야 하므로 부르는 쪽이 이 뒤에 계산해 {@link #seal} 한다. */
    public void complete(String opinion, String completer, LocalDateTime at) {
        this.chckSttsCd = AccessReviewStatus.DONE;
        this.snthsJgmtCn = opinion;
        this.chckPicNm = completer;
        this.chckCmptnDt = at;
    }

    public void seal(String hash) {
        this.hashVl = hash;
    }

    public void cancel(String reason, LocalDateTime at) {
        this.chckSttsCd = AccessReviewStatus.RTRCN;
        this.rtrcnRsn = reason;
        this.rtrcnDt = at;
    }

    public boolean open() {
        return chckSttsCd == AccessReviewStatus.DOING;
    }
}
