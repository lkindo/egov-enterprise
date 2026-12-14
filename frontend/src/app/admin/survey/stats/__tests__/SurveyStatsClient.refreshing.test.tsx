import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 여론조사 통계 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getPollList: vi.fn() }));

vi.mock('@/services/business/user/poll/PollUserService', () => ({
  pollUserService: { getPollList: mocks.getPollList },
}));
vi.mock('@/app/components/patterns/report-page', () => ({
  ReportPage: ({ filter, children }: React.PropsWithChildren<{ filter?: React.ReactNode }>) => <main>{filter}{children}</main>,
}));

const { default: SurveyStatsClient } = await import('../SurveyStatsClient');

const BUSY_TEXT = '여론조사별 응답 집계 불러오는 중…';
const pageOf = (page: number, pollNm: string) => ({
  list: [{
    pollSn: page,
    pollNm,
    pollBgngYmd: '20260101',
    pollEndYmd: '20261231',
    pollKndCd: '001',
    pollDsuseYn: 'N',
    pollArticles: [{ pollSn: page, pollArtclSn: 1, pollArtclNm: '찬성', pollIemCo: 3 }],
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

function renderStats({ staleTime }: { staleTime?: number } = {}) {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  const queries = client.getDefaultOptions().queries;
  client.setDefaultOptions({ queries: { ...queries, retry: false, ...(staleTime === undefined ? {} : { staleTime }) } });
  return render(
    <QueryClientProvider client={client}>
      <SurveyStatsClient />
    </QueryClientProvider>,
  );
}

const statsTable = () => screen.getByRole('table', { name: '여론조사별 응답 집계' });

describe('여론조사 통계 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<ReturnType<typeof pageOf>>();
    mocks.getPollList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 여론조사')) : nextPage.promise
    ));
    renderStats();
    expect(await screen.findByText('첫 쪽 여론조사')).toBeInTheDocument();
    expect(statsTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(statsTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 여론조사')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 여론조사'));
    expect(await screen.findByText('둘째 쪽 여론조사')).toBeInTheDocument();
    expect(statsTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });

  // 검색어는 `조회`/Enter 로 확정된다. 확정 뒤에 디바운스를 한 번 더 두면 2쪽에서 검색할 때 옛 검색어로 1쪽을 먼저 부른다 —
  // 1쪽 결과가 낡았으면(앱 기본 60초 뒤) 그 조회가 실제 요청이 된다. staleTime 0 으로 그 상태를 만든다.
  it('2쪽에서 검색하면 새 검색어의 1쪽만 한 번 부른다', async () => {
    const user = userEvent.setup();
    mocks.getPollList.mockImplementation(({ page }: { page: number }) => Promise.resolve(pageOf(page, `${page}쪽 여론조사`)));
    renderStats({ staleTime: 0 });
    expect(await screen.findByText('1쪽 여론조사')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(await screen.findByText('2쪽 여론조사')).toBeInTheDocument();
    const before = mocks.getPollList.mock.calls.length;

    await user.type(screen.getByLabelText('여론조사명'), '만족도');
    await user.click(screen.getByRole('button', { name: '조회' }));

    await waitFor(() => expect(mocks.getPollList).toHaveBeenCalledWith(expect.objectContaining({ page: 1, searchKeyword: '만족도' })));
    expect(mocks.getPollList.mock.calls.slice(before).map(([params]) => [params.page, params.searchKeyword]))
      .toEqual([[1, '만족도']]);
  });
});
