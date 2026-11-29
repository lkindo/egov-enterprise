package nuri.business.domain.system.job;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import nuri.business.support.PersistenceTestSupport;
import nuri.foundation.core.job.DurableWork;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.util.ReflectionTestUtils;

@DisplayName("DurableJobRepository 보존 정리 쿼리 테스트")
class DurableJobRepositoryRetentionTest extends PersistenceTestSupport {

    @Autowired
    private DurableJobRepository durableJobRepository;

    @Test
    @DisplayName("cutoff 이전 완료된 SUCCEEDED 만 잠금 키셋으로 고르고 FAILED·PENDING·RETRY·RUNNING·최근 SUCCEEDED 는 보존한다")
    void selectsAndDeletesOnlyExpiredSucceededJobs() {
        LocalDateTime now = LocalDateTime.of(2026, 11, 21, 4, 45);
        LocalDateTime cutoff = now.minusDays(30);

        DurableJob oldFirst = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "MAIL_DELIVERY", "{\"a\":1}"), now.minusDays(40));
        oldFirst.succeeded(cutoff.minusMinutes(2));

        DurableJob oldSameTimestampA = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "FILE_DELETE", "{\"a\":11}"), now.minusDays(40));
        oldSameTimestampA.succeeded(cutoff.minusMinutes(1));

        DurableJob oldSameTimestampB = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "FILE_DELETE", "{\"a\":12}"), now.minusDays(40));
        oldSameTimestampB.succeeded(cutoff.minusMinutes(1));

        DurableJob boundarySucceeded = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "MAIL_DELIVERY", "{\"a\":2}"), now.minusDays(30));
        boundarySucceeded.succeeded(cutoff);

        DurableJob recentSucceeded = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "MAIL_DELIVERY", "{\"a\":3}"), now.minusDays(5));
        recentSucceeded.succeeded(now.minusDays(5));

        DurableJob oldFailed = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "MAIL_DELIVERY", "{\"a\":4}"), now.minusDays(60));
        oldFailed.failed(cutoff.minusDays(5), 0);

        DurableJob oldPending = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "MAIL_DELIVERY", "{\"a\":5}"), now.minusDays(60));

        DurableJob oldRunning = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "MAIL_DELIVERY", "{\"a\":6}"), now.minusDays(60));
        ReflectionTestUtils.setField(oldRunning, "prcsSttsNm", "RUNNING");
        ReflectionTestUtils.setField(oldRunning, "jobCmptnDt", cutoff.minusDays(1));

        DurableJob oldRetry = DurableJob.pending(
                new DurableWork(UUID.randomUUID(), "MAIL_DELIVERY", "{\"a\":7}"), now.minusDays(60));
        ReflectionTestUtils.setField(oldRetry, "prcsSttsNm", "RETRY");
        ReflectionTestUtils.setField(oldRetry, "jobCmptnDt", cutoff.minusDays(1));

        durableJobRepository.saveAllAndFlush(List.of(
                oldFirst, oldSameTimestampA, oldSameTimestampB,
                boundarySucceeded, recentSucceeded, oldFailed, oldPending, oldRunning, oldRetry));

        assertThat(durableJobRepository.countSucceededCompletedBefore(cutoff)).isEqualTo(3L);
        assertThat(durableJobRepository.findSucceededJobSnsCompletedBefore(cutoff, PageRequest.of(1, 1)))
                .containsExactly(oldSameTimestampA.getJobSn());

        List<DurableJob> firstBatch = durableJobRepository.findFirstSucceededBatchCompletedBeforeForUpdate(
                cutoff, Limit.of(2));
        assertThat(firstBatch).extracting(DurableJob::getJobSn)
                .containsExactly(oldFirst.getJobSn(), oldSameTimestampA.getJobSn());

        List<DurableJob> secondBatch = durableJobRepository.findNextSucceededBatchCompletedBeforeForUpdate(
                cutoff,
                firstBatch.getLast().getJobSn(),
                Limit.of(2));
        assertThat(secondBatch).extracting(DurableJob::getJobSn)
                .containsExactly(oldSameTimestampB.getJobSn());

        assertThat(durableJobRepository.findFirstSucceededBatchCompletedBeforeUpToForUpdate(
                cutoff, oldSameTimestampA.getJobSn(), Limit.of(10)))
                .extracting(DurableJob::getJobSn)
                .containsExactly(oldFirst.getJobSn(), oldSameTimestampA.getJobSn());
        assertThat(durableJobRepository.findNextSucceededBatchCompletedBeforeUpToForUpdate(
                cutoff, oldFirst.getJobSn(), oldSameTimestampA.getJobSn(), Limit.of(10)))
                .extracting(DurableJob::getJobSn)
                .containsExactly(oldSameTimestampA.getJobSn());

        String failedKey = oldFailed.getJobMngNo();
        assertThat(durableJobRepository.existsByJobMngNoIn(List.of(failedKey.toLowerCase(), failedKey.toUpperCase())))
                .isTrue();
        String missingKey = UUID.randomUUID().toString();
        assertThat(durableJobRepository.existsByJobMngNoIn(List.of(missingKey.toLowerCase(), missingKey.toUpperCase())))
                .isFalse();

        int deleted = durableJobRepository.deleteSucceededByIdIn(
                List.of(oldFirst.getJobSn(), oldSameTimestampA.getJobSn(), oldSameTimestampB.getJobSn()));
        assertThat(deleted).isEqualTo(3);

        assertThat(durableJobRepository.findById(oldFirst.getJobSn())).isEmpty();
        assertThat(durableJobRepository.findById(boundarySucceeded.getJobSn())).isPresent();
        assertThat(durableJobRepository.findById(recentSucceeded.getJobSn())).isPresent();
        assertThat(durableJobRepository.findById(oldFailed.getJobSn())).isPresent();
        assertThat(durableJobRepository.findById(oldPending.getJobSn())).isPresent();
        assertThat(durableJobRepository.findById(oldRunning.getJobSn())).isPresent();
        assertThat(durableJobRepository.findById(oldRetry.getJobSn())).isPresent();
    }
}
