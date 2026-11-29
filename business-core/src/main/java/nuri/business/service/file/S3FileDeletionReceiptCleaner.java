package nuri.business.service.file;

import java.util.Objects;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.job.DurableJobRetentionCleanupHook;
import nuri.foundation.core.job.DurableWork;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * S3 호환 오브젝트 저장소({@code file.storage.type=s3}) 환경의 {@code FILE_DELETE} 보존 정리 훅.
 * S3 에서 기원한 식별자({@code ABSENT}·{@code etag:*})만 정리를 허용하며, 로컬 저장소 전환 이전에 남은
 * 로컬 식별자({@code <uuid>:<64-hex>}) 행은 로컬 영수증 누락 삭제를 막기 위해 fail-closed 로 보존한다.
 */
@Slf4j
@Component
@ConditionalOnProperty(prefix = "file.storage", name = "type", havingValue = "s3")
public class S3FileDeletionReceiptCleaner implements DurableJobRetentionCleanupHook {

    private final ObjectMapper mapper;

    public S3FileDeletionReceiptCleaner(ObjectMapper mapper) {
        this.mapper = Objects.requireNonNull(mapper, "mapper");
    }

    @Override
    public boolean supports(String jobType) {
        return DurableJobRetentionCleanupHook.FILE_DELETE_TYPE.equals(jobType);
    }

    @Override
    public boolean cleanupBeforeRetentionDelete(DurableWork work) {
        Objects.requireNonNull(work, "work");
        FileDeletionIntent intent;
        try {
            intent = mapper.readValue(work.payload(), FileDeletionIntent.class);
        } catch (RuntimeException failure) {
            log.warn("Could not parse FILE_DELETE payload during S3 retention check (type={})",
                    failure.getClass().getSimpleName());
            return false;
        }
        if (intent == null) {
            return false;
        }
        String identity = intent.identity();
        if (FileDeletionIntent.isAbsentIdentity(identity) || FileDeletionIntent.isS3Identity(identity)) {
            return true;
        }
        log.warn("Preserving FILE_DELETE row under S3 storage because deletion identity is not S3-originated (intent={})",
                work.key());
        return false;
    }
}
