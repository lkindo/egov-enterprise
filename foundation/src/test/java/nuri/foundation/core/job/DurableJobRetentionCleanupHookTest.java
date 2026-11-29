package nuri.foundation.core.job;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDateTime;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("DurableJobRetentionCleanupHook 기본 계약 테스트")
class DurableJobRetentionCleanupHookTest {

    @Test
    @DisplayName("기본 purgeExpiredOrphans 는 추가 정리 없이 0 을 돌려준다")
    void defaultPurgeExpiredOrphansReturnsZero() {
        DurableJobRetentionCleanupHook hook = new DurableJobRetentionCleanupHook() {
            @Override
            public boolean supports(String jobType) {
                return DurableJobRetentionCleanupHook.FILE_DELETE_TYPE.equals(jobType);
            }

            @Override
            public boolean cleanupBeforeRetentionDelete(DurableWork work) {
                return true;
            }
        };

        assertThat(hook.supports("FILE_DELETE")).isTrue();
        assertThat(hook.cleanupBeforeRetentionDelete(new DurableWork(UUID.randomUUID(), "FILE_DELETE", "{}"))).isTrue();
        assertThat(hook.purgeExpiredOrphans(LocalDateTime.of(2026, 11, 1, 0, 0))).isZero();
        assertThat(hook.purgeExpiredOrphans(LocalDateTime.of(2026, 11, 1, 0, 0), () -> true)).isZero();
        assertThat(hook.purgeExpiredOrphans(LocalDateTime.of(2026, 11, 1, 0, 0), () -> false)).isZero();
    }
}
