import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 여론조사 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getPollList: vi.fn() }));

vi.mock('@/services/business/user/poll/PollUserService', () => ({
  getPollList: mocks.getPollList,
  createPoll: vi.fn(),
  pollUserService: { updatePoll: vi.fn() },
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['POLL_READ', 'SURVEY_READ_ALL'], authorizationVersion: 'survey-manage-refreshing-v1' } }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/survey/hub',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children, filter }: React.PropsWithChildren<{ filter?: React.ReactNode }>) => <main>{filter}{children}</main>,
}));

const { default: SurveyManageClient } = await import('../SurveyManageClient');

const BUSY_TEXT = '여론조사 목록 불러오는 중…';
const pageOf = (page: number, pollNm: string) => ({
  list: [{
    pollSn: page,
    pollNm,
    pollBgngYmd: '20260101',
    pollEndYmd: '20261231',
    pollKndCd: '001',
    pollDsuseYn: 'N',
    frstRgtrId: 'admin',
    crtDt: '2026-01-01T09:00:00',
  }],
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

function renderList() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <SurveyManageClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '여론조사 목록' });

describe('여론조사 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
  });

  it('한국 자정이 지나면 진행중 여론조사만 다시 조회한다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-31T14:59:59Z'));
      mocks.getPollList.mockResolvedValueOnce(pageOf(1, '전체 조사'))
        .mockResolvedValueOnce(pageOf(1, '마감 조사'))
        .mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 });
      renderList();
      await screen.findByText('전체 조사');
      fireEvent.click(screen.getByRole('button', { name: '진행중' }));
      await screen.findByText('마감 조사');
      vi.setSystemTime(new Date('2026-12-31T15:00:01Z'));
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(mocks.getPollList).toHaveBeenCalledTimes(3));
      expect(mocks.getPollList).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ACTIVE', kind: 'SATISFACTION' }));
      await waitFor(() => expect(screen.queryByText('마감 조사')).toBeNull());
    } finally {
      vi.useRealTimers();
      window.sessionStorage.clear();
    }
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<ReturnType<typeof pageOf>>();
    mocks.getPollList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 여론조사')) : nextPage.promise
    ));
    renderList();
    expect(await screen.findByText('첫 쪽 여론조사')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 여론조사')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 여론조사'));
    expect(await screen.findByText('둘째 쪽 여론조사')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
