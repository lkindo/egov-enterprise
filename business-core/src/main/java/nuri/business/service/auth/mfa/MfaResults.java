package nuri.business.service.auth.mfa;

import java.time.Instant;
import java.util.List;

/** 서비스 내부 결과. 비밀이 포함된 결과의 기본 toString 노출을 금지한다. */
public final class MfaResults {
    private MfaResults() {}
    public record Status(boolean enabled, boolean required, boolean available, long recoveryCodesRemaining,
            boolean siteEnabled) {}
    /** changedAt·changedBy 는 한 번도 바꾸지 않았으면 비어 있다. changedBy 는 로그인 ID 다. */
    public record SitePolicy(boolean enabled, boolean protectedRequired, boolean available, long enrolledAccounts,
            long requiredAccounts, long requiredNotEnrolled, Instant changedAt, String changedBy) {}
    public record Challenge(String stage, String token, Instant expiresAt) {
        @Override public String toString() { return "MfaChallenge[redacted]"; }
    }
    public record Enrollment(String secret, String otpauthUri, String challengeToken, Instant expiresAt) {
        @Override public String toString() { return "MfaEnrollment[redacted]"; }
    }
    public record Reauthentication(String reauthToken, Instant expiresAt) {
        @Override public String toString() { return "MfaReauthentication[redacted]"; }
    }
    public record Completion(String subject, String credentialVersion, Instant verifiedAt,
            List<String> recoveryCodes, Challenge nextChallenge, boolean oidc) {
        public Completion(String subject, String credentialVersion, Instant verifiedAt,
                List<String> recoveryCodes, Challenge nextChallenge) {
            this(subject, credentialVersion, verifiedAt, recoveryCodes, nextChallenge, false);
        }
        @Override public String toString() { return "MfaCompletion[redacted]"; }
    }
}
