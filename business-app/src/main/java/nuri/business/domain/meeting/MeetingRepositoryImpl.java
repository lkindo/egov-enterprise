package nuri.business.domain.meeting;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;

public class MeetingRepositoryImpl implements MeetingRepositoryCustom {

    private final EntityManager entityManager;

    public MeetingRepositoryImpl(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    @Override
    public void touch(Meeting locked) {
        entityManager.lock(Objects.requireNonNull(locked, "locked"), LockModeType.PESSIMISTIC_FORCE_INCREMENT);
    }
}
