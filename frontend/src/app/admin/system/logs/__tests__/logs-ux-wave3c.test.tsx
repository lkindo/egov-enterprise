import React, { Suspense } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginLog, PageResponse, PrivacyLog, SysLog, UserLog, WebLog } from '@/types/foundation/system';
import { clearTargetHandoff, handOffTarget, setHandoffOwner } from '@/lib/navigation/target-handoff';

const mocks = vi.hoisted(() => ({
  getSystemLogs: vi.fn(),
  getLoginLogs: vi.fn(),
  getUserLogs: vi.fn(),
  getWebLogs: vi.fn(),
  getPrivacyLogs: vi.fn(),
  page: 1,
  cat: 'SYS' as 'SYS' | 'LGN' | 'USR' | 'WEB',
  setPage: vi.fn(),
  setCat: vi.fn(),
}));

vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: {
    getSystemLogs: mocks.getSystemLogs,
    getLoginLogs: mocks.getLoginLogs,
    getUserLogs: mocks.getUserLogs,
    getWebLogs: mocks.getWebLogs,
    getPrivacyLogs: mocks.getPrivacyLogs,
  },
}));

vi.mock('@/app/admin/system/logs/use-log-url-state', () => ({
  usePageParam: () => [mocks.page, mocks.setPage],
  useTabParam: () => [mocks.cat, mocks.setCat],
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'admin',
      name: '관리자',
      groups: ['ROLE_ADMIN'],
      permissions: [
        'SYS_LOG_READ', 'SYS_LOG_EXPORT',
        'LOGIN_LOG_READ', 'LOGIN_LOG_EXPORT',
        'USER_LOG_READ', 'USER_LOG_EXPORT',
        'WEB_LOG_READ', 'WEB_LOG_EXPORT',
        'PRIVACY_READ', 'PRIVACY_EXPORT',
      ],
      authorizationVersion: 'v1',
    },
    loading: false,
  }),
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), success: vi.fn(), error: vi.fn(), removeToast: vi.fn() }),
}));

vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title, highlight, actions }: { title: string; highlight?: string; actions?: React.ReactNode }) => (
    <header>{title} {highlight}{actions}</header>
  ),
}));

vi.mock('@/app/components/layout/page-breadcrumb-slot', () => ({
  PageBreadcrumbSlot: () => null,
}));

import LogDashboardClient from '../LogDashboardClient';
import SystemLogsLoginClient from '../login/SystemLogsLoginClient';
import SystemLogsPrivacyClient from '../privacy/SystemLogsPrivacyClient';
import SystemLogsSystemClient from '../system/SystemLogsSystemClient';
import SystemLogsUserClient from '../user/SystemLogsUserClient';
import SystemLogsWebClient from '../web/SystemLogsWebClient';

function makePage<T>(list: T[], total = list.length): PageResponse<T> {
  return { list, total, page: mocks.page, size: 10, totalPage: Math.max(1, Math.ceil(total / 10)) };
}

function createClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
    },
  });
}

function renderWithClient(node: React.ReactNode) {
  const client = createClient();
  const rendered = render(
    <QueryClientProvider client={client}>
      {node}
    </QueryClientProvider>,
  );
  return {
    ...rendered,
    rerenderNode: (next: React.ReactNode) => rendered.rerender(
      <QueryClientProvider client={client}>
        {next}
      </QueryClientProvider>,
    ),
  };
}

const SYS_ROW: SysLog = { sysLogSn: 1, dmndId: 'SYS-1', srvcNm: 'SvcA', methodNm: 'm', prcsSeCd: 'ERR', rspnsCd: '500', errSeCd: 'SERVER', ocrnYmd: '20261220' };
const LOGIN_ROW: LoginLog = { lgnSn: 1, loginId: 'alice', loginIp: '127.0.0.1', loginMthd: 'WEB', errOccrrAt: 'N', creatDt: '2026-12-20T10:00:00' };
const USER_ROW: UserLog = { ocrnYmd: '20261220', dmndUserId: 'u1', userNm: '홍길동', srvcNm: 'SvcU', mthdNm: 'list', crtCnt: 1, mdfcnCnt: 0, inqCnt: 2, delCnt: 0, otptCnt: 0, errCnt: 0 };
const WEB_ROW: WebLog = { webLogSn: 1, url: '/api/v1/test', dmndUserId: 'w1', dmndUserIpAddr: '127.0.0.1', occrYmd: '20261220', prcsTm: 15 };
const PRV_ROW: PrivacyLog = { prvcLogSn: 1, dmndId: 'PRV-1', inqDt: '2026-12-20T10:00:00', srvcNm: 'SvcP', inqInfo: '대상정보', trprId: 's1', dmndUserId: 'p1', dmndUserIpAddr: '127.0.0.1' };

