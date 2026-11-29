package nuri.business.service.file;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.foundation.core.job.DurableJobRetentionCleanupHook;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * 로컬 파일 저장소({@code file.storage.type=local})에서 완료된 {@code FILE_DELETE} 작업이
 * 보존 기간 경과로 삭제되기 직전에 대응 {@code .done}·{@code .lock} 영수증을 회수하고,
 * 보존 기준 시각 이전의 미참조 고아 아티팩트({@code .done.tmp}·{@code .lock}·{@code .done})를 정리한다.
 */
@Slf4j
@Component
@ConditionalOnProperty(prefix = "file.storage", name = "type", havingValue = "local", matchIfMissing = true)
public class LocalFileDeletionReceiptCleaner implements DurableJobRetentionCleanupHook {

    private final LocalFileStorageService storage;
    private final DurableJobRepository durableJobRepository;
    private final ObjectMapper mapper;

    public LocalFileDeletionReceiptCleaner(
            LocalFileStorageService storage,
            DurableJobRepository durableJobRepository,
            ObjectMapper mapper) {
        this.storage = Objects.requireNonNull(storage, "storage");
        this.durableJobRepository = Objects.requireNonNull(durableJobRepository, "durableJobRepository");
        this.mapper = Objects.requireNonNull(mapper, "mapper");
    }

    @Override
    public boolean supports(String jobType) {
        return DurableJobRetentionCleanupHook.FILE_DELETE_TYPE.equals(jobType);
    }

    @Override
    public boolean cleanupBeforeRetentionDelete(DurableWork work) {
        Objects.requireNonNull(work, "work");
        FileDeletionIntent intent = parsePayload(work.payload());
        if (intent == null || !FileDeletionIntent.isRecognizedIdentity(intent.identity())) {
            return false;
        }
        return storage.purgeCompletedDeletionReceipt(work.key(), intent.identity());
    }

    @Override
    public int purgeExpiredOrphans(LocalDateTime cutoff) {
        return purgeExpiredOrphans(cutoff, () -> true);
    }

    @Override
    public int purgeExpiredOrphans(LocalDateTime cutoff, BooleanSupplier shouldContinue) {
        Objects.requireNonNull(cutoff, "cutoff");
        Objects.requireNonNull(shouldContinue, "shouldContinue");
        Predicate<UUID> isTrackedJob = intentId -> {
            try {
                String lower = intentId.toString();
                return durableJobRepository.existsByJobMngNoIn(List.of(lower, lower.toUpperCase(Locale.ROOT)));
            } catch (RuntimeException failure) {
                log.warn("Failed to check durable job reference during orphan cleanup (type={})",
                        failure.getClass().getSimpleName());
                return true;
            }
        };
        return storage.purgeExpiredOrphanArtifacts(ServiceTime.toInstant(cutoff), isTrackedJob, shouldContinue);
    }

    private FileDeletionIntent parsePayload(String rawPayload) {
        try {
            return mapper.readValue(rawPayload, FileDeletionIntent.class);
        } catch (RuntimeException failure) {
            log.warn("Could not parse FILE_DELETE payload during retention cleanup (type={})",
                    failure.getClass().getSimpleName());
            return null;
        }
    }
}
