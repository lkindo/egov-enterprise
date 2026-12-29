package nuri.business.domain.auth;

import nuri.foundation.domain.common.BaseEntity;
import jakarta.persistence.*;
import lombok.*;
import org.jspecify.annotations.NonNull;
import java.io.Serializable;
import java.util.Objects;

@Entity
@Table(name = "tb_authrt_user_map")
@IdClass(UserAuthorityId.class)
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class UserAuthority extends BaseEntity implements Serializable {
    private static final long serialVersionUID = 1L;

    @Id
    @Column(name = "scrty_dcsn_trgt_id", length = 20)
    @NonNull
    private String scrtyDcsnTrgtId;

    @Id
    @Column(name = "authrt_cd", nullable = false, length = 20)
    @NonNull
    private String authrtId;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "scrty_dcsn_trgt_id", referencedColumnName = "esntl_id", insertable = false, updatable = false,
        foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
    private nuri.business.domain.user.entity.User user;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "authrt_cd", referencedColumnName = "authrt_cd", insertable = false, updatable = false,
        foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
    private Authority authority;

    @Column(length = 12)
    private String mbrTypeCd;

    /** 권한종료일자(yyyyMMdd). 이 날까지 유효하고 비면 끝나는 날이 없다. 쓰기는 권한 관리의 SQL 만 한다. */
    @Column(name = "authrt_end_ymd", length = 8, insertable = false, updatable = false)
    private String authrtEndYmd;

    private UserAuthority(@NonNull String scrtyDcsnTrgtId, @NonNull String authrtId, String mbrTypeCd) {
        this.scrtyDcsnTrgtId = scrtyDcsnTrgtId;
        this.authrtId = authrtId;
        this.mbrTypeCd = mbrTypeCd;
    }

    @Builder
    public static UserAuthority create(@NonNull String scrtyDcsnTrgtId, @NonNull String authrtId, String mbrTypeCd) {
        return new UserAuthority(scrtyDcsnTrgtId, authrtId, mbrTypeCd);
    }

    public void update(@NonNull String authrtId, String mbrTypeCd) {
        if (!this.authrtId.equals(Objects.requireNonNull(authrtId))) {
            throw new IllegalArgumentException("Membership keys are immutable; use an audited group assignment");
        }
        this.mbrTypeCd = mbrTypeCd;
    }
}
