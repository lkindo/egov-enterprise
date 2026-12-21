package nuri.business.domain.auth.mfa;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;
import lombok.RequiredArgsConstructor;

@RequiredArgsConstructor
public class MfaCredentialRepositoryImpl implements MfaCredentialRepositoryCustom {

    private final EntityManager entityManager;

    @Override
    public void refreshForUpdate(MfaCredential credential) {
        entityManager.refresh(Objects.requireNonNull(credential), LockModeType.PESSIMISTIC_WRITE);
    }
}