const initialSystemLogs = Promise.resolve({ ok: true as const, data: makePage([SYS_ROW], 25) });
function Dashboard() {
  return <Suspense><LogDashboardClient systemLogsPromise={initialSystemLogs} /></Suspense>;
}

const LOG_SCREENS = [
  { name: '통합 조회 로그인 탭', label: '로그인로그 검색어', method: 'getLoginLogs' as const, searchField: 'searchWrd' as const, Component: Dashboard, row: LOGIN_ROW, hasPageCsv: false },
  { name: '로그인 로그', label: '로그인 ID · 접속 IP', method: 'getLoginLogs' as const, searchField: 'searchWrd' as const, Component: SystemLogsLoginClient, row: LOGIN_ROW, hasPageCsv: true },
  { name: '개인정보 접근 로그', label: '조회 대상 정보', method: 'getPrivacyLogs' as const, searchField: 'searchKeyword' as const, Component: SystemLogsPrivacyClient, row: PRV_ROW, hasPageCsv: false },
  { name: '시스템 로그', label: '서비스 설명 · 요청ID', method: 'getSystemLogs' as const, searchField: 'searchWrd' as const, Component: SystemLogsSystemClient, row: SYS_ROW, hasPageCsv: true },
  { name: '사용자 로그', label: '요청자명', method: 'getUserLogs' as const, searchField: 'searchKeyword' as const, Component: SystemLogsUserClient, row: USER_ROW, hasPageCsv: false },
  { name: '웹 로그', label: 'URL · IP', method: 'getWebLogs' as const, searchField: 'searchKeyword' as const, Component: SystemLogsWebClient, row: WEB_ROW, hasPageCsv: false },
] as const;

