package nuri.business.service.file;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

@DisplayName("LocalFileDeletionReceiptCleaner 단위 테스트")
class LocalFileDeletionReceiptCleanerTest {

    private final ObjectMapper mapper = JsonMapper.builder().build();

    @Test
    @DisplayName("FILE_DELETE 유형만 지원하고 payload 의 identity 를 storage 영수증 정리에 위임한다")
    void delegatesValidFileDeletePayloadToStorage() {
        LocalFileStorageService storage = mock(LocalFileStorageService.class);
        DurableJobRepository jobs = mock(DurableJobRepository.class);
        LocalFileDeletionReceiptCleaner cleaner = new LocalFileDeletionReceiptCleaner(storage, jobs, mapper);

        assertThat(cleaner.supports("FILE_DELETE")).isTrue();
        assertThat(cleaner.supports("NOTIFICATION_DELIVERY")).isFalse();

        UUID key = UUID.randomUUID();
        String identity = UUID.randomUUID() + ":" + "a".repeat(64);
        DurableWork validWork = new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", identity)));

        when(storage.purgeCompletedDeletionReceipt(key, identity)).thenReturn(true, false);
        when(storage.purgeCompletedDeletionReceipt(key, "ABSENT")).thenReturn(true);
        when(storage.purgeCompletedDeletionReceipt(key, "etag:\"abc\"")).thenReturn(true);

        assertThat(cleaner.cleanupBeforeRetentionDelete(validWork)).isTrue();
        assertThat(cleaner.cleanupBeforeRetentionDelete(validWork)).isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "ABSENT"))))).isTrue();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "etag:\"abc\"")))))
                .isTrue();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "s3ver:v1:etag:\"abc\"")))))
                .isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "etag:\"a b\"")))))
                .isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "etag:*")))))
                .isFalse();
        verify(storage, org.mockito.Mockito.times(2)).purgeCompletedDeletionReceipt(key, identity);
    }

    @Test
    @DisplayName("비었거나 깨진 payload·알 수 없는 identity 는 storage 를 부르지 않고 false 를 돌려 행을 보존한다")
    void malformedOrBlankIdentityPreservesRow() {
        LocalFileStorageService storage = mock(LocalFileStorageService.class);
        DurableJobRepository jobs = mock(DurableJobRepository.class);
        LocalFileDeletionReceiptCleaner cleaner = new LocalFileDeletionReceiptCleaner(storage, jobs, mapper);
        UUID key = UUID.randomUUID();

        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE", "{}"))).isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE", "null"))).isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE", "not-json"))).isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(
                new DurableWork(key, "FILE_DELETE", "{\"filename\":\"a\",\"targetPath\":\"b\",\"identity\":\" \"}")))
                .isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(
                new DurableWork(key, "FILE_DELETE", "{\"filename\":\"a\",\"targetPath\":\"b\",\"identity\":\"prep:hash\"}")))
                .isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(
                new DurableWork(key, "FILE_DELETE", "{\"filename\":\"a\",\"targetPath\":\"b\",\"identity\":\"etag:   \"}")))
                .isFalse();
        verifyNoInteractions(storage);
    }

    @Test
    @DisplayName("고아 정리는 대소문자 무관 DB 작업 추적 프레디킷과 shouldContinue 를 전달하고 조회 실패 시 fail-closed 한다")
    @SuppressWarnings("unchecked")
    void purgeExpiredOrphansBuildsFailClosedTrackerAndForwardsShouldContinue() {
        LocalFileStorageService storage = mock(LocalFileStorageService.class);
        DurableJobRepository jobs = mock(DurableJobRepository.class);
        LocalFileDeletionReceiptCleaner cleaner = new LocalFileDeletionReceiptCleaner(storage, jobs, mapper);

        LocalDateTime cutoff = LocalDateTime.of(2026, 10, 31, 5, 0);
        Instant expectedInstant = ServiceTime.toInstant(cutoff);
        UUID trackedJobId = UUID.randomUUID();
        UUID orphanJobId = UUID.randomUUID();
        UUID dbErrorJobId = UUID.randomUUID();

        when(jobs.existsByJobMngNoIn(List.of(trackedJobId.toString(), trackedJobId.toString().toUpperCase(Locale.ROOT))))
                .thenReturn(true);
        when(jobs.existsByJobMngNoIn(List.of(orphanJobId.toString(), orphanJobId.toString().toUpperCase(Locale.ROOT))))
                .thenReturn(false);
        when(jobs.existsByJobMngNoIn(List.of(dbErrorJobId.toString(), dbErrorJobId.toString().toUpperCase(Locale.ROOT))))
                .thenThrow(new IllegalStateException("db down"));
        when(storage.purgeExpiredOrphanArtifacts(eq(expectedInstant), any(), any())).thenReturn(3);

        BooleanSupplier customContinue = () -> false;
        assertThat(cleaner.purgeExpiredOrphans(cutoff, customContinue)).isEqualTo(3);
        ArgumentCaptor<Predicate<UUID>> jobTracker = ArgumentCaptor.forClass(Predicate.class);
        verify(storage).purgeExpiredOrphanArtifacts(eq(expectedInstant), jobTracker.capture(), eq(customContinue));
        assertThat(jobTracker.getValue().test(trackedJobId)).isTrue();
        assertThat(jobTracker.getValue().test(orphanJobId)).isFalse();
        assertThat(jobTracker.getValue().test(dbErrorJobId)).isTrue();

        assertThat(cleaner.purgeExpiredOrphans(cutoff)).isEqualTo(3);
        ArgumentCaptor<BooleanSupplier> defaultContinue = ArgumentCaptor.forClass(BooleanSupplier.class);
        verify(storage, org.mockito.Mockito.times(2))
                .purgeExpiredOrphanArtifacts(eq(expectedInstant), any(), defaultContinue.capture());
        assertThat(defaultContinue.getValue().getAsBoolean()).isTrue();
    }

    @Test
    @DisplayName("조건부 빈 등록: local 또는 미설정 시 활성, s3 면 비활성")
    void conditionalActivationMatchesStorageType(@TempDir java.nio.file.Path tempDir) {
        ApplicationContextRunner runner = new ApplicationContextRunner()
                .withUserConfiguration(ConditionTestConfig.class)
                .withPropertyValues("file.upload.path=" + tempDir);

        runner.run(ctx -> assertThat(ctx).hasSingleBean(LocalFileDeletionReceiptCleaner.class));

        runner.withPropertyValues("file.storage.type=local")
                .run(ctx -> assertThat(ctx).hasSingleBean(LocalFileDeletionReceiptCleaner.class));

        runner.withPropertyValues("file.storage.type=s3")
                .run(ctx -> assertThat(ctx).doesNotHaveBean(LocalFileDeletionReceiptCleaner.class));
    }

    @Configuration(proxyBeanMethods = false)
    @Import(LocalFileDeletionReceiptCleaner.class)
    static class ConditionTestConfig {
        @Bean
        LocalFileStorageService localFileStorageService(
                @org.springframework.beans.factory.annotation.Value("${file.upload.path}") String path) {
            return new LocalFileStorageService(path);
        }

        @Bean
        DurableJobRepository durableJobRepository() {
            return mock(DurableJobRepository.class);
        }

        @Bean
        ObjectMapper objectMapper() {
            return JsonMapper.builder().build();
        }
    }
}
