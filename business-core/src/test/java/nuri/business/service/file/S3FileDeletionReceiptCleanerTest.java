package nuri.business.service.file;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import nuri.foundation.core.job.DurableWork;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

@DisplayName("S3FileDeletionReceiptCleaner 단위 테스트")
class S3FileDeletionReceiptCleanerTest {

    private final ObjectMapper mapper = JsonMapper.builder().build();

    @Test
    @DisplayName("FILE_DELETE 만 지원하며 S3 기원(ABSENT·etag:)만 허용하고 로컬 이력 식별자는 fail-closed 로 보존한다")
    void acceptsS3OriginAndPreservesLocalOriginOrMalformedPayloads() {
        S3FileDeletionReceiptCleaner cleaner = new S3FileDeletionReceiptCleaner(mapper);
        UUID key = UUID.randomUUID();

        assertThat(cleaner.supports("FILE_DELETE")).isTrue();
        assertThat(cleaner.supports("NOTIFICATION_DELIVERY")).isFalse();

        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "ABSENT"))))).isTrue();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "etag:\"abc123\"")))))
                .isTrue();

        // 로컬→S3 전환 후 남은 로컬 식별자(<uuid>:<64-hex>)는 로컬 영수증 유실을 막기 위해 보존(false).
        String localIdentity = UUID.randomUUID() + ":" + "a".repeat(64);
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", localIdentity)))))
                .isFalse();

        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", "etag:"))))).isFalse();
        for (String badS3 : java.util.List.of("etag:*", "etag:\"a b\"", "etag: \"abc\"", "etag:W/\"abc\"",
                "etag:\"\"", "etag:plain", "s3ver:v1:etag:\"abc123\"", "etag:\"a\"\r\nX-Inject: 1", "etag:   ")) {
            assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE",
                    mapper.writeValueAsString(new FileDeletionIntent("a.txt", "general/1", badS3))))).isFalse();
        }
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE", "{}"))).isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE", "null"))).isFalse();
        assertThat(cleaner.cleanupBeforeRetentionDelete(new DurableWork(key, "FILE_DELETE", "not-json"))).isFalse();
    }

    @Test
    @DisplayName("조건부 빈 등록: s3 일 때만 활성, 미설정·local 에서는 비활성")
    void conditionalActivationOnlyMatchesS3StorageType() {
        ApplicationContextRunner runner = new ApplicationContextRunner()
                .withUserConfiguration(ConditionTestConfig.class);

        runner.run(ctx -> assertThat(ctx).doesNotHaveBean(S3FileDeletionReceiptCleaner.class));

        runner.withPropertyValues("file.storage.type=local")
                .run(ctx -> assertThat(ctx).doesNotHaveBean(S3FileDeletionReceiptCleaner.class));

        runner.withPropertyValues("file.storage.type=s3")
                .run(ctx -> assertThat(ctx).hasSingleBean(S3FileDeletionReceiptCleaner.class));
    }

    @Configuration(proxyBeanMethods = false)
    @Import(S3FileDeletionReceiptCleaner.class)
    static class ConditionTestConfig {
        @Bean
        ObjectMapper objectMapper() {
            return JsonMapper.builder().build();
        }
    }
}
