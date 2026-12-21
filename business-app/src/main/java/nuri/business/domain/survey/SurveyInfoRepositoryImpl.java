package nuri.business.domain.survey;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Objects;
import lombok.RequiredArgsConstructor;

@RequiredArgsConstructor
public class SurveyInfoRepositoryImpl implements SurveyInfoRepositoryCustom {

    private final EntityManager entityManager;

    @Override
    public void forceIncrementVersion(SurveyInfo survey) {
        entityManager.lock(Objects.requireNonNull(survey), LockModeType.PESSIMISTIC_FORCE_INCREMENT);
    }
}
