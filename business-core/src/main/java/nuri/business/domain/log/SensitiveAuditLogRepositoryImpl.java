package nuri.business.domain.log;

import jakarta.persistence.EntityManager;
import lombok.RequiredArgsConstructor;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;

@RequiredArgsConstructor
public class SensitiveAuditLogRepositoryImpl implements SensitiveAuditLogRepositoryCustom {

    private final EntityManager entityManager;
    private final nuri.foundation.core.persistence.VendorSqlDialect vendorSql;

    /** 삭제 선언과 삭제가 한 트랜잭션이어야 한다 — 선언은 트랜잭션 지역이다(AuditLedgerRetention). */
    @Override
    @Transactional
    public int deleteBefore(LocalDateTime cutoff) {
        AuditLedgerRetention.permitDeletionInCurrentTransaction(entityManager, vendorSql);
        return entityManager.createQuery("delete from SensitiveAuditLog a where a.adtDt < :cutoff")
                .setParameter("cutoff", Objects.requireNonNull(cutoff))
                .executeUpdate();
    }

    /**
     * V2_132 감사 원장 트리거 계약을 지키기 위해 삭제 대상이 있을 때만 현재 트랜잭션 지역 삭제 허가를 선언한다.
     */
    @Override
    @Transactional
    public int deleteExpiredBatch(LocalDateTime cutoff, int batchSize) {
        LocalDateTime validCutoff = LogRetentionBatch.requireCutoff(cutoff);
        int validBatchSize = LogRetentionBatch.requireBatchSize(batchSize);
        List<BigInteger> ids = entityManager.createQuery(
                        "SELECT a.logSn FROM SensitiveAuditLog a WHERE a.adtDt < :cutoff ORDER BY a.adtDt ASC",
                        BigInteger.class)
                .setParameter("cutoff", validCutoff)
                .setMaxResults(validBatchSize)
                .getResultList();
        if (ids.isEmpty()) {
            return 0;
        }
        AuditLedgerRetention.permitDeletionInCurrentTransaction(entityManager, vendorSql);
        int deleted = entityManager.createQuery(
                        "DELETE FROM SensitiveAuditLog a WHERE a.logSn IN :ids AND a.adtDt < :cutoff")
                .setParameter("ids", ids)
                .setParameter("cutoff", validCutoff)
                .executeUpdate();
        entityManager.clear();
        return deleted;
    }
}
