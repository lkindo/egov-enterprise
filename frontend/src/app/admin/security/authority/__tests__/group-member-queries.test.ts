import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { authorizationKeys } from '@/queries/authorization-keys';
import { userOrgKeys } from '@/queries/user-org-keys';
import { invalidateAuthorizationQueries, invalidateMembershipQueries } from '../components/group-member-queries';

function seeded() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
  const scope = authorizationKeys.scope('admin', 'v1');
  const keys = {
    userDetail: userOrgKeys.userDetail.detail('USER-A'),
    membership: [...scope, 'membership', 'USER-A'],
    group: [...scope, 'group', 'ROLE_STAFF'],
    userList: [...userOrgKeys.users.all, '', 1, 10],
  };
  for (const key of Object.values(keys)) client.setQueryData(key, { seeded: true });
  return { client, keys };
}

const invalidated = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated === true;

describe('권한 배정 뒤 다시 읽기', () => {
  it('구성원 변경은 사용자 상세를 낡음으로 표시해, 사용자 허브로 돌아가면 바뀐 권한 그룹을 다시 읽는다', async () => {
    const { client, keys } = seeded();
    await invalidateMembershipQueries(client);
    expect(invalidated(client, keys.userDetail)).toBe(true);
    expect(invalidated(client, keys.membership)).toBe(true);
    // 그룹 스냅샷은 구성원 변경으로 바뀌지 않는다 — 열린 권한 초안을 흔들지 않는다.
    expect(invalidated(client, keys.group)).toBe(false);
    expect(invalidated(client, keys.userList)).toBe(false);
  });

  it('사용자별·부서별 배정 저장 뒤 다시 읽기는 권한 조회 전체와 사용자 상세를 함께 낡음으로 표시한다', async () => {
    const { client, keys } = seeded();
    await invalidateAuthorizationQueries(client);
    expect(invalidated(client, keys.userDetail)).toBe(true);
    expect(invalidated(client, keys.membership)).toBe(true);
    expect(invalidated(client, keys.group)).toBe(true);
    expect(invalidated(client, keys.userList)).toBe(false);
  });
});
