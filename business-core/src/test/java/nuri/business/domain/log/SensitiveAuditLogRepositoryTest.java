package nuri.business.domain.log;

import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Transactional
@DisplayName("민감 작업 감사 로그 리포지토리 테스트")
class SensitiveAuditLogRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private SensitiveAuditLogRepository sensitiveAuditLogRepository;

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @DisplayName("민감 작업 감사 청크 삭제는 호출자 트랜잭션 없이도 오래된 순으로 묶음 상한만큼만 지운다")
    void deleteExpiredBatchStartsOwnTransactionAndRespectsBatchSize() {
        sensitiveAuditLogRepository.deleteAll();
        try {
            LocalDateTime cutoff = LocalDateTime.now().minusMonths(24).truncatedTo(ChronoUnit.MICROS);
            SensitiveAuditLog oldest = sensitiveAuditLogRepository.save(SensitiveAuditLog.create(
                    "ADT_1", "ATTEMPTED", "OP_1", "{}", "SYSTEM", cutoff.minusDays(3)));
            SensitiveAuditLog older = sensitiveAuditLogRepository.save(SensitiveAuditLog.create(
                    "ADT_2", "ATTEMPTED", "OP_2", "{}", "SYSTEM", cutoff.minusDays(2)));
            SensitiveAuditLog third = sensitiveAuditLogRepository.save(SensitiveAuditLog.create(
                    "ADT_3", "ATTEMPTED", "OP_3", "{}", "SYSTEM", cutoff.minusSeconds(1)));
            SensitiveAuditLog boundary = sensitiveAuditLogRepository.save(SensitiveAuditLog.create(
                    "ADT_CUR", "ATTEMPTED", "OP_4", "{}", "SYSTEM", cutoff));

            assertThat(sensitiveAuditLogRepository.deleteExpiredBatch(cutoff, 2)).isEqualTo(2);
            assertThat(sensitiveAuditLogRepository.findById(oldest.getLogSn())).isEmpty();
            assertThat(sensitiveAuditLogRepository.findById(older.getLogSn())).isEmpty();
            assertThat(sensitiveAuditLogRepository.findById(third.getLogSn())).isPresent();
            assertThat(sensitiveAuditLogRepository.findById(boundary.getLogSn())).isPresent();

            assertThat(sensitiveAuditLogRepository.deleteExpiredBatch(cutoff, 2)).isEqualTo(1);
            assertThat(sensitiveAuditLogRepository.findById(third.getLogSn())).isEmpty();
            assertThat(sensitiveAuditLogRepository.findById(boundary.getLogSn())).isPresent();
            assertThat(sensitiveAuditLogRepository.deleteExpiredBatch(cutoff, 2)).isZero();

            assertThatThrownBy(() -> sensitiveAuditLogRepository.deleteExpiredBatch(null, 2))
                    .isInstanceOf(NullPointerException.class);
            assertThatThrownBy(() -> sensitiveAuditLogRepository.deleteExpiredBatch(cutoff, 0))
                    .hasRootCauseInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> sensitiveAuditLogRepository.deleteExpiredBatch(cutoff, 1_001))
                    .hasRootCauseInstanceOf(IllegalArgumentException.class);
        } finally {
            sensitiveAuditLogRepository.deleteAll();
        }
    }

    @Test
    @DisplayName("단계 조건과 adtDt+logSn 동률 보조 정렬이 실제 QueryDSL 조회에서 결정적으로 동작한다")
    void filtersByStageAndOrdersByAdtDtWithLogSnTieBreaker() {
        LocalDateTime sameTime = LocalDateTime.of(2026, 12, 1, 9, 0);
        SensitiveAuditLog first = sensitiveAuditLogRepository.save(SensitiveAuditLog.create(
                "ADT_STAGE_1", "PREPARED", "OP_STAGE", "{}", "actor1", sameTime));
        SensitiveAuditLog second = sensitiveAuditLogRepository.save(SensitiveAuditLog.create(
                "ADT_STAGE_2", "FAILED", "OP_STAGE", "{}", "actor1", sameTime));
        SensitiveAuditLog third = sensitiveAuditLogRepository.save(SensitiveAuditLog.create(
                "ADT_STAGE_3", "PREPARED", "OP_STAGE", "{}", "actor1", sameTime));
        sensitiveAuditLogRepository.flush();

        QSensitiveAuditLog log = QSensitiveAuditLog.sensitiveAuditLog;
        List<SensitiveAuditLog> failedOnly = sensitiveAuditLogRepository.findAll(
                log.jobNm.eq("OP_STAGE").and(log.prcsSttsNm.eq("FAILED")),
                PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "logSn"))).getContent();
        assertThat(failedOnly).extracting(SensitiveAuditLog::getLogSn).containsExactly(second.getLogSn());

        List<SensitiveAuditLog> ascOrdered = sensitiveAuditLogRepository.findAll(
                log.jobNm.eq("OP_STAGE"),
                PageRequest.of(0, 10, Sort.by(Sort.Order.asc("adtDt"), Sort.Order.asc("logSn")))).getContent();
        assertThat(ascOrdered).extracting(SensitiveAuditLog::getLogSn)
                .containsExactly(first.getLogSn(), second.getLogSn(), third.getLogSn());

        List<SensitiveAuditLog> descOrdered = sensitiveAuditLogRepository.findAll(
                log.jobNm.eq("OP_STAGE"),
                PageRequest.of(0, 10, Sort.by(Sort.Order.desc("adtDt"), Sort.Order.desc("logSn")))).getContent();
        assertThat(descOrdered).extracting(SensitiveAuditLog::getLogSn)
                .containsExactly(third.getLogSn(), second.getLogSn(), first.getLogSn());
    }
}
