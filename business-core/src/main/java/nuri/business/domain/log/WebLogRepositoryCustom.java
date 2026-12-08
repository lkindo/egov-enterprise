package nuri.business.domain.log;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

public interface WebLogRepositoryCustom {
    Page<WebLog> searchWebLogs(String searchWrd, String searchBgnDe, String searchEndDe, Pageable pageable);

    int deleteExpiredBatch(String cutoffYmd, int batchSize);
}
