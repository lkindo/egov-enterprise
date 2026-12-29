package nuri.business.domain.docbox;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;

public class DocumentBoxRepositoryImpl implements DocumentBoxRepositoryCustom {

    private final EntityManager entityManager;

    public DocumentBoxRepositoryImpl(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    @Override
    public void touch(DocumentBox locked) {
        entityManager.lock(Objects.requireNonNull(locked, "locked"), LockModeType.PESSIMISTIC_FORCE_INCREMENT);
    }
}
