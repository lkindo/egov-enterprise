package nuri.business.domain.log;

import nuri.business.support.PersistenceTestSupport;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.transaction.annotation.Transactional;


import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Transactional
@DisplayName("웹 로그 리포지토리 테스트")
class WebLogRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private WebLogRepository webLogRepository;

    @Autowired
    private EntityManager entityManager;

    @Test
    @DisplayName("웹 로그 검색")
    void searchWebLogs() {
        // given
        WebLog log = WebLog.builder()
                .occrYmd("20240103")
                .url("/test/first")
                .dmndUserIpAddr("127.0.0.1")
                .build();
        webLogRepository.save(log);
        WebLog newerLog = WebLog.builder()
                .occrYmd("20240103")
                .url("/test/second")
                .dmndUserIpAddr("127.0.0.2")
                .build();
        webLogRepository.save(newerLog);

        Page<WebLog> result = webLogRepository.searchWebLogs("test", "2024-01-01", "2024-01-31", PageRequest.of(0, 10));
        assertThat(result.getContent()).extracting(WebLog::getWebLogSn)
                .containsExactly(newerLog.getWebLogSn(), log.getWebLogSn());

        /*
         * [2026-08-29] 화면은 'URL · IP' 로 두 축을 안내하고 표에 '요청자IP' 열을 함께 보여 주는데,
         * 종전 술어는 url 만 봤다. 관리자가 IP 를 붙여 넣으면 언제나 0건이라 "그 IP 의 접근 기록이
         * 없다" 로 잘못 읽힌다. 안내한 IP 축도 함께 검사한다.
         */
        assertThat(webLogRepository
                .searchWebLogs("127.0.0.2", "2024-01-01", "2024-01-31", PageRequest.of(0, 10)).getContent())
                .as("요청자IP 로 검색되지 않으면 화면 안내가 거짓이 된다")
                .extracting(WebLog::getWebLogSn)
                .containsExactly(newerLog.getWebLogSn());
    }

    @Test
    @DisplayName("웹 로그 삭제")
    void deleteOldLogs() {
        // given
        WebLog oldLog = WebLog.builder()
                .occrYmd("20200101")
                .build();
        webLogRepository.save(oldLog);
        entityManager.flush();
        Long oldLogSn = oldLog.getWebLogSn();
        assertThat(oldLogSn).isPositive();
        entityManager.clear();

        // when
        webLogRepository.deleteOldLogs(12);
        entityManager.flush();
        entityManager.clear();

        // then
        assertThat(webLogRepository.findById(oldLogSn)).isEmpty();
    }

    @Test
    @DisplayName("웹 로그 청크 삭제는 오래된 순으로 묶음 상한만큼만 지우고 잘못된 인자를 거부한다")
    void deleteExpiredBatchDeletesOldestUpToBatchSizeAndPreservesNewerRows() {
        WebLog oldest = webLogRepository.save(WebLog.builder().occrYmd("20200101").url("/oldest").build());
        WebLog older = webLogRepository.save(WebLog.builder().occrYmd("20200102").url("/older").build());
        WebLog middle = webLogRepository.save(WebLog.builder().occrYmd("20200103").url("/middle").build());
        WebLog boundary = webLogRepository.save(WebLog.builder().occrYmd("20210101").url("/boundary").build());
        entityManager.flush();
        entityManager.clear();

        assertThat(webLogRepository.deleteExpiredBatch("20210101", 2)).isEqualTo(2);
        assertThat(webLogRepository.findById(oldest.getWebLogSn())).isEmpty();
        assertThat(webLogRepository.findById(older.getWebLogSn())).isEmpty();
        assertThat(webLogRepository.findById(middle.getWebLogSn())).isPresent();
        assertThat(webLogRepository.findById(boundary.getWebLogSn())).isPresent();

        assertThat(webLogRepository.deleteExpiredBatch("20210101", 2)).isEqualTo(1);
        assertThat(webLogRepository.findById(middle.getWebLogSn())).isEmpty();
        assertThat(webLogRepository.findById(boundary.getWebLogSn())).isPresent();
        assertThat(webLogRepository.deleteExpiredBatch("20210101", 2)).isZero();

        assertThatThrownBy(() -> webLogRepository.deleteExpiredBatch("2021-01-01", 2))
                .hasRootCauseInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> webLogRepository.deleteExpiredBatch("20210101", 0))
                .hasRootCauseInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> webLogRepository.deleteExpiredBatch("20210101", 1_001))
                .hasRootCauseInstanceOf(IllegalArgumentException.class);
    }
}
