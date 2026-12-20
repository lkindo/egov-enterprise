import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 사용자·조직 허브 — 부서 상세의 소속 인원.
 *
 * 앱 전역 조회 기본값은 키가 바뀌는 동안 직전 페이지 응답을 자리표시로 준다. 소속 인원의 키는 부서뿐이라, 그 기본값이 그대로 걸리면
 * 다른 부서를 고른 뒤 응답이 올 때까지 이전 부서의 인원 수·이름이 새 부서 상세에 보인다. 실제 기본값(createAppQueryClient)으로 확인한다.
 */
const mocks = vi.hoisted(() => ({ getUserList: vi.fn() }));

vi.mock('@/services/foundation/system/UserAdminService', () => ({
  userAdminService: { getUserList: mocks.getUserList, getUser: vi.fn() },
}));

const { useUserOrgSelection } = await import('../useUserOrgSelection');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const membersPage = (names: string[]) => ({
  list: names.map((userNm, index) => ({ userId: `USR_${index}`, userNm })),
  total: names.length,
  page: 1,
  size: 5,
  totalPage: 1,
});

function renderSelection(initialId: string) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const wrapper = ({ children }: React.PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(
    ({ deptId }: { deptId: string }) => useUserOrgSelection({
      activeTab: 'DEPTS',
      selectedItemId: deptId,
      users: [],
      departments: [],
      flattenedDepts: [],
    }),
    { wrapper, initialProps: { deptId: initialId } },
  );
}

describe('사용자·조직 허브 — 부서 상세의 소속 인원', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('다른 부서를 고르면 응답이 올 때까지 이전 부서의 인원을 새 부서의 것처럼 보이지 않는다', async () => {
    const secondDept = deferred<ReturnType<typeof membersPage>>();
    mocks.getUserList.mockImplementation(({ ognzId }: { ognzId: string }) => (
      ognzId === 'DEPT_A' ? Promise.resolve(membersPage(['김가람', '이나래'])) : secondDept.promise
    ));
    const { result, rerender } = renderSelection('DEPT_A');
    await waitFor(() => expect(result.current.deptMembersLabel).toBe('2명 — 김가람, 이나래'));

    rerender({ deptId: 'DEPT_B' });

    await waitFor(() => expect(mocks.getUserList).toHaveBeenCalledWith(expect.objectContaining({ ognzId: 'DEPT_B' })));
    expect(result.current.deptMembersLabel).toBe('불러오는 중');

    secondDept.resolve(membersPage(['박다온']));
    await waitFor(() => expect(result.current.deptMembersLabel).toBe('1명 — 박다온'));
  });
});
