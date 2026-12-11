import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { LoginLog, PageResponse, PrivacyLog, SysLog, UserLog, WebLog } from '@/types/foundation/system';

// Radix Select 상호작용에 필요한 PointerEvent 를 JSDOM 에 둔다(standard-data-table-sorting.test.tsx 와 같은 방식).
if (typeof window !== 'undefined' && !window.PointerEvent) {
  class PointerEvent extends MouseEvent {
    constructor(type: string, props: PointerEventInit = {}) {
      super(type, props);
    }
  }
  window.PointerEvent = PointerEvent as unknown as typeof window.PointerEvent;
}

/**
 * 로그 화면 다섯(로그인·개인정보·시스템·사용자·웹) — 조회 조건을 바꾸는 동안의 갱신 표시.
 *
 * 새 조건의 응답이 올 때까지 목록 조회는 직전 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 쪽 번호는 URL 에 실려 가짜 라우터로는 바뀌지 않는다 — 조회 키를 바꾸는 조작으로 페이지당 건수를 고른다.
 */
const mocks = vi.hoisted(() => ({
  getLoginLogs: vi.fn(),
  getPrivacyLogs: vi.fn(),
  getSystemLogs: vi.fn(),
  getUserLogs: vi.fn(),
  getWebLogs: vi.fn(),
}));

vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({ systemLogAdminService: mocks }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/system/logs',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'admin', permissions: [], authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const FIRST_ROW = '첫 조회 행';
const NEXT_ROW = '새 조회 행';

function pageOf<T>(row: T): PageResponse<T> {
  return { list: [row], total: 25, page: 1, size: 10, totalPage: 3 };
}

interface ScreenCase {
  name: string;
  method: keyof typeof mocks;
  table: string;
  load: () => Promise<{ default: React.ComponentType }>;
  page: (sn: number, marker: string) => PageResponse<unknown>;
}

const SCREENS: ScreenCase[] = [
  {
    name: '로그인 로그',
    method: 'getLoginLogs',
    table: '로그인 로그 목록',
    load: () => import('../login/SystemLogsLoginClient'),
    page: (lgnSn, loginId) => pageOf({ lgnSn, loginId } satisfies LoginLog),
  },
  {
    name: '개인정보 접근 로그',
    method: 'getPrivacyLogs',
    table: '개인정보 접근 로그 목록',
    load: () => import('../privacy/SystemLogsPrivacyClient'),
    page: (prvcLogSn, inqInfo) => pageOf({ prvcLogSn, inqInfo } satisfies PrivacyLog),
  },
  {
    name: '시스템 로그',
    method: 'getSystemLogs',
    table: '시스템 로그 목록',
    load: () => import('../system/SystemLogsSystemClient'),
    page: (sysLogSn, srvcNm) => pageOf({ sysLogSn, srvcNm } satisfies SysLog),
  },
  {
    name: '사용자 로그',
    method: 'getUserLogs',
    table: '사용자 로그 목록',
    load: () => import('../user/SystemLogsUserClient'),
    page: (sn, srvcNm) => pageOf({ ocrnYmd: '20261211', dmndUserId: `user-${sn}`, srvcNm, mthdNm: 'list' } satisfies UserLog),
  },
  {
    name: '웹 로그',
    method: 'getWebLogs',
    table: '웹 로그 목록',
    load: () => import('../web/SystemLogsWebClient'),
    page: (webLogSn, url) => pageOf({ webLogSn, url } satisfies WebLog),
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function renderScreen(load: ScreenCase['load']) {
  const { default: Client } = await load();
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <Client />
    </QueryClientProvider>,
  );
}

describe.each(SCREENS)('$name — 조회 조건을 바꾸는 동안의 갱신 표시', ({ method, table, load, page }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('페이지당 건수를 바꾼 뒤 다음 응답을 기다리는 동안 직전 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const busyText = `${table} 불러오는 중…`;
    const listTable = () => screen.getByRole('table', { name: table });
    const nextPage = deferred<PageResponse<unknown>>();
    mocks[method].mockImplementation(({ size }: { size: number }) => (
      size === 10 ? Promise.resolve(page(1, FIRST_ROW)) : nextPage.promise
    ));
    await renderScreen(load);
    expect(await screen.findByText(FIRST_ROW)).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
    fireEvent.click(await screen.findByRole('option', { name: '20개씩' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText(FIRST_ROW)).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === busyText)).not.toHaveClass('sr-only');

    nextPage.resolve(page(2, NEXT_ROW));
    expect(await screen.findByText(NEXT_ROW)).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === busyText)).not.toBeInTheDocument();
  });
});
