package nuri.business.domain.auth.sso;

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
 * 본인이 이은 통합로그인 계정(ADR-0086). 통합로그인은 언제나 이 짝으로만 사람을 정한다 — 이름이나 사번으로 맞추면 남의 계정으로 들어갈 수 있다.
 */
@Entity
@Table(name = "tb_user_otsd_idnt", uniqueConstraints = {
        @UniqueConstraint(name = "uk_tb_user_otsd_idnt_ispr_nm", columnNames = {"ispr_nm", "otsd_idnt_idntfr"}),
        @UniqueConstraint(name = "uk_tb_user_otsd_idnt_user_insd_idntfr", columnNames = {"user_insd_idntfr", "ispr_nm"})
})
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class UserExternalIdentity extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long userOtsdIdntSn;

    /** 이은 계정(esntlId). */
    @Column(length = 20, nullable = false, updatable = false)
    private String userInsdIdntfr;

    /** 발급자. 인증 서버를 바꾸면 앞의 짝은 쓰이지 않는다. */
    @Column(length = 100, nullable = false, updatable = false)
    private String isprNm;

    /** 인증 서버가 정한 그 사람의 식별자({@code sub}). 바뀌지 않고 다른 사람에게 다시 주어지지 않는다. */
    @Column(length = 256, nullable = false, updatable = false)
    private String otsdIdntIdntfr;

    @Column(nullable = false, updatable = false)
    private LocalDateTime lnkgDt;

    public static UserExternalIdentity link(String esntlId, String issuer, String subject, LocalDateTime at) {
        UserExternalIdentity identity = new UserExternalIdentity();
        identity.userInsdIdntfr = Objects.requireNonNull(esntlId);
        identity.isprNm = Objects.requireNonNull(issuer);
        identity.otsdIdntIdntfr = Objects.requireNonNull(subject);
        identity.lnkgDt = Objects.requireNonNull(at);
        return identity;
    }
}
