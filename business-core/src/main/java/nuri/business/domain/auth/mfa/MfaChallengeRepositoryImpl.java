package nuri.business.domain.auth.mfa;

import jakarta.persistence.EntityManager;
import java.util.Objects;
import lombok.RequiredArgsConstructor;

@RequiredArgsConstructor
public class MfaChallengeRepositoryImpl implements MfaChallengeRepositoryCustom {

    private final EntityManager entityManager;

    @Override
    public void refresh(MfaChallenge challenge) {
        entityManager.refresh(Objects.requireNonNull(challenge));
    }
}
