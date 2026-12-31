package nuri.business.service.file;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.file.FileDetailRepository;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.job.DurableJobRetentionCleanupHook;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkHandler;
import nuri.foundation.core.storage.FileStorageService;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
@RequiredArgsConstructor
public class FileDeletionWorkHandler implements DurableWorkHandler {
    static final String TYPE = DurableJobRetentionCleanupHook.FILE_DELETE_TYPE;
    private final FileStorageService storage;
    private final FileDetailRepository details;
    private final ObjectMapper mapper;

    @Override
    public String type() {
        return TYPE;
    }

    /** S3·디스크 일괄 삭제 지연 시 공용 4-워커 풀 중 최소 2개를 다른 작업 유형에 남겨 둔다. */
    @Override
    public int maximumConcurrentExecutions() {
        return 2;
    }

    /** 온라인 백업이 첨부를 담는 동안은 새 삭제를 집지 않는다. 작업은 시도 횟수를 쓰지 않고 대기열에 남는다. */
    @Override
    public boolean paused() {
        return storage.deletionsHeld();
    }

    @Override
    public void execute(DurableWork work) {
        FileDeletionIntent intent = mapper.readValue(work.payload(), FileDeletionIntent.class);
        if (details.existsByFileStrgPathAndStrgFileNm(intent.targetPath(), intent.filename())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE);
        }
        // 집은 뒤에 보류가 걸렸으면 지우지 않는다. 이 시도는 실패로 세지고 재시도 간격 뒤에 다시 온다. 백업은 보류를 건 뒤
        // RUNNING 인 삭제가 끝나기를 기다렸다가 DB 스냅숏을 뜬다 — 이 검사 전에 지나간 삭제는 그 대기에 걸린다.
        if (storage.deletionsHeld()) {
            throw new IllegalStateException("Attachment deletions are held by a running backup");
        }
        storage.deleteCaptured(work.key(), intent.filename(), intent.targetPath(), intent.identity());
    }
}
