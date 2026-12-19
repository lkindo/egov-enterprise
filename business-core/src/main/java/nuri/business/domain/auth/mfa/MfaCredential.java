package nuri.business.domain.auth.mfa;

import jakarta.persistence.*;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

@Entity
@Table(name = "tb_auth_otp_cert", uniqueConstraints =
        @UniqueConstraint(name = "uk_tb_auth_otp_cert_user_insd_idntfr", columnNames = "user_insd_idntfr"))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class MfaCredential extends BaseEntity {
    /** 등록을 시작한 적 없는 행의 버전. 등록 시작·해제·복구는 늘 새 UUID 로 바꾸므로 이 값으로 돌아오지 않는다. */
    private static final String UNENROLLED_VERSION = "UNENROLLED";

    @Id
    @GeneratedValue(strategy = GenerationType.SEQUENCE, generator = "mfaCredentialSequence")
    @SequenceGenerator(name = "mfaCredentialSequence", sequenceName = "sq_auth_otp_cert", allocationSize = 1)
    @Column(name = "otp_cert_sn")
    private Long id;
    @Column(name = "user_insd_idntfr", nullable = false, length = 20)
    private String subject;
    @Column(name = "otp_secret_encpt_cn", length = 4000)
    private String encryptedSecret;
    @Column(name = "cert_stts_cd", nullable = false, length = 10)
    private String state;
    @Column(name = "cert_ver_no", nullable = false, length = 50)
    private String credentialVersion;
    @Column(name = "otp_last_scs_sn")
    private Long lastAcceptedStep;
    @Column(name = "fail_nmtm", nullable = false, precision = 10, scale = 0)
    private BigDecimal failureCount;
    @Column(name = "lck_dt")
    private LocalDateTime lockedAt;
    @Column(name = "cert_dt")
    private LocalDateTime confirmedAt;

    public static MfaCredential create(String subject) {
        MfaCredential credential = new MfaCredential();
        credential.subject = subject;
        credential.state = "NONE";
        // 비밀번호 확인 전에 실패 횟수를 담으려고 만든 행이 기존 비밀번호 전용 세션을 끊지 않게 한다.
        credential.credentialVersion = UNENROLLED_VERSION;
        credential.failureCount = BigDecimal.ZERO;
        return credential;
    }

    /**
     * 세션 토큰이 묶이는 버전. 등록을 시작한 적 없는 행은 행이 없는 것과 같다(null). 해제한 NONE 행은 새 버전을
     * 가지므로 등록 때 폐기한 비밀번호 전용 세션이 해제 뒤에 되살아나지 않는다.
     */
    public String sessionVersion() { return UNENROLLED_VERSION.equals(credentialVersion) ? null : credentialVersion; }

    public boolean isActive() { return "ACTIVE".equals(state); }
    public boolean requiresEnrollment() { return "RECOVER".equals(state); }
    public int failures() { return failureCount.intValueExact(); }

    public void beginEnrollment(String encrypted, String version) {
        encryptedSecret = encrypted;
        credentialVersion = version;
        // 분실 복구의 재등록 의무는 새 비밀번호 로그인으로 없어지지 않는다.
        state = requiresEnrollment() ? "RECOVER" : "PENDING";
        lastAcceptedStep = null;
    }

    public void accept(long step, LocalDateTime now) {
        lastAcceptedStep = step;
        confirmedAt = now;
        clearFailures();
    }

    public void activate() { state = "ACTIVE"; }

    public void recordFailure(LocalDateTime now) {
        failureCount = BigDecimal.valueOf(Math.min(5, failures() + 1));
        if (failures() >= 5) lockedAt = now;
    }

    public void clearFailures() { failureCount = BigDecimal.ZERO; lockedAt = null; }

    /**
     * 시간이 지난 잠금만 푼다. 실패 횟수는 성공({@link #accept})이나 자격 교체({@link #revoke})로만 지운다 — 잠금이 풀릴 때마다
     * 지우면 비밀번호를 아는 사람이 15분마다 다섯 번씩 끝없이 대입할 수 있다. 횟수가 상한에 남아 있으므로 다음 실패 한 번에
     * 다시 잠긴다.
     */
    public void releaseExpiredLock() { lockedAt = null; }

    public void rotate(String version, String encrypted) {
        credentialVersion = version;
        encryptedSecret = encrypted;
    }

    public void revoke(boolean recoveryRequired) {
        state = recoveryRequired ? "RECOVER" : "NONE";
        credentialVersion = UUID.randomUUID().toString();
        encryptedSecret = null;
        lastAcceptedStep = null;
        confirmedAt = null;
        clearFailures();
    }

    /**
     * 세션 버전과 진행 중인 등록을 그대로 두고 재등록 의무만 남긴다. 버전을 바꾸면 이 표시를 남기는 로그인이 받는 세션까지
     * 끊기므로, 의무를 지금 집행하지 않는 동안에는 {@link #revoke(boolean)} 대신 이것을 쓴다.
     */
    public void requireEnrollment() { state = "RECOVER"; }
}
