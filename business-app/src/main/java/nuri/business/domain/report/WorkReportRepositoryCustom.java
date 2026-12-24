package nuri.business.domain.report;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

public interface WorkReportRepositoryCustom {
    Page<WorkReport> searchWorkReports(String searchId, String searchCnd, String searchWrd, String searchSe,
            Pageable pageable);

    /** 보고 행을 잠그며 다시 읽는다. 기다리는 사이 지워졌으면 {@code ObjectRetrievalFailureException} 이다. */
    void refreshForUpdate(WorkReport target);

    /**
     * 받는 사람의 의견이 바뀌었을 때 보고의 버전을 올린다. 의견이 없는 줄 알고 읽은 버전으로 지우거나 고치면 409 가 된다. 보고의
     * 수정자와 수정일시는 바꾸지 않는다.
     */
    void advanceVersion(WorkReport locked);
}
