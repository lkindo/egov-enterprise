package nuri.business.domain.schedule;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;
import lombok.RequiredArgsConstructor;

@RequiredArgsConstructor
public class ScheduleRepositoryImpl implements ScheduleRepositoryCustom {

    private final EntityManager entityManager;

    @Override
    public void refreshForUpdate(Schedule target) {
        entityManager.refresh(Objects.requireNonNull(target, "target"), LockModeType.PESSIMISTIC_WRITE);
    }
}
