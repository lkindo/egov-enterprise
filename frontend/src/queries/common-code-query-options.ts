import { queryOptions } from '@tanstack/react-query';
import { commonCodeLookupService } from '@/services/foundation/code/CommonCodeLookupService';

/**
 * 업무 화면 선택 목록의 공통코드 조회 옵션. 화면은 `useQuery(commonCodeQueryOptions.activeCodes('COM075'))` 처럼 쓴다.
 *
 * <p>키는 관리 화면의 상세 코드 키(`commonCodeKeys`)와 나눈다 — 관리 조회는 사용 안 함 코드까지 싣고 이 조회는 사용 중인
 * 코드만 실으므로, 같은 키를 쓰면 한쪽 캐시가 다른 쪽 화면에 다른 목록을 보인다.
 *
 * <p>화면이 새 그룹을 읽으면 그 기능에 공통코드 사용처(백엔드 `CommonCodeUsageContributor`)를 함께 둔다 — 그래야 코드 관리
 * 화면이 그 그룹을 '이 제품이 읽음'으로 보이고, 이름·사용 여부를 고치기 전에 영향을 확인받는다.
 */
export const commonCodeQueryKeys = {
  all: ['common-codes', 'active'] as const,
  activeCodes: (codeGroupId: string) => [...commonCodeQueryKeys.all, codeGroupId] as const,
};

/** 코드는 관리자가 드물게 고치는 참조 데이터라 화면 사이를 오가는 동안 다시 읽지 않는다. */
const ACTIVE_CODES_STALE_MS = 5 * 60 * 1000;

export const commonCodeQueryOptions = {
  activeCodes: (codeGroupId: string) => queryOptions({
    queryKey: commonCodeQueryKeys.activeCodes(codeGroupId),
    queryFn: () => commonCodeLookupService.getActiveCodes(codeGroupId),
    staleTime: ACTIVE_CODES_STALE_MS,
  }),
};
