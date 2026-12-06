package nuri.business.service.log;

import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.log.PrivacyLogRepository;
import nuri.business.service.log.dto.PrivacyLogDto;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.jspecify.annotations.NonNull;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 개인정보 조회 로그 열람 서비스.
 *
 * <p>개인정보 접근 기록은 컴플라이언스 증적이라 열람 경로가 있어야 한다 — <b>볼 수 없는 증적은 증적이 아니다</b>.
 *
 * <p><b>조회 전용이다.</b> 적재는 개인정보 접근 지점이, 삭제는 보존기간 정책
 * ({@code LogRetentionScheduler})이 담당한다 — 이 서비스는 그 경로를 침범하지 않는다.
 * 증적을 열람자가 지울 수 있으면 증적이 아니기 때문이다.
 *
 * <p>인가는 컨트롤러 operation binding 이 좁힌다 — {@code PRIVACY_READ}·{@code PRIVACY_EXPORT} 권한이 필요하고
 * {@code ROLE_SYSTEM} 은 강제 제외한다({@link nuri.business.service.log.dto.PrivacyLogDto} 참조).
 */
@Service
@Transactional(readOnly = true)
public class PrivacyLogManageService extends BaseAbstractService {

    private final PrivacyLogRepository privacyLogRepository;

    public PrivacyLogManageService(PrivacyLogRepository privacyLogRepository) {
        this.privacyLogRepository = required(privacyLogRepository, "PrivacyLogRepository 는 null 일 수 없습니다");
    }

    /**
     * 개인정보 조회 로그 목록. 검색 술어는 {@code PrivacyLogRepositoryImpl.searchPrivacyLogs}(조회정보 부분일치 + 조회일시 범위)이고,
     * 기간은 {@code BaseSearchDto} 의 {@code searchKeywordFrom}/{@code searchKeywordTo} 를 그대로 넘긴다 — 여기서 버리면 화면이
     * 보낸 기간이 조용히 무시된다.
     */
    public Page<PrivacyLogDto> selectPrivacyLogList(@NonNull BaseSearchDto searchDto) {
        return selectPrivacyLogList(searchDto, Sort.unsorted());
    }

    public Page<PrivacyLogDto> selectPrivacyLogList(@NonNull BaseSearchDto searchDto, @NonNull Sort sort) {
        Pageable pageable = searchDto.toPageable(sort);
        return privacyLogRepository
                .searchPrivacyLogs(searchDto.getSearchKeyword(),
                        searchDto.getSearchKeywordFrom(), searchDto.getSearchKeywordTo(), pageable)
                .map(PrivacyLogDto::from);
    }
}
