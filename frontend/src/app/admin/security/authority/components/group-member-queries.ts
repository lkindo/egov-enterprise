import type { QueryClient } from '@tanstack/react-query';
import { authorizationKeys } from '@/queries/authorization-keys';
import { userOrgKeys } from '@/queries/user-org-keys';

/**
 * 구성원을 바꾼 뒤 다시 읽을 조회(2026-10-02, 관리 콘솔 UX 2단계 D6) — 그룹 구성원 목록, 사용자별 배정, 부서 명부, 유효권한
 * 제공 그룹, 변경 이력. 그룹 스냅샷·카탈로그는 다시 읽지 않는다 — 구성원 변경은 그룹 버전을 바꾸지 않으므로(S1) 열린 권한
 * 초안을 흔들 이유가 없다.
 */
const MEMBERSHIP_QUERY_KINDS = new Set(['group-members', 'membership', 'department-memberships', 'effective-groups', 'history']);

export async function invalidateMembershipQueries(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] === authorizationKeys.all[0] && MEMBERSHIP_QUERY_KINDS.has(String(query.queryKey[3])),
    }),
    invalidateUserDetails(queryClient),
  ]);
}

/** 권한 화면의 '새로 조회'·저장 뒤 다시 읽기 — 권한 조회 전체와 사용자 상세를 함께 무효화한다. */
export async function invalidateAuthorizationQueries(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: authorizationKeys.all }),
    invalidateUserDetails(queryClient),
  ]);
}

/**
 * 사용자 허브의 '권한 그룹' 칸은 사용자 상세 조회가 싣고, 그 키는 권한 키 밖에 있다 — 함께 무효화하지 않으면 허브로 돌아갈 때
 * 전역 staleTime 동안 바꾸기 전 그룹이 보인다. 열려 있지 않은 조회는 요청 없이 낡음 표시만 남고, 다시 열 때 한 번 읽는다.
 */
function invalidateUserDetails(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: userOrgKeys.userDetail.all });
}
