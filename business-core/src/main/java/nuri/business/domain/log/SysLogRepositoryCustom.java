package nuri.business.domain.log;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

public interface SysLogRepositoryCustom {
    Page<SysLog> searchSysLogs(String searchWrd, String searchBgnDe, String searchEndDe, Pageable pageable);

    /** 그 발생일자(yyyyMMdd)에 기록된 실패 요청(4xx·5xx 또는 오류 구분 표기 행) 수. */
    long countFailedByOcrnYmd(String ocrnYmd);

    int deleteExpiredBatch(String cutoffYmd, int batchSize);
}
