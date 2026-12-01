package nuri.business.domain.log;

import jakarta.persistence.EntityManager;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Transactional
@DisplayName("개인정보 로그 리포지토리 테스트")
class PrivacyLogRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private PrivacyLogRepository privacyLogRepository;

    @Autowired
    private EntityManager entityManager;

    @Test
    @DisplayName("개인정보 로그 검색")
    void searchPrivacyLogs() {
        // given
        PrivacyLog log = PrivacyLog.builder()
                .dmndId("REQ_01")
                .inqDt(LocalDateTime.now())
                .inqInfo("Test Info")
                .dmndUserId("user01")
                .build();
        privacyLogRepository.save(log);
        entityManager.flush();
        entityManager.clear();

        // when
        Page<PrivacyLog> result = privacyLogRepository.searchPrivacyLogs("Test", null, null, PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
        assertThat(result.getContent().get(0).getInqInfo()).contains("Test");
    }

    @Test
    @DisplayName("날짜 범위 검색")
    void searchByDateRange() {
        // given
        LocalDateTime targetDate = LocalDateTime.of(2024, 4, 8, 10, 0);
        PrivacyLog log = PrivacyLog.builder()
                .dmndId("REQ_02")
                .inqDt(targetDate)
                .inqInfo("Date Test")
                .build();
        privacyLogRepository.save(log);
        entityManager.flush();
        entityManager.clear();

        // when
        Page<PrivacyLog> result = privacyLogRepository.searchPrivacyLogs(null, "2024-04-01", "2024-04-30", PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @DisplayName("만료 로그 벌크 삭제는 호출자 트랜잭션 없이도 자체 쓰기 트랜잭션으로 실행된다")
    void deleteOldLogsStartsItsOwnWriteTransaction() {
        privacyLogRepository.deleteAll();
        try {
            PrivacyLog expired = PrivacyLog.builder()
                    .dmndId("RETENTION_OLD")
                    .inqDt(LocalDateTime.now().minusMonths(13))
                    .inqInfo("expired")
                    .build();
            PrivacyLog current = PrivacyLog.builder()
                    .dmndId("RETENTION_CURRENT")
                    .inqDt(LocalDateTime.now())
                    .inqInfo("current")
                    .build();
            privacyLogRepository.save(expired);
            privacyLogRepository.save(current);

            privacyLogRepository.deleteOldLogs(12);

            assertThat(privacyLogRepository.findAll())
                    .extracting(PrivacyLog::getDmndId)
                    .containsExactly("RETENTION_CURRENT");
        } finally {
            privacyLogRepository.deleteAll();
        }
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @DisplayName("개인정보 로그 청크 삭제는 호출자 트랜잭션 없이도 오래된 순으로 묶음 상한만큼만 지운다")
    void deleteExpiredBatchStartsOwnTransactionAndRespectsBatchSize() {
        privacyLogRepository.deleteAll();
        try {
            LocalDateTime cutoff = LocalDateTime.now().minusMonths(12).truncatedTo(ChronoUnit.MICROS);
            PrivacyLog oldest = privacyLogRepository.save(PrivacyLog.builder()
                    .dmndId("CHUNK_1").inqDt(cutoff.minusDays(3)).inqInfo("1").build());
            PrivacyLog older = privacyLogRepository.save(PrivacyLog.builder()
                    .dmndId("CHUNK_2").inqDt(cutoff.minusDays(2)).inqInfo("2").build());
            PrivacyLog third = privacyLogRepository.save(PrivacyLog.builder()
                    .dmndId("CHUNK_3").inqDt(cutoff.minusSeconds(1)).inqInfo("3").build());
            PrivacyLog current = privacyLogRepository.save(PrivacyLog.builder()
                    .dmndId("CHUNK_CUR").inqDt(cutoff).inqInfo("current").build());

            assertThat(privacyLogRepository.deleteExpiredBatch(cutoff, 2)).isEqualTo(2);
            assertThat(privacyLogRepository.findById(oldest.getPrvcLogSn())).isEmpty();
            assertThat(privacyLogRepository.findById(older.getPrvcLogSn())).isEmpty();
            assertThat(privacyLogRepository.findById(third.getPrvcLogSn())).isPresent();
            assertThat(privacyLogRepository.findById(current.getPrvcLogSn())).isPresent();

            assertThat(privacyLogRepository.deleteExpiredBatch(cutoff, 2)).isEqualTo(1);
            assertThat(privacyLogRepository.findById(third.getPrvcLogSn())).isEmpty();
            assertThat(privacyLogRepository.findById(current.getPrvcLogSn())).isPresent();
            assertThat(privacyLogRepository.deleteExpiredBatch(cutoff, 2)).isZero();

            assertThatThrownBy(() -> privacyLogRepository.deleteExpiredBatch(null, 2))
                    .isInstanceOf(NullPointerException.class);
            assertThatThrownBy(() -> privacyLogRepository.deleteExpiredBatch(cutoff, 0))
                    .hasRootCauseInstanceOf(IllegalArgumentException.class);
        } finally {
            privacyLogRepository.deleteAll();
        }
    }
}
