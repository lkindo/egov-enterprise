import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 설문 조사 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 이 화면은 받는 중(isFetching)을
 * 표의 loading 으로 넘기므로, 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값
 * (createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getSurveys: vi.fn(), permissions: [] as string[] }));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'survey-test-v1' } }),
}));

vi.mock('@/services/foundation/survey/SurveyParticipationService', () => ({
  surveyParticipationService: { getSurveys: mocks.getSurveys },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/survey',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children, filter }: React.PropsWithChildren<{ filter?: React.ReactNode }>) => (
    <main>
      {filter}
      {children}
    </main>
  ),
}));

const { default: SurveyClient } = await import('../SurveyClient');

const BUSY_TEXT = '설문 조사 목록 불러오는 중…';
const pageOf = (page: number, srvyTtl: string, srvyEndYmd = '29991231') => ({
  list: [{
    srvySn: page,
    srvyTtl,
    srvyPrps: '만족도 조사',
    srvyWrtGdCn: '',
    srvyTrgt: '전 직원',
    srvyBgngYmd: '20000101',
    srvyEndYmd,
    srvyTmpltSn: 1,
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
      <SurveyClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '설문 조사 목록' });

describe('설문 조사 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    mocks.permissions = ['SURVEY_READ'];
  });

  it('백그라운드에서 종료일이 지나면 화면 복귀 시 목록의 상태를 갱신한다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-01T14:59:59Z'));
      mocks.getSurveys.mockResolvedValue(pageOf(1, '마감 설문', '20261001'));
      renderList();
      expect(await within(listTable()).findByText('진행중')).toBeVisible();
      vi.setSystemTime(new Date('2026-10-01T15:00:01Z'));
      fireEvent(document, new Event('visibilitychange'));
      expect(within(listTable()).getByText('종료')).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('한국 자정이 지나면 진행중 목록을 다시 조회해 마감 설문을 걷는다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-01T14:59:59Z'));
      mocks.getSurveys.mockResolvedValueOnce(pageOf(1, '전체 설문'))
        .mockResolvedValueOnce(pageOf(1, '마감 설문', '20261001'))
        .mockResolvedValue(pageOf(1, '새 설문'));
      renderList();
      await screen.findByText('전체 설문');
      fireEvent.click(screen.getByRole('button', { name: '진행중' }));
      await screen.findByText('마감 설문');
      vi.setSystemTime(new Date('2026-10-01T15:00:01Z'));
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(mocks.getSurveys).toHaveBeenCalledTimes(3));
      expect(mocks.getSurveys).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ACTIVE' }), expect.anything());
      expect(await screen.findByText('새 설문')).toBeVisible();
      expect(screen.queryByText('마감 설문')).toBeNull();
    } finally {
      vi.useRealTimers();
      window.sessionStorage.clear();
    }
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<ReturnType<typeof pageOf>>();
    mocks.getSurveys.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 설문')) : nextPage.promise
    ));
    renderList();
    expect(await screen.findByText('첫 쪽 설문')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 설문')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 설문'));
    expect(await screen.findByText('둘째 쪽 설문')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();

    const arrowButton = screen.getByRole('button', { name: '둘째 쪽 설문 상세 이동' });
    expect(arrowButton).toHaveAttribute('type', 'button');
    expect(arrowButton.querySelector('[data-testid="icon-arrowright"]')).toHaveAttribute('aria-hidden', 'true');
  });

  it('제목이 비어 있는 설문은 번호 기반 상세 이동 라벨을 사용한다', async () => {
    mocks.getSurveys.mockResolvedValue(pageOf(1, ''));
    renderList();

    expect(await screen.findByRole('button', { name: '1번 설문 상세 이동' })).toHaveAttribute('type', 'button');
  });

  it('상태 세그먼트와 미응답만 필터를 서버에 전달하고 작성 중 탭은 편집 권한자에게만 노출한다', async () => {
    const user = userEvent.setup();
    mocks.getSurveys.mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 });
    const view = renderList();

    expect(screen.queryByRole('button', { name: '작성 중' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '진행중' }));
    await waitFor(() => expect(mocks.getSurveys).toHaveBeenLastCalledWith(
      { page: 1, size: 10, status: 'ACTIVE' },
      expect.anything(),
    ));
    await user.click(screen.getByRole('button', { name: '미응답만' }));
    await waitFor(() => expect(mocks.getSurveys).toHaveBeenLastCalledWith(
      { page: 1, size: 10, status: 'ACTIVE', responded: false },
      expect.anything(),
    ));
    expect(await screen.findByTestId('empty-recovery-bar')).toBeInTheDocument();

    // 권한이 있는 편집자에게는 작성 중 탭이 보인다.
    view.unmount();
    window.sessionStorage.clear();
    mocks.permissions = ['SURVEY_READ', 'SURVEY_UPDATE_ALL'];
    const editorView = renderList();
    expect(screen.getByRole('button', { name: '작성 중' })).toBeInTheDocument();

    // 권한 회수 뒤 sessionStorage 에 DRAFT 가 남아 있어도 탭을 숨기고 DRAFT 를 서버에 보내지 않는다.
    editorView.unmount();
    window.sessionStorage.setItem(
      'egov.list-session.v1:survey-list',
      JSON.stringify({ keyword: '', status: 'DRAFT', unrespondedOnly: 0, pageSize: 10 }),
    );
    mocks.getSurveys.mockClear();
    mocks.permissions = ['SURVEY_READ'];
    renderList();
    expect(screen.queryByRole('button', { name: '작성 중' })).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.getSurveys).toHaveBeenCalledWith(
      { page: 1, size: 10 },
      expect.anything(),
    ));
  });
});
