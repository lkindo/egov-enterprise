package nuri.business.domain.auth.mfa;

public interface MfaCredentialRepositoryCustom {
    void refreshForUpdate(MfaCredential credential);
}
