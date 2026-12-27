import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { Reward } from '@/services/foundation/operation/RewardAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 포상 기록 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 첫 쪽은 서버가 미리 채운 값(initialPage)이다.
 */
const mocks = vi.hoisted(() => ({ getRewardList: vi.fn() }));
const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  listener: undefined as (() => void) | undefined,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace, prefetch: vi.fn() }),
  usePathname: () => '/admin/operation/rewards',
  useSearchParams: () => nav.params,
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['REWARD_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/user-picker', () => ({ UserPicker: () => null }));
vi.mock('@/services/foundation/operation/RewardAdminService', () => ({
  rewardAdminService: { getRewardList: mocks.getRewardList },
}));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ filter, children }: React.PropsWithChildren<{ filter?: React.ReactNode }>) => <main>{filter}{children}</main>,
}));

const { default: RewardManageClient } = await import('../RewardManageClient');

const BUSY_TEXT = '포상 기록 목록 불러오는 중…';
const pageOf = (page: number, rwardNm: string): PageResponse<Reward> => ({
  list: [{ rwrdSn: page, rwardNm, rwardwnrId: 'USR_1', rwardCode: 'R01' }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderList(initialPage: PageResponse<Reward>) {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const view = render(
    <QueryClientProvider client={client}>
      <RewardManageClient initialPage={initialPage} />
    </QueryClientProvider>,
  );
  nav.listener = () => view.rerender(
    <QueryClientProvider client={client}>
      <RewardManageClient initialPage={initialPage} />
    </QueryClientProvider>,
  );
  return view;
}

const listTable = () => screen.getByRole('table', { name: '포상 기록 목록' });

describe('포상 기록 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    nav.params = new URLSearchParams();
    nav.listener = undefined;
    nav.replace.mockImplementation((url: string) => {
      const qs = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      nav.params = new URLSearchParams(qs);
      queueMicrotask(() => nav.listener?.());
    });
  });

  it('다음 쪽 응답을 기다리는 동안 서버가 미리 채운 첫 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<Reward>>();
    mocks.getRewardList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 포상')) : nextPage.promise
    ));
    renderList(pageOf(1, '첫 쪽 포상'));
    expect(await screen.findByText('첫 쪽 포상')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 포상')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 포상'));
    expect(await screen.findByText('둘째 쪽 포상')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });

  it('?page=3 에서 검색해도 낡은 3쪽을 새 검색어로 조회하지 않고, 1쪽 도달 후 2쪽 조회가 정상 동작하며 0건 시 복구 막대를 표시한다', async () => {
    const user = userEvent.setup();
    nav.params = new URLSearchParams('page=3');
    mocks.getRewardList.mockImplementation(({ name, page }: { name?: string; page: number }) => (
      name === '대상'
        ? Promise.resolve({ list: [], total: 0, page, size: 10, totalPage: 0 })
        : Promise.resolve(pageOf(page, '초기 포상'))
    ));
    renderList(pageOf(1, '초기 포상'));
    await waitFor(() => expect(mocks.getRewardList).toHaveBeenCalledWith(expect.objectContaining({ page: 3 })));
    mocks.getRewardList.mockClear();

    await user.type(screen.getByRole('textbox', { name: '포상 명칭' }), '대상');
    await user.click(screen.getByRole('button', { name: '조회' }));
    expect(mocks.getRewardList).not.toHaveBeenCalledWith(expect.objectContaining({ page: 3, name: '대상' }));
    await waitFor(() => expect(mocks.getRewardList).toHaveBeenCalledWith(expect.objectContaining({ page: 1, name: '대상' })));
    expect(await screen.findByTestId('empty-recovery-bar')).toBeInTheDocument();

    mocks.getRewardList.mockClear();
    nav.params = new URLSearchParams('page=2');
    nav.listener?.();
    await waitFor(() => expect(mocks.getRewardList).toHaveBeenCalledWith(expect.objectContaining({ page: 2, name: '대상' })));
  });
});
