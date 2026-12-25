package nuri.business.domain.workrequest;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;

public class RequestDeskRepositoryImpl implements RequestDeskRepositoryCustom {

    private final EntityManager entityManager;

    public RequestDeskRepositoryImpl(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    @Override
    public void touch(RequestDesk locked) {
        entityManager.lock(Objects.requireNonNull(locked, "locked"), LockModeType.PESSIMISTIC_FORCE_INCREMENT);
    }
}
