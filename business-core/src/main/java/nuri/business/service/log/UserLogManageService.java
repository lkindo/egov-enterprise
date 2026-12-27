package nuri.business.service.log;

import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.log.UserLogRepository;
import nuri.business.service.log.dto.UserLogDto;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.jspecify.annotations.NonNull;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사용자 활동 로그 조회 서비스.
 *
 * <p><b>조회 전용이다.</b> 적재는 활동 집계 지점이, 삭제는 보존기간 정책
 * ({@code LogRetentionScheduler})과 회원 탈퇴 정리({@code UserLogRepository.deleteByDmndUserIdIn})가
 * 담당한다 — 이 서비스는 그 경로를 침범하지 않는다.
 *
 * <p>검색은 {@code UserLogRepositoryImpl.searchUserLogs} 를 쓴다.
 * 그 술어는 <b>사용자명({@code User.userNm}) 조인 부분일치</b>라, 검색 대상이 로그 자신의 컬럼이
 * 아니라 연관 엔티티라는 점에 유의할 것(요청자 ID 로는 검색되지 않는다).
 */
@Service
@Transactional(readOnly = true)
public class UserLogManageService extends BaseAbstractService {

    private final UserLogRepository userLogRepository;

    public UserLogManageService(UserLogRepository userLogRepository) {
        this.userLogRepository = required(userLogRepository, "UserLogRepository 는 null 일 수 없습니다");
    }

    /**
     * 사용자 활동 로그 목록. 기간은 {@code BaseSearchDto} 의 {@code searchKeywordFrom}/{@code searchKeywordTo} 를 그대로 넘긴다
     * — 여기서 버리면 화면이 보낸 기간이 조용히 무시된다.
     */
    public Page<UserLogDto> selectUserLogList(@NonNull BaseSearchDto searchDto) {
        return selectUserLogList(searchDto, Sort.unsorted());
    }

    public Page<UserLogDto> selectUserLogList(@NonNull BaseSearchDto searchDto, @NonNull Sort sort) {
        // toPageable() 은 pageUnit 0 이하를 기본값 10 으로 수렴시켜, 잘못된 질의 파라미터 하나로 PageRequest 가 예외(500)를
        //   던지지 않게 한다.
        Pageable pageable = searchDto.toPageable(sort);
        return userLogRepository
                .searchUserLogs(searchDto.getSearchKeyword(),
                        searchDto.getSearchKeywordFrom(), searchDto.getSearchKeywordTo(), pageable)
                .map(UserLogDto::from);
    }
}
