import React, { Suspense } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageResponse, SysLog } from '@/types/foundation/system';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 로그 통합 조회 — 조회 조건을 바꾸는 동안의 갱신 표시.
 *
 * 새 조건의 응답이 올 때까지 목록 조회는 직전 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ tab: 'SYS', getSystemLogs: vi.fn(), getUserLogs: vi.fn() }));

vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: {
    getSystemLogs: mocks.getSystemLogs,
    getLoginLogs: vi.fn(),
    getUserLogs: mocks.getUserLogs,
    getWebLogs: vi.fn(),
  },
}));
// 쪽 번호는 주소에 실려 이 가짜로는 바뀌지 않는다 — 같은 분류 안의 변경은 페이지당 건수로 조회 키를 바꾸고,
// 분류 전환은 가짜가 돌려주는 분류를 바꿔 다시 그린다.
vi.mock('@/app/admin/system/logs/use-log-url-state', () => ({
  usePageParam: () => [1, vi.fn()],
  useTabParam: () => [mocks.tab, vi.fn()],
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['SYS_LOG_READ', 'USER_LOG_READ'], authorizationVersion: 'v1' }, loading: false }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/standard-modal', () => ({ StandardModal: () => null }));
// 새로고침 단추는 셸의 actions 자리에 있다.
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, children }: React.PropsWithChildren<{ actions?: React.ReactNode }>) => <main>{actions}{children}</main>,
}));

const { default: LogDashboardClient } = await import('../LogDashboardClient');

const BUSY_TEXT = '시스템로그 목록 불러오는 중…';
const pageOf = (sysLogSn: number, srvcNm: string, size: number): PageResponse<SysLog> => ({
  list: [{ sysLogSn, dmndId: `SYS-${sysLogSn}`, srvcNm, methodNm: 'findAccounts', dmndUserId: 'system-admin', rqesterIp: '10.0.0.1', ocrnYmd: '20260813' }],
  total: 25,
  page: 1,
  size,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

/** 서버 프리페치 실패로 들어온다 — 첫 쪽도 클라이언트가 조회한다. */
async function renderDashboard() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const systemLogsPromise = Promise.resolve({ ok: false as const, message: '프리페치 실패' });
  const tree = () => (
    <QueryClientProvider client={client}>
      <Suspense fallback={<div>loading</div>}>
        <LogDashboardClient systemLogsPromise={systemLogsPromise} />
      </Suspense>
    </QueryClientProvider>
  );
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(tree());
    await systemLogsPromise;
  });
  return { rerenderDashboard: () => view.rerender(tree()) };
}

const listTable = () => screen.getByRole('table', { name: '시스템로그 목록' });

describe('로그 통합 조회 — 조회 조건을 바꾸는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 페이지당 건수는 이 브라우저에 기억된다 — 앞 사례가 고른 값을 지운다.
    window.localStorage.clear();
    mocks.tab = 'SYS';
  });

  // 사용자 활동 로그의 열도 서비스명을 그린다 — 직전 분류의 행이 남으면 새 분류의 행처럼 보인다.
  it('분류를 바꾸면 응답을 기다리는 동안 이전 분류의 행을 새 분류의 열로 그리지 않는다', async () => {
    const userLogs = deferred<PageResponse<SysLog>>();
    mocks.getSystemLogs.mockResolvedValue(pageOf(1, '시스템 분류 서비스', 10));
    mocks.getUserLogs.mockReturnValue(userLogs.promise);
    const { rerenderDashboard } = await renderDashboard();
    expect(await screen.findByText('시스템 분류 서비스')).toBeInTheDocument();

    mocks.tab = 'USR';
    rerenderDashboard();

    await waitFor(() => expect(mocks.getUserLogs).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('시스템 분류 서비스')).not.toBeInTheDocument();

    userLogs.resolve(pageOf(2, '사용자 분류 서비스', 10));
    expect(await screen.findByText('사용자 분류 서비스')).toBeInTheDocument();
    expect(screen.queryByText('시스템 분류 서비스')).not.toBeInTheDocument();
  });

  it('페이지당 건수를 바꾼 뒤 응답을 기다리는 동안 직전 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const nextSize = deferred<PageResponse<SysLog>>();
    mocks.getSystemLogs.mockImplementation(({ size }: { size: number }) => (
      size === 10 ? Promise.resolve(pageOf(1, '첫 조회 서비스', 10)) : nextSize.promise
    ));
    await renderDashboard();
    expect(await screen.findByText('첫 조회 서비스')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
    fireEvent.click(await screen.findByRole('option', { name: '20개씩' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(mocks.getSystemLogs).toHaveBeenLastCalledWith(expect.objectContaining({ size: 20 }));
    expect(screen.getByText('첫 조회 서비스')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextSize.resolve(pageOf(2, '새 조회 서비스', 20));
    expect(await screen.findByText('새 조회 서비스')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });

  // 자리표시만으로는 받는 중이 아니다 — 오프라인이면 새 조건의 조회가 멈춰 있고(fetchStatus 'paused') 직전 행만 남는다.
  it('오프라인에서 페이지당 건수를 바꿔 조회가 멈춰 있는 동안에는 불러오는 중이라고 말하지 않는다', async () => {
    mocks.getSystemLogs.mockImplementation(({ size }: { size: number }) => Promise.resolve(pageOf(size, `${size}건 조회 서비스`, size)));
    await renderDashboard();
    expect(await screen.findByText('10건 조회 서비스')).toBeInTheDocument();

    onlineManager.setOnline(false);
    try {
      fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
      fireEvent.click(await screen.findByRole('option', { name: '20개씩' }));

      await waitFor(() => expect(screen.getByLabelText('페이지당 항목 수')).toHaveTextContent('20개씩'));
      expect(mocks.getSystemLogs).toHaveBeenCalledTimes(1);
      expect(screen.getByText('10건 조회 서비스')).toBeInTheDocument();
      expect(listTable()).not.toHaveAttribute('aria-busy');
      expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  // 받는 중만으로는 직전 조건의 행이 아니다 — 같은 조건을 다시 읽는 동안 보이는 행은 그 조건의 응답이다.
  it('같은 조건을 새로고침하는 동안에는 직전 응답의 행이 아니므로 표에 갱신 중을 걸지 않는다', async () => {
    const reread = deferred<PageResponse<SysLog>>();
    mocks.getSystemLogs
      .mockResolvedValueOnce(pageOf(1, '첫 조회 서비스', 10))
      .mockReturnValueOnce(reread.promise);
    await renderDashboard();
    expect(await screen.findByText('첫 조회 서비스')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /새로고침/u }));

    await waitFor(() => expect(mocks.getSystemLogs).toHaveBeenCalledTimes(2));
    expect(screen.getByText('첫 조회 서비스')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();

    reread.resolve(pageOf(2, '다시 읽은 서비스', 10));
    expect(await screen.findByText('다시 읽은 서비스')).toBeInTheDocument();
  });
});