describe('Wave 3-C 로그 6화면 UX·경합 회귀', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mocks.page = 1;
    mocks.cat = 'SYS';
    setHandoffOwner({ id: 'admin' });
    mocks.getSystemLogs.mockResolvedValue(makePage([SYS_ROW], 25));
    mocks.getLoginLogs.mockResolvedValue(makePage([LOGIN_ROW], 25));
    mocks.getUserLogs.mockResolvedValue(makePage([USER_ROW], 25));
    mocks.getWebLogs.mockResolvedValue(makePage([WEB_ROW], 25));
    mocks.getPrivacyLogs.mockResolvedValue(makePage([PRV_ROW], 25));
  });

  describe.each(LOG_SCREENS)('$name', ({ label, method, searchField, Component, row, hasPageCsv }) => {
    beforeEach(() => {
      if (Component === Dashboard) mocks.cat = 'LGN';
    });

    async function renderScreen() {
      let view!: ReturnType<typeof renderWithClient>;
      await act(async () => {
        view = renderWithClient(<Component />);
        if (Component === Dashboard) await initialSystemLogs;
      });
      return view;
    }

    it('clearable·미적용 초안 배너·Esc(IME 보호) 초기화를 제공한다', async () => {
      await renderScreen();
      const input = await screen.findByRole('textbox', { name: label });

      fireEvent.change(input, { target: { value: '초안값' } });
      expect(screen.getByRole('button', { name: '검색어 지우기' })).toBeInTheDocument();
      expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toHaveAttribute('role', 'status');

      fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
      expect(input).toHaveValue('초안값');

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(input).toHaveValue('');
    });

    it('0건일 때 개별 완화·조건 모두 지우기 복구 막대와 초점 복귀를 제공한다', async () => {
      mocks[method].mockImplementation(async (params: { searchKeyword?: string; searchWrd?: string }) =>
        (params.searchKeyword || params.searchWrd) ? makePage([]) : makePage([row]),
      );
      await renderScreen();
      const input = await screen.findByRole('textbox', { name: label });

      fireEvent.click(screen.getByRole('button', { name: '최근 1주' }));
      fireEvent.change(input, { target: { value: '없음' } });
      fireEvent.click(screen.getByRole('button', { name: '조회' }));

      const recovery = await screen.findByTestId('empty-recovery-bar');
      expect(within(recovery).getByRole('button', { name: '검색어 지우기' })).toBeInTheDocument();
      expect(within(recovery).getByRole('button', { name: '기간 필터 해제' })).toBeInTheDocument();
      fireEvent.click(within(recovery).getByRole('button', { name: '조건 모두 지우기' }));

      await waitFor(() => expect(input).toHaveValue(''));
      await waitFor(() => expect(input).toHaveFocus());
      expect(screen.getByRole('button', { name: '최근 1주' })).toHaveAttribute('aria-pressed', 'false');
      await waitFor(() => {
        const lastArgs = mocks[method].mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
        expect(lastArgs).toEqual(expect.objectContaining({ [searchField]: '' }));
        expect(lastArgs).not.toHaveProperty('searchKeywordFrom');
        expect(lastArgs).not.toHaveProperty('searchKeywordTo');
      });
    });

    it.each(['검색어 지우기', '기간 필터 해제'])('0건 복구에서 %s는 다른 조건을 보존한다', async (action) => {
      mocks[method].mockResolvedValue(makePage([]));
      await renderScreen();
      const input = await screen.findByRole('textbox', { name: label });
      const week = screen.getByRole('button', { name: '최근 1주' });
      fireEvent.click(week);
      fireEvent.change(input, { target: { value: '없음' } });
      fireEvent.click(screen.getByRole('button', { name: '조회' }));

      const recovery = await screen.findByTestId('empty-recovery-bar');
      fireEvent.click(within(recovery).getByRole('button', { name: action }));

      const keepPeriod = action === '검색어 지우기';
      await waitFor(() => expect(input).toHaveValue(keepPeriod ? '' : '없음'));
      expect(week).toHaveAttribute('aria-pressed', String(keepPeriod));
    });

    it('전체 건수가 0이 아닌 빈 페이지(예: 범위 밖 목록 응답)에서는 복구 막대를 띄우지 않는다', async () => {
      mocks.page = 1;
      mocks[method].mockResolvedValue({ list: [], total: 25, page: 1, size: 10, totalPage: 3 });
      await renderScreen();
      const input = await screen.findByRole('textbox', { name: label });
      fireEvent.change(input, { target: { value: '조건' } });
      fireEvent.click(screen.getByRole('button', { name: '조회' }));

      await screen.findByText('"조건"에 대한 검색 결과가 없습니다.');
      expect(screen.queryByTestId('empty-recovery-bar')).not.toBeInTheDocument();
    });

    it('2페이지에서 조건을 바꾸면 page=1 커밋 전까지 구 page=2 재조회와 내보내기를 멈춘다', async () => {
      mocks.page = 2;
      const view = await renderScreen();
      await waitFor(() => expect(mocks[method]).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
      mocks[method].mockClear();

      const input = screen.getByRole('textbox', { name: label });
      fireEvent.change(input, { target: { value: '새검색' } });
      fireEvent.click(screen.getByRole('button', { name: '조회' }));

      expect(mocks.setPage).toHaveBeenCalledWith(1);
      expect(mocks[method]).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeDisabled();
      if (hasPageCsv) {
        expect(screen.getByRole('button', { name: /현재 페이지 엑셀 내보내기/ })).toBeDisabled();
      }

      mocks.page = 1;
      view.rerenderNode(<Component />);
      await waitFor(() => expect(mocks[method]).toHaveBeenCalledWith(expect.objectContaining({ page: 1, [searchField]: '새검색' })));
      await waitFor(() => expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeEnabled());
    });

    it.each(['검색어 칩', '기간 칩', '초기화'])('2페이지에서 %s 사용 후 1페이지 이동까지 조회와 반출을 막는다', async (action) => {
      const view = await renderScreen();
      const input = await screen.findByRole('textbox', { name: label });
      fireEvent.click(screen.getByRole('button', { name: '최근 1주' }));
      fireEvent.change(input, { target: { value: '칩테스트' } });
      fireEvent.click(screen.getByRole('button', { name: '조회' }));

      if (action !== '초기화') {
        const details = input.closest('details');
        expect(details).not.toBeNull();
        details!.open = false;
        fireEvent(details!, new Event('toggle'));
      }

      mocks.page = 2;
      view.rerenderNode(<Component />);
      const download = screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' });
      await waitFor(() => expect(download).toBeEnabled());
      const request = mocks[method].mock.calls.at(-1)?.[0];
      expect(request).toMatchObject({
        page: 2, [searchField]: '칩테스트', searchKeywordFrom: expect.any(String), searchKeywordTo: expect.any(String),
      });
      mocks[method].mockClear();
      mocks.setPage.mockClear();

      const clearKeyword = action !== '기간 칩';
      const name = action === '초기화' ? '초기화' : clearKeyword ? '검색어: 칩테스트 해제' : /^기간: .* 해제$/;
      fireEvent.click(await screen.findByRole('button', { name }));
      await waitFor(() => expect(input).toHaveValue(clearKeyword ? '' : '칩테스트'));
      expect(mocks.setPage).toHaveBeenCalledWith(1);
      expect(mocks[method]).not.toHaveBeenCalled();
      expect(download).toBeDisabled();

      mocks.page = 1;
      view.rerenderNode(<Component />);
      const expected = { ...request, page: 1 };
      if (clearKeyword) {
        expected[searchField] = '';
        if (Component === Dashboard) expected.searchKeyword = '';
      }
      if (action !== '검색어 칩') {
        delete expected.searchKeywordFrom;
        delete expected.searchKeywordTo;
      }
      await waitFor(() => expect(mocks[method]).toHaveBeenCalledWith(expected));
      await waitFor(() => expect(download).toBeEnabled());
    });
  });

  it('로그인 로그 인계 검색어는 조건 칩으로 표시되고 해제 시 인계를 지운다', async () => {
    handOffTarget('login-log-user', { id: 'U1', loginId: 'alice', name: '앨리스' });
    try {
      renderWithClient(<SystemLogsLoginClient />);
      const input = await screen.findByRole('textbox', { name: '로그인 ID · 접속 IP' });
      expect(input).toHaveValue('alice');

      const details = input.closest('details');
      details!.open = false;
      fireEvent(details!, new Event('toggle'));
      fireEvent.click(await screen.findByRole('button', { name: '검색어: alice 해제' }));
      await waitFor(() => expect(input).toHaveValue(''));
      expect(window.sessionStorage.getItem('egov.target-handoff.v1:login-log-user')).toBeNull();
    } finally {
      clearTargetHandoff('login-log-user');
    }
  });

  it('사용자 로그는 발생일자 서버 정렬 요청을 sortBy/sortDir로 전달한다', async () => {
    renderWithClient(<SystemLogsUserClient />);
    await screen.findByText('홍길동');
    mocks.getUserLogs.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /발생일자/ }));
    await waitFor(() => expect(mocks.getUserLogs).toHaveBeenCalledWith(expect.objectContaining({
      sortBy: 'ocrnYmd',
      sortDir: 'asc',
    })));
  });

  it('로그 통합 조회는 카테고리 탭을 navigation 슬롯에 두고 전환 시 검색어 유지·대기 잠금·쪽 이동 해제(N1)를 보장한다', async () => {
    const initial = Promise.resolve({ ok: true as const, data: makePage([SYS_ROW], 25) });
    mocks.page = 2;
    const tree = () => (
      <Suspense fallback={<div>loading</div>}>
        <LogDashboardClient systemLogsPromise={initial} />
      </Suspense>
    );
    let view!: ReturnType<typeof renderWithClient>;
    await act(async () => {
      view = renderWithClient(tree());
      await initial;
    });

    const tablist = screen.getByRole('tablist', { name: '로그 카테고리' });
    const header = document.querySelector('header');
    expect(header?.contains(tablist) ?? false).toBe(false);

    const input = screen.getByRole('textbox', { name: '시스템로그 검색어' });
    fireEvent.change(input, { target: { value: '유지키워드' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    mocks.page = 1;
    view.rerenderNode(tree());
    await waitFor(() => expect(mocks.getSystemLogs).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, searchKeyword: '유지키워드' })));

    mocks.getSystemLogs.mockClear();
    fireEvent.click(within(tablist).getByRole('tab', { name: '로그인로그' }));
    expect(mocks.setCat).toHaveBeenCalledWith('LGN');
    expect(screen.getByRole('button', { name: '새로고침' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeDisabled();

    // 탭 전환 대기 중 페이지 번호를 누르면 잠금이 해제돼 현재 탭에서 페이징을 이어갈 수 있다(N1).
    mocks.page = 1;
    fireEvent.click(screen.getByRole('button', { name: '2 페이지' }));
    expect(mocks.setPage).toHaveBeenCalledWith(2);
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeEnabled();
    await waitFor(() => expect(screen.getByRole('button', { name: '새로고침' })).toBeEnabled());

    mocks.cat = 'LGN';
    view.rerenderNode(tree());
    await waitFor(() => expect(mocks.getLoginLogs).toHaveBeenCalledWith(expect.objectContaining({ searchKeyword: '유지키워드' })));
  });

  it('사용자 로그는 2페이지에서 정렬 변경·기간 변경 시에도 page=1 커밋 전까지 구 page=2 재조회를 멈춘다', async () => {
    mocks.page = 2;
    const view = renderWithClient(<SystemLogsUserClient />);
    await waitFor(() => expect(mocks.getUserLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    mocks.getUserLogs.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /발생일자/ }));
    expect(mocks.setPage).toHaveBeenCalledWith(1);
    expect(mocks.getUserLogs).not.toHaveBeenCalled();

    mocks.page = 1;
    view.rerenderNode(<SystemLogsUserClient />);
    await waitFor(() => expect(mocks.getUserLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 1, sortBy: 'ocrnYmd', sortDir: 'asc' })));

    mocks.page = 2;
    view.rerenderNode(<SystemLogsUserClient />);
    await waitFor(() => expect(mocks.getUserLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    mocks.getUserLogs.mockClear();
    mocks.setPage.mockClear();

    fireEvent.click(screen.getByRole('button', { name: '최근 1주' }));
    expect(mocks.setPage).toHaveBeenCalledWith(1);
    expect(mocks.getUserLogs).not.toHaveBeenCalled();
  });

  it('로그 통합 조회는 탭 전환 대기 중 검색 제출·초기화가 이전 이동을 덮어써도 영구 잠금(H-1)에 걸리지 않고 같은 탭 재클릭으로 page=1 대기(L-2)가 풀리지 않는다', async () => {
    const initial = Promise.resolve({ ok: true as const, data: makePage([SYS_ROW], 25) });
    const tree = () => (
      <Suspense fallback={<div>loading</div>}>
        <LogDashboardClient systemLogsPromise={initial} />
      </Suspense>
    );
    let view!: ReturnType<typeof renderWithClient>;
    await act(async () => {
      view = renderWithClient(tree());
      await initial;
    });

    const tablist = screen.getByRole('tablist', { name: '로그 카테고리' });
    fireEvent.click(within(tablist).getByRole('tab', { name: '로그인로그' }));
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeDisabled();

    // 진행 중이던 탭 이동을 같은 탭 클릭으로 취소하면 URL을 현재 탭으로 되돌리고 잠금을 푼다.
    mocks.setCat.mockClear();
    fireEvent.click(within(tablist).getByRole('tab', { name: '로그인로그' }));
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeDisabled();
    fireEvent.click(within(tablist).getByRole('tab', { name: '시스템로그' }));
    expect(mocks.setCat).toHaveBeenLastCalledWith('SYS');
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeEnabled();

    // H-1: 주소가 바뀌기 전에 검색을 제출해 setPage(1)이 탭 이동을 덮어써도 잠금이 풀리고 새 조건으로 조회한다.
    fireEvent.click(within(tablist).getByRole('tab', { name: '로그인로그' }));
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeDisabled();
    const input = screen.getByRole('textbox', { name: '시스템로그 검색어' });
    fireEvent.change(input, { target: { value: '경합검색' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    // 새 조회가 끝날 때까지 이전 조건의 건수로 반출을 열지 않는다. 응답 후에는 탭 이동 잠금도 풀려야 한다.
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeDisabled();
    await waitFor(() => expect(mocks.getSystemLogs).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, searchKeyword: '경합검색' })));
    await waitFor(() => expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeEnabled());

    // L-2: 2페이지에서 조건 변경 대기 중 현재 탭(시스템로그)을 다시 눌러도 구 page=2 재조회가 일어나지 않는다.
    mocks.page = 2;
    view.rerenderNode(tree());
    await waitFor(() => expect(mocks.getSystemLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    mocks.getSystemLogs.mockClear();

    fireEvent.change(input, { target: { value: '잠금유지' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    expect(mocks.getSystemLogs).not.toHaveBeenCalled();

    fireEvent.click(within(tablist).getByRole('tab', { name: '시스템로그' }));
    expect(mocks.getSystemLogs).not.toHaveBeenCalled();
  });

  it('로그 통합 조회는 0건일 때 복구 막대를 표시하고 조건 모두 지우기로 초기화한다', async () => {
    mocks.getSystemLogs.mockImplementation(async (params: { searchKeyword?: string }) =>
      params.searchKeyword ? makePage([]) : makePage([SYS_ROW]),
    );
    const initial = Promise.resolve({ ok: true as const, data: makePage([SYS_ROW]) });
    await act(async () => {
      renderWithClient(
        <Suspense fallback={<div>loading</div>}>
          <LogDashboardClient systemLogsPromise={initial} />
        </Suspense>,
      );
      await initial;
    });

    const input = screen.getByRole('textbox', { name: '시스템로그 검색어' });
    fireEvent.change(input, { target: { value: '없음' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    const recovery = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(recovery).getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => expect(input).toHaveValue(''));
  });
});
