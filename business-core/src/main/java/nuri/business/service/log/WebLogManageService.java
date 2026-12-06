package nuri.business.service.log;

import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.log.WebLogRepository;
import nuri.business.service.log.dto.WebLogDto;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.jspecify.annotations.NonNull;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 웹 로그 조회 서비스.
 *
 * <p><b>조회 전용이다.</b> 쓰기는 {@code WebAuditLogListener} 가 담당하고 삭제는
 * {@code LogRetentionScheduler}(보존기간 정책)가 담당한다 — 이 서비스는 그 경로를 침범하지 않는다.
 * 감사 로그를 관리자가 임의로 수정·삭제할 수 있으면 증적으로서의 가치가 사라지기 때문이다.
 */
@Service
@Transactional(readOnly = true)
public class WebLogManageService extends BaseAbstractService {

    private final WebLogRepository webLogRepository;

    public WebLogManageService(WebLogRepository webLogRepository) {
        this.webLogRepository = required(webLogRepository, "WebLogRepository 는 null 일 수 없습니다");
    }

    /**
     * 웹 로그 목록 조회. 검색 술어는 {@code WebLogRepositoryImpl.searchWebLogs}(URL 부분일치 + 발생일자 범위)이고, 기간은
     * {@code BaseSearchDto} 의 {@code searchKeywordFrom}/{@code searchKeywordTo} 를 그대로 넘긴다 — 여기서 버리면 화면이 보낸
     * 기간이 조용히 무시된다.
     */
    public Page<WebLogDto> selectWebLogList(@NonNull BaseSearchDto searchDto) {
        return selectWebLogList(searchDto, Sort.unsorted());
    }

    public Page<WebLogDto> selectWebLogList(@NonNull BaseSearchDto searchDto, @NonNull Sort sort) {
        Pageable pageable = searchDto.toPageable(sort);
        return webLogRepository
                .searchWebLogs(searchDto.getSearchKeyword(),
                        searchDto.getSearchKeywordFrom(), searchDto.getSearchKeywordTo(), pageable)
                .map(WebLogDto::from);
    }
}
