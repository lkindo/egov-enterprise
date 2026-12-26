import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 스크랩 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getMyScraps: vi.fn() }));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['SCRAP_READ'], authorizationVersion: 'v1' } }),
}));
vi.mock('@/services/business/user/ScrapService', () => ({
  scrapService: { getMyScraps: mocks.getMyScraps },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/collaboration/scraps/selectScrapList',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { default: ScrapListClient } = await import('../selectScrapList/ScrapListClient');

const BUSY_TEXT = '스크랩 목록 불러오는 중…';
const pageOf = (scrapSn: number, scrapNm: string) => ({
  list: [{ scrapSn, scrapNm, scrapUrl: `https://example.test/${scrapSn}`, targetAvailable: null }],
  total: 25,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderList() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <ScrapListClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '스크랩 목록' });

describe('스크랩 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.clearAllMocks();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<ReturnType<typeof pageOf>>();
    mocks.getMyScraps.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 스크랩')) : nextPage.promise
    ));
    renderList();
    expect(await screen.findByText('첫 쪽 스크랩')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 스크랩')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 스크랩'));
    expect(await screen.findByText('둘째 쪽 스크랩')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });

  // 실패한 쪽을 다시 시도하면 직전 쪽 행이 자리표시로 돌아온다. 그 응답 전에 받아 둔 쪽으로 돌아가면 그 행은 정상 응답이다.
  it('실패한 쪽을 다시 시도하는 중에 받아 둔 쪽으로 돌아가면 불러오는 중이 남지 않는다', async () => {
    const user = userEvent.setup();
    const retried = deferred<ReturnType<typeof pageOf>>();
    let secondPageCalls = 0;
    mocks.getMyScraps.mockImplementation(({ page }: { page: number }) => {
      if (page === 1) return Promise.resolve(pageOf(1, '첫 쪽 스크랩'));
      secondPageCalls += 1;
      return secondPageCalls === 1 ? Promise.reject(new Error('둘째 쪽 조회 실패')) : retried.promise;
    });
    renderList();
    expect(await screen.findByText('첫 쪽 스크랩')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await user.click(await screen.findByRole('button', { name: /다시 시도/u }));
    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 스크랩')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '이전 페이지' }));

    await waitFor(() => expect(listTable()).not.toHaveAttribute('aria-busy'));
    expect(screen.getByText('첫 쪽 스크랩')).toBeInTheDocument();
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });

  // 오프라인이면 조회가 멈춘다(fetchStatus 'paused'). 직전 쪽 행은 남지만 받는 중이 아니므로 불러오는 중이라고 말하지 않는다.
  it('오프라인으로 다음 쪽 조회가 멈춰 있는 동안에는 불러오는 중이라고 말하지 않는다', async () => {
    const user = userEvent.setup();
    mocks.getMyScraps.mockImplementation(({ page }: { page: number }) => Promise.resolve(pageOf(page, `${page}쪽 스크랩`)));
    renderList();
    expect(await screen.findByText('1쪽 스크랩')).toBeInTheDocument();

    onlineManager.setOnline(false);
    try {
      await user.click(screen.getByRole('button', { name: '다음 페이지' }));

      // 쪽 번호는 넘어갔고(요약 줄 2 / 3) 조회는 나가지 않았다.
      await waitFor(() => expect(screen.getByRole('button', { name: '2 페이지', current: 'page' })).toBeInTheDocument());
      expect(mocks.getMyScraps).toHaveBeenCalledTimes(1);
      expect(screen.getByText('1쪽 스크랩')).toBeInTheDocument();
      expect(listTable()).not.toHaveAttribute('aria-busy');
      expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
