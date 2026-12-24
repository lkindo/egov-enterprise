import React, { Suspense } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { PageResponse } from '@/types/foundation/system';
import type { UserManage } from '@/types/foundation/user';

/**
 * 사용자 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 쪽은 URL 에도 싣지만 화면 상태가 먼저 바뀌므로 가짜 라우터로도 조회 키가 바뀐다.
 */
const mocks = vi.hoisted(() => ({ getUserList: vi.fn(), getDeptTree: vi.fn() }));

vi.mock('@/services/foundation/system/UserAdminService', () => ({
  userAdminService: { getUserList: mocks.getUserList, getUser: vi.fn() },
}));
vi.mock('@/services/foundation/system/DeptAdminService', () => ({
  deptAdminService: { getDeptTree: mocks.getDeptTree },
}));
vi.mock('@/services/foundation/system/UserAbsenceAdminService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/foundation/system/UserAbsenceAdminService')>()),
  userAbsenceAdminService: { getAbsences: vi.fn(), getAbsence: vi.fn(), updateAbsence: vi.fn(), getAbsentToday: vi.fn() },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['USER_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/admin/user/manage',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children, toolbarActions }: React.PropsWithChildren<{ toolbarActions?: React.ReactNode }>) => <main>{toolbarActions}{children}</main>,
}));
vi.mock('@/components/admin/user/UserManageForm', () => ({ UserManageForm: () => null }));
vi.mock('@/components/admin/user/DepartmentForm', () => ({ DepartmentForm: () => null }));
vi.mock('@/components/admin/user/AdminPasswordResetForm', () => ({ AdminPasswordResetForm: () => null }));
vi.mock('@/app/actions/deptActions', () => ({ saveDeptHierarchyAction: vi.fn() }));
vi.mock('@/app/actions/userActions', () => ({
  bulkUpdateUserStatusAction: vi.fn(),
  bulkMoveUserDeptAction: vi.fn(),
  bulkDeleteUsersAction: vi.fn(),
  bulkUpdateUserRoleAction: vi.fn(),
}));

const { default: UserOrgHubClient } = await import('../UserOrgHubClient');

const BUSY_TEXT = '사용자 목록 불러오는 중…';
const pageOf = (page: number, userNm: string): PageResponse<UserManage> => ({
  list: [{ userId: `user${page}`, userNm, esntlId: `E-${page}`, userSttsCd: 'P', lckYn: 'N' }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function resolvedThenable<T>(value: T): Promise<T> {
  const thenable = Promise.resolve(value) as Promise<T> & { status?: string; value?: T };
  thenable.status = 'fulfilled';
  thenable.value = value;
  return thenable;
}

function renderHub(tab: 'USERS' | 'DEPTS' = 'USERS') {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <Suspense fallback={<div>loading</div>}>
        <UserOrgHubClient defaultTab={tab} usersPromise={resolvedThenable(null)} deptsPromise={resolvedThenable(null)} />
      </Suspense>
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '사용자 목록' });

describe('사용자 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDeptTree.mockResolvedValue([]);
  });

  it('부서 탭으로 바로 들어갈 때 꺼진 사용자 조회가 새로고침 표시를 붙잡지 않는다', async () => {
    const departments = deferred<never[]>();
    mocks.getDeptTree.mockReturnValueOnce(departments.promise);
    renderHub('DEPTS');
    const refreshIcon = () => within(screen.getByRole('button', { name: '새로고침' })).getByTestId('icon-refreshccw');
    await waitFor(() => expect(mocks.getDeptTree).toHaveBeenCalled());
    expect(refreshIcon()).toHaveClass('animate-spin');
    departments.resolve([]);
    await waitFor(() => expect(refreshIcon()).not.toHaveClass('animate-spin'));
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<UserManage>>();
    mocks.getUserList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 사용자')) : nextPage.promise
    ));
    renderHub();
    expect(await screen.findByText('첫 쪽 사용자')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 사용자')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 사용자'));
    expect(await screen.findByText('둘째 쪽 사용자')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
