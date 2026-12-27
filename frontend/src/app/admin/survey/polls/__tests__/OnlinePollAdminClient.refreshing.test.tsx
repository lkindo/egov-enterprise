import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 온라인 투표 목록 — 쪽 크기를 바꾸는 동안의 갱신 표시.
 *
 * 새 조회 조건의 응답이 올 때까지 목록 조회는 직전 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 이 화면의 쪽 번호는 URL 에 실려 가짜 라우터로는 바뀌지 않으므로, 화면 상태인 페이지당 건수를 바꾼다.
 */
const mocks = vi.hoisted(() => ({ getPollList: vi.fn(), replace: vi.fn(), query: '' }));

vi.mock('@/services/business/user/poll/PollUserService', () => ({
  pollUserService: { getPollList: mocks.getPollList, createPoll: vi.fn() },
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['POLL_READ', 'POLL_READ_ALL'], authorizationVersion: 'poll-refreshing-test-v1' } }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/survey/polls',
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { default: OnlinePollAdminClient } = await import('../OnlinePollAdminClient');

const BUSY_TEXT = '온라인 투표 목록 불러오는 중…';
const pageOf = (size: number, pollNm: string) => ({
  list: [{
    pollSn: size,
    pollNm,
    pollBgngYmd: '20260101',
    pollEndYmd: '20261231',
    pollKndCd: 'POLL01',
    pollDsuseYn: 'N',
    pollArticles: [{ pollSn: size, pollArtclSn: 1, pollArtclNm: '찬성', pollIemCo: 3 }],
  }],
  total: 25,
  page: 1,
  size,
  totalPage: Math.ceil(25 / size),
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
      <OnlinePollAdminClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '온라인 투표 목록' });

describe('온라인 투표 목록 — 쪽 크기를 바꾸는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
  });

  it('오프라인에서 처음 연 3쪽은 응답 전에 1쪽으로 돌아가지 않는다', async () => {
    mocks.query = 'page=3';
    mocks.getPollList.mockResolvedValueOnce({ ...pageOf(10, '세 번째 쪽'), page: 3 });
    onlineManager.setOnline(false);
    try {
      renderList();
      expect(mocks.getPollList).not.toHaveBeenCalled();
      expect(mocks.replace).not.toHaveBeenCalled();
      expect(screen.getByText(BUSY_TEXT)).toBeInTheDocument();
      onlineManager.setOnline(true);
      expect(await screen.findByText('세 번째 쪽')).toBeInTheDocument();
      expect(mocks.getPollList).toHaveBeenCalledWith(expect.objectContaining({ page: 3 }));
    } finally {
      mocks.query = '';
      onlineManager.setOnline(true);
    }
  });

  it('바꾼 쪽 크기의 응답을 기다리는 동안 직전 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const nextSize = deferred<ReturnType<typeof pageOf>>();
    mocks.getPollList.mockImplementation(({ size }: { size: number }) => (
      size === 10 ? Promise.resolve(pageOf(10, '10건씩 받은 투표')) : nextSize.promise
    ));
    renderList();
    expect(await screen.findByText('10건씩 받은 투표')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
    fireEvent.click(await screen.findByRole('option', { name: '20개씩' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('10건씩 받은 투표')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextSize.resolve(pageOf(20, '20건씩 받은 투표'));
    expect(await screen.findByText('20건씩 받은 투표')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
