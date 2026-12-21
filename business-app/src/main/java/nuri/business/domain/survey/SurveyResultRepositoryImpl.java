package nuri.business.domain.survey;

import jakarta.persistence.EntityManager;
import java.time.LocalDateTime;
import java.util.List;
import java.util.StringJoiner;
import lombok.RequiredArgsConstructor;
import org.hibernate.Session;
import org.hibernate.dialect.PostgreSQLDialect;
import org.hibernate.engine.spi.SessionFactoryImplementor;

@RequiredArgsConstructor
public class SurveyResultRepositoryImpl implements SurveyResultRepositoryCustom {

    private static final int BATCH_SIZE = 50;

    private final EntityManager entityManager;

    @Override
    public boolean isPostgreSqlDialect() {
        return entityManager.getEntityManagerFactory()
                .unwrap(SessionFactoryImplementor.class)
                .getJdbcServices()
                .getDialect() instanceof PostgreSQLDialect;
    }

    @Override
    public void saveSubmissionBatch(List<SurveyResult> rows, String submitter, LocalDateTime now) {
        Session session = entityManager.unwrap(Session.class);
        for (int offset = 0; offset < rows.size(); offset += BATCH_SIZE) {
            List<SurveyResult> batch = rows.subList(offset, Math.min(offset + BATCH_SIZE, rows.size()));
            StringJoiner values = new StringJoiner(", ");
            for (int i = 0; i < batch.size(); i++) {
                values.add("(:survey, :template%d, :question%d, :article%d, :answer%d, :name, :etc%d, :actor, :actor, :now, :now)"
                        .formatted(i, i, i, i, i));
            }
            var insert = session.createMutationQuery("""
                    insert into SurveyResult (srvySn, srvyTmpltSn, srvyQstnSn, srvyArtclSn, rspdntAnsCn,
                        rspnsNm, etcAnsCn, frstRgtrId, lastMdfrId, crtDt, mdfcnDt) values
                    """ + values);
            insert.setParameter("survey", batch.getFirst().getSrvySn());
            insert.setParameter("name", batch.getFirst().getRspnsNm());
            insert.setParameter("actor", submitter);
            insert.setParameter("now", now);
            for (int i = 0; i < batch.size(); i++) {
                SurveyResult row = batch.get(i);
                insert.setParameter("template" + i, row.getSrvyTmpltSn());
                insert.setParameter("question" + i, row.getSrvyQstnSn());
                insert.setParameter("article" + i, row.getSrvyArtclSn());
                insert.setParameter("answer" + i, row.getRspdntAnsCn());
                insert.setParameter("etc" + i, row.getEtcAnsCn());
            }
            if (insert.executeUpdate() != batch.size()) {
                throw new IllegalStateException("Incomplete survey submission");
            }
        }
    }
}
