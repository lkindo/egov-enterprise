package nuri.business.domain.auth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/**
 * 사이트 전체에 걸리는 인증 설정 한 항목. {@code MFA} 는 2단계 인증 사용 여부다.
 * 행은 처음 바꿀 때 만든다 — 행이 없으면 한 번도 바꾸지 않은 것이고 사용으로 본다(생성 키와 업무 코드를 나눈다).
 */
@Entity
@Table(name = "tb_auth_site_stng", uniqueConstraints = {
        @UniqueConstraint(name = "uk_tb_auth_site_stng_stng_cd", columnNames = "stng_cd")
})
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class AuthSiteSetting extends BaseEntity {

    public static final String MFA = "MFA";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long siteStngSn;

    @Column(length = 12, nullable = false)
    private String stngCd;

    @Column(length = 1, nullable = false)
    private String useYn;

    public static AuthSiteSetting create(String stngCd, boolean used) {
        AuthSiteSetting setting = new AuthSiteSetting();
        setting.stngCd = Objects.requireNonNull(stngCd);
        setting.use(used);
        return setting;
    }

    public boolean isUsed() {
        return "Y".equals(useYn);
    }

    public void use(boolean used) {
        this.useYn = used ? "Y" : "N";
    }
}
