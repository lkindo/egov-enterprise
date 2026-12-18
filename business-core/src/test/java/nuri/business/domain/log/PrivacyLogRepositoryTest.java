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
    @DisplayName("검색어·기간 조건에 맞지 않는 개인정보 로그는 목록과 건수에서 빠지고, 기간의 첫날·끝날은 포함된다")
    void searchExcludesLogsOutsideKeywordAndPeriod() {
        // given — 조건에 맞는 행만 넣으면 조건을 통째로 무시하는 질의도 통과한다. 조건 밖 행을 함께 넣는다.
        String keyword = "PrivacyFilterKeyword";
        saveLog("FILTER_HIT_START", LocalDateTime.of(2024, 4, 1, 0, 0), keyword + " start");
        saveLog("FILTER_HIT_END", LocalDateTime.of(2024, 4, 30, 23, 59, 59), keyword + " end");
        saveLog("FILTER_BEFORE", LocalDateTime.of(2024, 3, 31, 23, 59, 59), keyword + " before");
        saveLog("FILTER_AFTER", LocalDateTime.of(2024, 5, 1, 0, 0), keyword + " after");
        saveLog("FILTER_OTHER_WORD", LocalDateTime.of(2024, 4, 15, 12, 0), "Unrelated inquiry");
        entityManager.flush();
        entityManager.clear();

        // when·then — 검색어와 기간을 함께 걸면 둘 다 맞는 행만 남는다.
        assertThat(privacyLogRepository.searchPrivacyLogs(keyword, "2024-04-01", "2024-04-30", PageRequest.of(0, 10)).getContent())
                .extracting(PrivacyLog::getDmndId)
                .containsExactlyInAnyOrder("FILTER_HIT_START", "FILTER_HIT_END");
        // 건수 질의는 목록과 따로 조건을 건다 — 쪽 크기를 1로 두어야 결과 수가 건수를 덮어쓰지 않는다.
        assertThat(privacyLogRepository.searchPrivacyLogs(keyword, "2024-04-01", "2024-04-30", PageRequest.of(0, 1)).getTotalElements())
                .isEqualTo(2);
        // 검색어만 걸면 기간 밖 행도 남고 다른 단어의 행은 빠진다.
        assertThat(privacyLogRepository.searchPrivacyLogs(keyword, null, null, PageRequest.of(0, 10)).getContent())
                .extracting(PrivacyLog::getDmndId)
                .containsExactlyInAnyOrder("FILTER_HIT_START", "FILTER_HIT_END", "FILTER_BEFORE", "FILTER_AFTER");
        // 기간만 걸면 다른 단어의 행도 남고 기간 밖 행은 빠진다(이 시험이 넣은 행만 본다).
        assertThat(privacyLogRepository.searchPrivacyLogs(null, "2024-04-01", "2024-04-30", PageRequest.of(0, 50)).getContent())
                .extracting(PrivacyLog::getDmndId)
                .filteredOn(id -> id.startsWith("FILTER_"))
                .containsExactlyInAnyOrder("FILTER_HIT_START", "FILTER_HIT_END", "FILTER_OTHER_WORD");
    }

    private void saveLog(String dmndId, LocalDateTime inqDt, String inqInfo) {
        privacyLogRepository.save(PrivacyLog.builder().dmndId(dmndId).inqDt(inqDt).inqInfo(inqInfo).build());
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
