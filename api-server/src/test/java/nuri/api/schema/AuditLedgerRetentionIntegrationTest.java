package nuri.api.schema;

import nuri.business.domain.log.PrivacyLogRepository;
import nuri.business.domain.log.SensitiveAuditLogRepository;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDateTime;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 감사 원장 보호(V2_132) 아래에서 실제 보존 정리 코드가 계속 돌고, 그 밖의 수정·삭제는 DB 가 거부하는지 실제 PostgreSQL 로 본다.
 *
 * <p>[왜 필요한가] 트리거가 DELETE 를 막으므로, 보존 정리 저장소가 삭제 선언을 같은 트랜잭션에서 하지 않으면 보존 기간이 지난 접근
 * 기록이 영영 지워지지 않는다(매일 04:00 정리가 조용히 실패한다). 반대로 그 선언이 다른 경로로 새면 보호가 사라진다. {@code LogRetentionScheduler}
 * 가 실제로 호출하는 청크 정리 메서드({@code PrivacyLogRepository#deleteExpiredBatch}·{@code SensitiveAuditLogRepository#deleteExpiredBatch})와
 * {@code SensitiveAuditLogRepository#deleteBefore} 로 만료 행은 지워지고 기간 안의 행은 남는지, 같은 행을 앱 계정의 임의 SQL 로는
 * 고치거나 지울 수 없는지 함께 고정한다.
 */
@Tag("schema-validation")
@SpringBootTest
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
@DisplayName("감사 원장 보존 정리와 수정·삭제 차단 (PostgreSQL)")
class AuditLedgerRetentionIntegrationTest {

    private static final int RETENTION_MONTHS = 24;

    @Autowired private JdbcTemplate jdbc;
    @Autowired private PrivacyLogRepository privacyLogs;
    @Autowired private SensitiveAuditLogRepository sensitiveAuditLogs;
    @Autowired private SensitiveAuditPort sensitiveAudit;
    @Autowired private PlatformTransactionManager transactionManager;

    private String suffix;

    @BeforeEach
    void seedExpiredAndCurrentRows() {
        suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        LocalDateTime expired = LocalDateTime.now().minusMonths(RETENTION_MONTHS + 6);
        LocalDateTime current = LocalDateTime.now().minusDays(1);
        jdbc.update("INSERT INTO tb_privacy_log (dmnd_id, inq_dt, dmnd_user_id) VALUES (?, ?, 'retention')", "RX" + suffix, expired);
        jdbc.update("INSERT INTO tb_privacy_log (dmnd_id, inq_dt, dmnd_user_id) VALUES (?, ?, 'retention')", "RC" + suffix, current);
        // 키는 원래 기본값과 같은 시퀀스로 명시한다. MySQL 에는 시퀀스 기본값이 없다(Hibernate 와 같은 표 흉내).
        String audit = "INSERT INTO tb_sys_adt_log (log_sn, dmnd_idntfr, prcs_stts_nm, job_nm, adt_cn, adt_dt, frst_rgtr_id, crt_dt)"
                + " VALUES (nextval('sq_sys_adt_log'), ?, 'ATTEMPTED', 'RETENTION_TEST', '{}', ?, 'SYSTEM', ?)";
        VendorTestSql.insertKey(jdbc, audit, "log_sn", "RX" + suffix, expired, expired);
        VendorTestSql.insertKey(jdbc, audit, "log_sn", "RC" + suffix, current, current);
    }

    @AfterEach
    void removeOwnRows() {
        AuditLedgerFixtures.delete(jdbc, "DELETE FROM tb_privacy_log WHERE dmnd_id IN (?, ?, ?, ?)",
                "RX" + suffix, "RX2" + suffix, "RC" + suffix, "OT" + suffix);
        AuditLedgerFixtures.delete(jdbc, "DELETE FROM tb_sys_adt_log WHERE dmnd_idntfr IN (?, ?, ?, ?, ?, ?)",
                "RX" + suffix, "RX2" + suffix, "RC" + suffix, "DN" + suffix, "RB" + suffix, "OR" + suffix);
    }

    @Test
    @DisplayName("앱 계정의 임의 수정·삭제는 거부된다")
    void adHocModificationIsRejected() {
        assertThatThrownBy(() -> jdbc.update("UPDATE tb_privacy_log SET inq_info = 'tampered' WHERE dmnd_id = ?", "RC" + suffix))
                .isInstanceOf(DataAccessException.class).rootCause().hasMessageContaining(VendorTestSql.appendOnlyRejection());
        assertThatThrownBy(() -> jdbc.update("DELETE FROM tb_privacy_log WHERE dmnd_id = ?", "RC" + suffix))
                .isInstanceOf(DataAccessException.class).rootCause().hasMessageContaining(VendorTestSql.appendOnlyRejection());
        assertThatThrownBy(() -> jdbc.update("UPDATE tb_sys_adt_log SET adt_cn = 'tampered' WHERE dmnd_idntfr = ?", "RC" + suffix))
                .isInstanceOf(DataAccessException.class).rootCause().hasMessageContaining(VendorTestSql.appendOnlyRejection());
        assertThatThrownBy(() -> jdbc.update("DELETE FROM tb_sys_adt_log WHERE dmnd_idntfr = ?", "RC" + suffix))
                .isInstanceOf(DataAccessException.class).rootCause().hasMessageContaining(VendorTestSql.appendOnlyRejection());
        assertThat(privacyRows("RC" + suffix)).isEqualTo(1);
        assertThat(auditRows("RC" + suffix)).isEqualTo(1);
    }

    @Test
    @DisplayName("보존 정리는 만료 행을 지우고 기간 안의 행은 남긴다 — 선언은 그 정리 트랜잭션 밖으로 새지 않는다")
    void retentionStillPurgesExpiredRows() {
        privacyLogs.deleteExpiredBatch(LocalDateTime.now().minusMonths(RETENTION_MONTHS),
                nuri.business.domain.log.LogRetentionBatch.MAX_BATCH_SIZE);
        int purged = sensitiveAuditLogs.deleteBefore(LocalDateTime.now().minusMonths(RETENTION_MONTHS));

        assertThat(privacyRows("RX" + suffix)).as("만료 접근 기록이 지워지지 않았다").isZero();
        assertThat(privacyRows("RC" + suffix)).as("기간 안의 접근 기록이 지워졌다").isEqualTo(1);
        assertThat(purged).as("만료 감사 행이 지워지지 않았다").isGreaterThanOrEqualTo(1);
        assertThat(auditRows("RX" + suffix)).isZero();
        assertThat(auditRows("RC" + suffix)).isEqualTo(1);

        assertThatThrownBy(() -> jdbc.update("DELETE FROM tb_privacy_log WHERE dmnd_id = ?", "RC" + suffix))
                .as("정리 트랜잭션의 삭제 선언이 연결 풀을 타고 다른 요청에 남았다")
                .isInstanceOf(DataAccessException.class).rootCause().hasMessageContaining(VendorTestSql.appendOnlyRejection());
    }

    @Test
    @DisplayName("청크 보존 정리는 묶음 상한만큼만 만료 행을 지우고 기간 안의 행과 트리거 차단을 유지한다")
    void chunkedRetentionPurgesWithinBatchLimitWithoutLeakingPermit() {
        LocalDateTime olderExpired = LocalDateTime.now().minusMonths(RETENTION_MONTHS + 12);
        jdbc.update("INSERT INTO tb_privacy_log (dmnd_id, inq_dt, dmnd_user_id) VALUES (?, ?, 'retention')",
                "RX2" + suffix, olderExpired);
        String audit = "INSERT INTO tb_sys_adt_log (log_sn, dmnd_idntfr, prcs_stts_nm, job_nm, adt_cn, adt_dt, frst_rgtr_id, crt_dt)"
                + " VALUES (nextval('sq_sys_adt_log'), ?, 'ATTEMPTED', 'RETENTION_TEST', '{}', ?, 'SYSTEM', ?)";
        VendorTestSql.insertKey(jdbc, audit, "log_sn", "RX2" + suffix, olderExpired, olderExpired);

        LocalDateTime cutoff = LocalDateTime.now().minusMonths(RETENTION_MONTHS);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_privacy_log WHERE inq_dt < ?", Long.class, cutoff))
                .as("청크 검증 전 만료 접근 기록은 RX·RX2 두 건만 있어야 한다").isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_sys_adt_log WHERE adt_dt < ?", Long.class, cutoff))
                .as("청크 검증 전 만료 감사 기록은 RX·RX2 두 건만 있어야 한다").isEqualTo(2L);

        assertThat(privacyLogs.deleteExpiredBatch(cutoff, 1)).isEqualTo(1);
        assertThat(privacyRows("RX2" + suffix) + privacyRows("RX" + suffix)).isEqualTo(1);
        assertThat(privacyRows("RC" + suffix)).isEqualTo(1);

        assertThat(privacyLogs.deleteExpiredBatch(cutoff, 1)).isEqualTo(1);
        assertThat(privacyRows("RX2" + suffix) + privacyRows("RX" + suffix)).isZero();
        assertThat(privacyRows("RC" + suffix)).isEqualTo(1);

        assertThat(sensitiveAuditLogs.deleteExpiredBatch(cutoff, 1)).isEqualTo(1);
        assertThat(auditRows("RX2" + suffix) + auditRows("RX" + suffix)).isEqualTo(1);
        assertThat(auditRows("RC" + suffix)).isEqualTo(1);

        assertThat(sensitiveAuditLogs.deleteExpiredBatch(cutoff, 1)).isEqualTo(1);
        assertThat(auditRows("RX2" + suffix) + auditRows("RX" + suffix)).isZero();
        assertThat(auditRows("RC" + suffix)).isEqualTo(1);

        assertThatThrownBy(() -> jdbc.update("DELETE FROM tb_privacy_log WHERE dmnd_id = ?", "RC" + suffix))
                .as("청크 정리 트랜잭션의 삭제 선언이 연결 풀에 남았다")
                .isInstanceOf(DataAccessException.class).rootCause().hasMessageContaining(VendorTestSql.appendOnlyRejection());
        assertThatThrownBy(() -> jdbc.update("DELETE FROM tb_sys_adt_log WHERE dmnd_idntfr = ?", "RC" + suffix))
                .as("청크 정리 트랜잭션의 삭제 선언이 연결 풀에 남았다")
                .isInstanceOf(DataAccessException.class).rootCause().hasMessageContaining(VendorTestSql.appendOnlyRejection());
    }

    @Test
    @DisplayName("recordDenied 는 ATTEMPTED·DENIED 두 행을 단일 트랜잭션으로 커밋하고 두 번째 행 실패 시 첫 행도 함께 롤백한다")
    void recordDeniedCommitsBothRowsAtomicallyAndRollsBackFirstRowWhenSecondFails() {
        String successId = "DN" + suffix;
        sensitiveAudit.recordDenied(new SensitiveAuditPort.Context(
                successId, "UserApiController#getPagedUserList", "ANONYMOUS", null, "127.0.0.1", "사용자 목록", null), 403);
        assertThat(auditRows(successId)).isEqualTo(2);

        // 두 번째 행(DENIED)만 uk_tb_sys_adt_log_request_stage 충돌을 일으키도록 미리 심는다.
        String rollbackId = "RB" + suffix;
        LocalDateTime now = LocalDateTime.now();
        String conflictingDenied = "INSERT INTO tb_sys_adt_log (log_sn, dmnd_idntfr, prcs_stts_nm, job_nm, adt_cn, adt_dt, frst_rgtr_id, crt_dt)"
                + " VALUES (nextval('sq_sys_adt_log'), ?, 'DENIED', 'RETENTION_TEST', '{}', ?, 'SYSTEM', ?)";
        VendorTestSql.insertKey(jdbc, conflictingDenied, "log_sn", rollbackId, now, now);

        assertThatThrownBy(() -> sensitiveAudit.recordDenied(new SensitiveAuditPort.Context(
                rollbackId, "UserApiController#getPagedUserList", "ANONYMOUS", null, "127.0.0.1", "사용자 목록", null), 403))
                .isInstanceOf(BusinessException.class);

        Long attemptedRows = jdbc.queryForObject(
                "SELECT count(*) FROM tb_sys_adt_log WHERE dmnd_idntfr = ? AND prcs_stts_nm = 'ATTEMPTED'",
                Long.class, rollbackId);
        assertThat(attemptedRows).as("두 번째 행 실패 시 첫 번째 ATTEMPTED 행도 롤백되어야 한다").isZero();
        assertThat(auditRows(rollbackId)).isEqualTo(1);
    }

    @Test
    @DisplayName("recordDenied 는 REQUIRES_NEW 로 실행되어 호출자의 외부 트랜잭션이 롤백돼도 두 행을 독립 커밋한다")
    void recordDeniedCommitsIndependentlyWhenOuterTransactionRollsBack() {
        String outerMarkerId = "OT" + suffix;
        String outerRollbackAuditId = "OR" + suffix;
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            jdbc.update("INSERT INTO tb_privacy_log (dmnd_id, inq_dt, dmnd_user_id) VALUES (?, ?, 'retention')",
                    outerMarkerId, LocalDateTime.now());
            sensitiveAudit.recordDenied(new SensitiveAuditPort.Context(
                    outerRollbackAuditId, "UserApiController#getPagedUserList", "ANONYMOUS", null, "127.0.0.1", "사용자 목록", null), 403);
            status.setRollbackOnly();
        });

        assertThat(privacyRows(outerMarkerId)).as("외부 트랜잭션의 접근 기록은 롤백되어야 한다").isZero();
        assertThat(auditRows(outerRollbackAuditId)).as("REQUIRES_NEW 로 커밋된 ATTEMPTED·DENIED 두 행은 남아야 한다").isEqualTo(2);
    }

    private long privacyRows(String dmndId) {
        Long rows = jdbc.queryForObject("SELECT count(*) FROM tb_privacy_log WHERE dmnd_id = ?", Long.class, dmndId);
        return rows == null ? 0 : rows;
    }

    private long auditRows(String requestId) {
        Long rows = jdbc.queryForObject("SELECT count(*) FROM tb_sys_adt_log WHERE dmnd_idntfr = ?", Long.class, requestId);
        return rows == null ? 0 : rows;
    }
}
