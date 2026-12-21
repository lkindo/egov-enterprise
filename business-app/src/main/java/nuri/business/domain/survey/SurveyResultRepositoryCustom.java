package nuri.business.domain.survey;

import java.time.LocalDateTime;
import java.util.List;

public interface SurveyResultRepositoryCustom {
    boolean isPostgreSqlDialect();

    void saveSubmissionBatch(List<SurveyResult> rows, String submitter, LocalDateTime now);
}
