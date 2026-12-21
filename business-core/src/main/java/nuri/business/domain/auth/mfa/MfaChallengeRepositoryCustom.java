package nuri.business.domain.auth.mfa;

public interface MfaChallengeRepositoryCustom {
    void refresh(MfaChallenge challenge);
}
