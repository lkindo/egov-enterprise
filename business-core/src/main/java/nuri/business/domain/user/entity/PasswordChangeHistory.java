package nuri.business.domain.user.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import org.hibernate.annotations.Immutable;

import java.time.LocalDateTime;
import java.util.Objects;

/**
 * 바뀌기 전 비밀번호 해시 한 건(V2_166). 최근 비밀번호 재사용 금지가 켜져 있을 때만 쌓고, 사용자마다 설정한 개수를 넘친 오래된 행은
 * 지운다. 고치지 않는 이력이라 감사 두 컬럼을 서비스가 직접 채운다.
 */
@Entity
@Immutable
@Table(name = "tb_pswd_chg_hstry")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class PasswordChangeHistory {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "pswd_chg_hstry_sn", nullable = false, updatable = false)
    private Long pswdChgHstrySn;

    /** 비밀번호 주인의 esntlId(tb_user_info PK). */
    @Column(name = "user_insd_idntfr", nullable = false, length = 20, updatable = false)
    private String userInsdIdntfr;

    /** 바뀌기 전 비밀번호의 단방향 해시. */
    @Column(name = "user_enpswd", nullable = false, length = 256, updatable = false)
    private String userEnpswd;

    @Column(name = "frst_rgtr_id", length = 20, updatable = false)
    private String frstRgtrId;

    @Column(name = "crt_dt", nullable = false, updatable = false)
    private LocalDateTime crtDt;

    public static PasswordChangeHistory create(String esntlId, String replacedHash, String frstRgtrId, LocalDateTime changedAt) {
        PasswordChangeHistory history = new PasswordChangeHistory();
        history.userInsdIdntfr = Objects.requireNonNull(esntlId);
        history.userEnpswd = Objects.requireNonNull(replacedHash);
        history.frstRgtrId = frstRgtrId;
        history.crtDt = Objects.requireNonNull(changedAt);
        return history;
    }
}
