package nuri.business.service.docbox;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.docbox.StoredDocument;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.Limit;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 휴지통에 둔 지 {@value StoredDocument#TRASH_DAYS}일이 지난 문서를 지운다. 문서 하나를 트랜잭션 하나로 지우고, 지울 때 휴지통에 있는지 다시 보므로 두 서버가
 * 겹쳐 돌아도 한 번만 지운다. 하나가 실패해도 나머지를 이어서 지우고 다음 실행이 다시 시도한다.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "nuri.document-box.trash.enabled", havingValue = "true")
public class DocumentTrashScheduler {

    static final String LOCK_NAME = "document-box-trash";
    static final int BATCH_SIZE = 100;

    private final StoredDocumentRepository documents;
    private final DocumentPurgeService purges;
    private final DistributedSchedulerLock schedulerLock;

    public DocumentTrashScheduler(StoredDocumentRepository documents, DocumentPurgeService purges, DistributedSchedulerLock schedulerLock) {
        this.documents = Objects.requireNonNull(documents, "documents");
        this.purges = Objects.requireNonNull(purges, "purges");
        this.schedulerLock = Objects.requireNonNull(schedulerLock, "schedulerLock");
    }

    @Scheduled(cron = "${nuri.document-box.trash.cron:0 30 3 * * *}", zone = "Asia/Seoul")
    public void emptyTrash() {
        schedulerLock.runExclusive(LOCK_NAME, lease -> empty(lease, ServiceTime.now().minusDays(StoredDocument.TRASH_DAYS)));
    }

    void empty(DistributedSchedulerLock.LockLease lease, LocalDateTime before) {
        int purged = 0;
        int failed = 0;
        long afterSn = 0;
        List<Long> expired;
        do {
            expired = documents.findExpired(before, afterSn, Limit.of(BATCH_SIZE));
            for (Long kpngDocSn : expired) {
                afterSn = kpngDocSn;
                if (!lease.isHeld()) {
                    log.warn("[document-box-trash] 분산 잠금을 잃어 중단 (지움 {}건)", purged);
                    return;
                }
                try {
                    purged += purges.purgeExpired(kpngDocSn, before) ? 1 : 0;
                } catch (RuntimeException failure) {
                    failed++;
                    log.warn("[document-box-trash] 문서를 지우지 못함 kpngDocSn={}", kpngDocSn, failure);
                }
            }
        } while (expired.size() == BATCH_SIZE);
        if (purged + failed > 0) {
            log.info("[document-box-trash] 기한이 지난 문서 {}건 지움, 실패 {}건", purged, failed);
        }
    }
}
