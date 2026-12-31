import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  ReportPage: ({ filter, basis, summary, children }: React.PropsWithChildren<{ filter?: React.ReactNode; basis: React.ReactNode; summary?: React.ReactNode }>) =>
    <main>{filter}<p>{basis}</p><section aria-label="집계 요약">{summary}</section>{children}</main>,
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
    window.sessionStorage.clear();
  });

  it('한국 자정이 지나면 진행중 조사 목록과 응답 합계를 함께 갱신한다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-31T14:59:59Z'));
      mocks.getPollList.mockResolvedValueOnce(pageOf(1, '전체 조사'))
        .mockResolvedValueOnce(pageOf(1, '마감 조사'))
        .mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 });
      renderStats();
      await screen.findByText('전체 조사');
      fireEvent.click(screen.getByRole('button', { name: '진행중' }));
      await screen.findByText('마감 조사');
      expect(screen.getByRole('region', { name: '집계 요약' })).toHaveTextContent('응답 합계3건');
      vi.setSystemTime(new Date('2026-12-31T15:00:01Z'));
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(mocks.getPollList).toHaveBeenCalledTimes(3));
      expect(mocks.getPollList).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ACTIVE', kind: 'SATISFACTION' }));
      await waitFor(() => expect(screen.queryByText('마감 조사')).toBeNull());
      expect(screen.getByRole('region', { name: '집계 요약' })).toHaveTextContent('응답 합계0건');
    } finally {
      vi.useRealTimers();
      window.sessionStorage.clear();
    }
  });

  it.each([null, undefined])('숨긴 득표수(%s)가 있으면 행과 페이지 합계를 0이나 부분 합계로 표시하지 않는다', async (count) => {
    const page = pageOf(1, '공개 조사');
    const hidden = pageOf(2, '비공개 조사').list[0]!;
    mocks.getPollList.mockResolvedValue({
      ...page,
      list: [...page.list, {
        ...hidden,
        pollArticles: [...hidden.pollArticles, { pollArtclSn: 2, pollArtclNm: '반대', pollIemCo: count }],
      }],
    });
    renderStats();
    await screen.findByText('비공개 조사');
    expect(statsTable()).toHaveTextContent('집계 비공개');
    expect(screen.getByRole('region', { name: '집계 요약' })).toHaveTextContent('집계 비공개');
    expect(screen.getByRole('cell', { name: '3' })).toBeInTheDocument();
  });

  it('로딩과 조회 실패 때 통계와 집계 기준에 거짓 0건을 표시하지 않는다', async () => {
    mocks.getPollList.mockRejectedValueOnce(Object.assign(new Error('조회 거부'), { response: { status: 403 } }));
    renderStats();
    expect(screen.queryAllByText(/0건/)).toHaveLength(0);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryAllByText(/0건/)).toHaveLength(0);
  });

  it('성공한 빈 목록은 전체와 합계가 모두 0건이다', async () => {
    mocks.getPollList.mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 });
    renderStats();
    await screen.findByText(/등록된 여론조사 0건/);
    expect(screen.getByRole('region', { name: '집계 요약' })).toHaveTextContent('전체 여론조사0건현재 페이지 응답 합계0건');
  });

  it('실제 0표는 0건으로 합산한다', async () => {
    const page = pageOf(1, '응답 없는 조사');
    page.list[0]!.pollArticles[0]!.pollIemCo = 0;
    mocks.getPollList.mockResolvedValue(page);
    renderStats();
    await screen.findByText('응답 없는 조사');
    expect(screen.getByRole('cell', { name: '0' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '집계 요약' })).toHaveTextContent('응답 합계0건');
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

  it('상태 칩을 고르면 status 파라미터를 전달하고 건수 라벨을 조건에 맞는 여론조사로 바꾼다', async () => {
    const user = userEvent.setup();
    mocks.getPollList.mockResolvedValue({ list: [], total: 2, page: 1, size: 10, totalPage: 1 });
    renderStats();
    await screen.findByText(/등록된 여론조사 2건/);

    await user.click(screen.getByRole('button', { name: '중지' }));
    await waitFor(() => expect(mocks.getPollList).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, kind: 'SATISFACTION', status: 'SUSPENDED' }),
    ));
    expect(await screen.findByText(/조건에 맞는 여론조사 2건/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '집계 요약' })).toHaveTextContent('조건에 맞는 여론조사2건');
  });
});
