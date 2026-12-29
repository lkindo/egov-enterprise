package nuri.business.domain.auth;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;

public class AccessReviewRepositoryImpl implements AccessReviewRepositoryCustom {

    private final EntityManager entityManager;

    public AccessReviewRepositoryImpl(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    @Override
    public void touch(AccessReview locked) {
        entityManager.lock(Objects.requireNonNull(locked, "locked"), LockModeType.PESSIMISTIC_FORCE_INCREMENT);
    }
}
