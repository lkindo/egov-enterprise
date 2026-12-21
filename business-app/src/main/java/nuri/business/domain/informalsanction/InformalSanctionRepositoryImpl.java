package nuri.business.domain.informalsanction;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;
import lombok.RequiredArgsConstructor;

@RequiredArgsConstructor
public class InformalSanctionRepositoryImpl implements InformalSanctionRepositoryCustom {

    private final EntityManager entityManager;

    @Override
    public void forceIncrementVersion(InformalSanction sanction) {
        entityManager.lock(Objects.requireNonNull(sanction), LockModeType.PESSIMISTIC_FORCE_INCREMENT);
    }
}
