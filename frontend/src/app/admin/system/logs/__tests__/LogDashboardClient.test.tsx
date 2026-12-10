import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '@/types/generated-api';
import type { PageResponse } from '@/types/foundation/system';

type Category = 'SYS' | 'LGN' | 'USR' | 'WEB';

interface MockColumn {
  header: string;
  accessor: string | ((item: Record<string, unknown>, index?: number) => ReactNode);
}

interface MockTableProps {
  columns: MockColumn[];
  data: Array<Record<string, unknown>>;
  onRowClick?: (item: Record<string, unknown>) => void;
  rowActionLabel: string | ((item: Record<string, unknown>, index: number) => string);
  emptyMessage?: ReactNode;
}

interface MockQueryOptions {
  queryFn: () => Promise<unknown>;
}

/** 네 분류의 조회 권한 — 탭은 그 분류의 조회 권한이 있을 때만 그려진다. */
const READ_ALL = ['SYS_LOG_READ', 'LOGIN_LOG_READ', 'USER_LOG_READ', 'WEB_LOG_READ'];

const dashboardHarness = vi.hoisted(() => ({
  activeCategory: 'SYS' as Category,
  page: 1,
  queryData: undefined as unknown,
  latestQueryOptions: undefined as unknown,
  setCategory: vi.fn(),
  setPage: vi.fn(),
  refetch: vi.fn(),
  getSystemLogs: vi.fn(),
  getLoginLogs: vi.fn(),
  getUserLogs: vi.fn(),
  getWebLogs: vi.fn(),
  requestFullExport: vi.fn(),
  user: { id: 'admin', name: '관리자', groups: [], permissions: [] as string[], authorizationVersion: 'v1' },
  authLoading: false,
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: dashboardHarness.user, loading: dashboardHarness.authLoading }) }));

vi.mock('@/app/components/patterns/full-result-export', () => ({
  MAX_EXPORT_ROWS: 100_000,
  isOverExportCap: (totalCount?: number) => typeof totalCount === 'number' && totalCount > 100_000,
  requestFullExport: dashboardHarness.requestFullExport,
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => {
    dashboardHarness.latestQueryOptions = options;
    return {
      data: dashboardHarness.queryData,
      error: null,
      isFetching: false,
      isLoading: false,
      refetch: dashboardHarness.refetch,
    };
  },
}));

vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: {
    getSystemLogs: dashboardHarness.getSystemLogs,
    getLoginLogs: dashboardHarness.getLoginLogs,
    getUserLogs: dashboardHarness.getUserLogs,
    getWebLogs: dashboardHarness.getWebLogs,
  },
}));

vi.mock('@/app/admin/system/logs/use-log-url-state', () => ({
  usePageParam: () => [dashboardHarness.page, dashboardHarness.setPage],
  useTabParam: () => [dashboardHarness.activeCategory, dashboardHarness.setCategory],
}));

vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title, highlight, actions }: { title: string; highlight?: string; actions?: ReactNode }) => (
    <header>{title} {highlight}{actions}</header>
  ),
}));

vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ title, children }: { title: string; children: ReactNode }) => (
    <section><h2>{title}</h2>{children}</section>
  ),
}));

vi.mock('@/app/components/ui/standard-modal', () => ({
  StandardModal: ({
    isOpen,
    title,
    children,
    footer,
  }: {
    isOpen: boolean;
    title: string;
    children: ReactNode;
    footer?: ReactNode;
  }) => (isOpen ? <section role="dialog" aria-label={title}>{children}{footer}</section> : null),
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: (rawProps: unknown) => {
    const props = rawProps as MockTableProps;
    return (
      <div data-testid="dashboard-table">
        {props.data.length === 0 ? <p data-testid="dashboard-empty">{props.emptyMessage}</p> : null}
        {props.data.map((item, rowIndex) => {
          const actionLabel = typeof props.rowActionLabel === 'function'
            ? props.rowActionLabel(item, rowIndex)
            : props.rowActionLabel;
          return (
            <div data-testid="dashboard-row" key={`row-${rowIndex}`}>
              {props.columns.map((column, columnIndex) => (
                <span key={`${column.header}-${columnIndex}`}>
                  {typeof column.accessor === 'function'
                    ? column.accessor(item, rowIndex)
                    : item[column.accessor] as ReactNode}
                </span>
              ))}
              <button type="button" onClick={() => props.onRowClick?.(item)}>
                {actionLabel}
              </button>
            </div>
          );
        })}
      </div>
    );
  },
}));

import LogDashboardClient from '../LogDashboardClient';
import { exportLoginLogsOperation, exportSystemLogsOperation } from '@/types/generated-operations';

type SysLogDto = components['schemas']['SysLogDto'];
type LoginLogDto = components['schemas']['LoginLogDto'];
type UserLogDto = components['schemas']['UserLogDto'];
type WebLogDto = components['schemas']['WebLogDto'];

function pageOf<T>(row: T): PageResponse<T> {
  return {
    list: [row],
    total: 1,
    page: 1,
    size: 10,
    totalPage: 1,
  };
}

const SYSTEM_ROW = {
  sysLogSn: 101,
  dmndId: 'SYS-001',
  srvcNm: 'AccountService',
  methodNm: 'findAccounts',
  prcsSeCd: 'SUCCESS',
  prcsTm: '12',
  dmndUserId: 'system-admin',
  rqesterIp: '10.0.0.1',
  ocrnYmd: '20260813',
} satisfies SysLogDto;

const LOGIN_ROW = {
  lgnSn: 101,
  loginId: 'alice',
  loginIp: '10.0.0.2',
  loginMthd: 'LOGIN',
  errOccrrAt: 'N',
  creatDt: '2026-08-13T10:11:12',
} satisfies LoginLogDto;

const USER_ROW = {
  ocrnYmd: '20260813',
  dmndUserId: 'user-001',
  userNm: 'Alice Kim',
  srvcNm: 'UserService',
  mthdNm: 'updateUser',
  crtCnt: 1,
  mdfcnCnt: 2,
  inqCnt: 3,
  delCnt: 4,
  otptCnt: 5,
  errCnt: 6,
} satisfies UserLogDto;

const WEB_ROW = {
  webLogSn: 101,
  url: '/api/v1/orders/42',
  dmndUserId: 'web-admin',
  dmndUserIpAddr: '10.0.0.3',
  occrYmd: '20260813101112',
  prcsTm: 37,
} satisfies WebLogDto;

async function renderDashboard() {
  const systemLogsPromise = Promise.resolve({
    ok: true as const,
    data: pageOf(SYSTEM_ROW),
  });

  await act(async () => {
    render(
      <Suspense fallback={<div>loading</div>}>
        <LogDashboardClient systemLogsPromise={systemLogsPromise} />
      </Suspense>,
    );
    await systemLogsPromise;
  });
}

function currentQueryOptions(): MockQueryOptions {
  if (!dashboardHarness.latestQueryOptions) throw new Error('useQuery was not called');
  return dashboardHarness.latestQueryOptions as MockQueryOptions;
}

describe('integrated log dashboard contracts', () => {
  beforeEach(() => {
    dashboardHarness.activeCategory = 'SYS';
    dashboardHarness.page = 1;
    dashboardHarness.queryData = pageOf(SYSTEM_ROW);
    dashboardHarness.latestQueryOptions = undefined;
    dashboardHarness.user.permissions = [...READ_ALL];
    dashboardHarness.authLoading = false;
    vi.clearAllMocks();
  });

  it('감사 원장·후속 작업 상태는 권한이 있을 때만 진입 링크를 보인다 (결정 19)', async () => {
    await renderDashboard();
    expect(screen.queryByRole('link', { name: '민감 작업 감사 원장' })).toBeNull();
    expect(screen.queryByRole('link', { name: '후속 작업 상태' })).toBeNull();
  });

  it('ADT_LOG_READ·DWORK_READ 가 있으면 두 화면으로 가는 링크를 보인다 (결정 19)', async () => {
    dashboardHarness.user.permissions = [...READ_ALL, 'ADT_LOG_READ', 'DWORK_READ'];
    await renderDashboard();
    expect(screen.getByRole('link', { name: '민감 작업 감사 원장' })).toHaveAttribute('href', '/admin/system/logs/audit');
    expect(screen.getByRole('link', { name: '후속 작업 상태' })).toHaveAttribute('href', '/admin/system/durable-jobs');
  });

  it.each([
    ['SYS', 'getSystemLogs', SYSTEM_ROW],
    ['LGN', 'getLoginLogs', LOGIN_ROW],
    ['USR', 'getUserLogs', USER_ROW],
    ['WEB', 'getWebLogs', WEB_ROW],
  ] as const)('routes %s page 3 to %s with the same one-based page 3', async (category, serviceName, row) => {
    dashboardHarness.activeCategory = category;
    dashboardHarness.page = 3;
    dashboardHarness.queryData = pageOf(row);
    dashboardHarness[serviceName].mockResolvedValue(pageOf(row));

    await renderDashboard();
    await currentQueryOptions().queryFn();

    expect(dashboardHarness[serviceName]).toHaveBeenCalledWith(expect.objectContaining({
      page: 3,
      searchKeyword: '',
      searchWrd: '',
      size: 10,
    }));
  });

  it('통합 조회도 기간을 서버로 보내고, 초기화는 검색어와 기간을 함께 비운다 (DIP C6)', async () => {
    dashboardHarness.getSystemLogs.mockResolvedValue(pageOf(SYSTEM_ROW));
    await renderDashboard();

    fireEvent.change(screen.getByLabelText('조회 기간(발생일자) 시작일'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('조회 기간(발생일자) 종료일'), { target: { value: '2026-09-10' } });
    await currentQueryOptions().queryFn();
    expect(dashboardHarness.getSystemLogs).toHaveBeenLastCalledWith(expect.objectContaining({
      searchKeywordFrom: '20260901',
      searchKeywordTo: '20260910',
    }));

    fireEvent.click(screen.getByRole('button', { name: '초기화' }));
    expect(screen.getByLabelText('조회 기간(발생일자) 시작일')).toHaveValue('');
    await currentQueryOptions().queryFn();
    expect(dashboardHarness.getSystemLogs).toHaveBeenLastCalledWith(expect.not.objectContaining({ searchKeywordFrom: expect.anything() }));
  });

  it.each([
    ['SYS', 'SYS_LOG_EXPORT'],
    ['LGN', 'LOGIN_LOG_EXPORT'],
    ['USR', 'USER_LOG_EXPORT'],
    ['WEB', 'WEB_LOG_EXPORT'],
  ] as const)('%s 분류의 전체 결과 반출 단추는 그 분류의 반출 권한(%s)이 있을 때만 보인다', async (category, permission) => {
    const all = ['SYS_LOG_EXPORT', 'LOGIN_LOG_EXPORT', 'USER_LOG_EXPORT', 'WEB_LOG_EXPORT'];
    dashboardHarness.activeCategory = category;
    dashboardHarness.user.permissions = [...READ_ALL, ...all.filter((code) => code !== permission)];
    await renderDashboard();
    expect(screen.queryByRole('button', { name: /전체 결과 엑셀 다운로드/ })).toBeNull();
    cleanup();

    dashboardHarness.user.permissions = [...READ_ALL, permission];
    await renderDashboard();
    expect(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ })).toBeInTheDocument();
  });

  it.each([
    ['SYS', exportSystemLogsOperation],
    ['LGN', exportLoginLogsOperation],
  ] as const)('전체 결과 반출은 %s 분류의 서버 export 를 지금 조건으로 요청한다 (DIP C6)', async (category, operation) => {
    dashboardHarness.activeCategory = category;
    dashboardHarness.user.permissions = [...READ_ALL, category === 'SYS' ? 'SYS_LOG_EXPORT' : 'LOGIN_LOG_EXPORT'];
    dashboardHarness.queryData = { ...pageOf(category === 'SYS' ? SYSTEM_ROW : LOGIN_ROW), total: 37 };
    await renderDashboard();

    fireEvent.change(screen.getByLabelText('조회 기간(발생일자) 시작일'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('조회 기간(발생일자) 종료일'), { target: { value: '2026-09-10' } });
    fireEvent.click(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ }));
    fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '월간 점검' } });
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));

    expect(dashboardHarness.requestFullExport).toHaveBeenCalledWith(expect.objectContaining({
      operation,
      reason: '월간 점검',
      totalCount: 37,
      searchKeyword: '',
      period: { from: '2026-09-01', to: '2026-09-10' },
    }));
  });

  it('renders every generated WEB field, including processing time', async () => {
    dashboardHarness.activeCategory = 'WEB';
    dashboardHarness.queryData = pageOf(WEB_ROW);

    await renderDashboard();

    const row = within(screen.getByTestId('dashboard-row'));
    for (const value of ['20260813101112', 'web-admin', '/api/v1/orders/42', '10.0.0.3', '37']) {
      expect(row.getByText(value)).toBeInTheDocument();
    }
  });

  it('uses webLogSn as the WEB detail identifier', async () => {
    dashboardHarness.activeCategory = 'WEB';
    dashboardHarness.queryData = pageOf(WEB_ROW);

    await renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: '웹 로그 101 상세 열기' }));

    expect(screen.getByRole('dialog', { name: '로그 상세 정보' })).toHaveTextContent('101');
  });

  it('uses the USR composite identifier in the detail inspector', async () => {
    dashboardHarness.activeCategory = 'USR';
    dashboardHarness.queryData = pageOf(USER_ROW);

    await renderDashboard();
    fireEvent.click(screen.getByRole('button', {
      name: '사용자 활동 20260813/user-001/UserService/updateUser 상세 열기',
    }));

    expect(screen.getByRole('dialog', { name: '로그 상세 정보' })).toHaveTextContent(
      '20260813/user-001/UserService/updateUser',
    );
  });

  // 분류 이름 끝의 받침이 섞여 있어(사용자 활동·웹 로그) 이름 뒤에 고정 조사를 붙이면 한쪽이 틀린다.
  it.each([
    ['SYS', '조회된 시스템로그 기록이 없습니다.'],
    ['LGN', '조회된 로그인로그 기록이 없습니다.'],
    ['USR', '조회된 사용자 활동 기록이 없습니다.'],
    ['WEB', '조회된 웹 로그 기록이 없습니다.'],
  ] as const)('%s 분류가 조건 없이 0건이면 조사 없이 "%s" 라고 알린다', async (category, message) => {
    // 앞 시험이 고른 기간이 이 브라우저에 남으면 '기간 결과 없음' 문구가 된다.
    window.localStorage.clear();
    dashboardHarness.activeCategory = category;
    dashboardHarness.queryData = { list: [], total: 0, page: 1, size: 10, totalPage: 0 };

    await renderDashboard();

    expect(screen.getByTestId('dashboard-empty')).toHaveTextContent(message);
  });

  it('분류 탭은 그 분류의 조회 권한이 있을 때만 보이고, 숨긴 기본 분류 대신 보이는 분류를 조회한다', async () => {
    dashboardHarness.user.permissions = ['LOGIN_LOG_READ'];
    dashboardHarness.activeCategory = 'SYS';
    dashboardHarness.queryData = pageOf(LOGIN_ROW);
    dashboardHarness.getLoginLogs.mockResolvedValue(pageOf(LOGIN_ROW));
    await renderDashboard();
    expect(within(screen.getByRole('tablist', { name: '로그 카테고리' })).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['로그인로그']);
    expect(screen.getByRole('tab', { name: '로그인로그' })).toHaveAttribute('aria-selected', 'true');
    await currentQueryOptions().queryFn();
    expect(dashboardHarness.getLoginLogs).toHaveBeenCalled();
    expect(dashboardHarness.getSystemLogs).not.toHaveBeenCalled();
  });

  it('조회 권한이 하나도 없으면 탭 대신 권한 안내를 보이고 조회·새로고침을 두지 않는다', async () => {
    dashboardHarness.user.permissions = [];
    await renderDashboard();
    expect(screen.queryByRole('tablist', { name: '로그 카테고리' })).toBeNull();
    expect(screen.getByText('로그 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect((dashboardHarness.latestQueryOptions as { enabled?: boolean }).enabled).toBe(false);
    expect(screen.queryByRole('button', { name: /새로고침/ })).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('권한을 아직 모르면(사용자 확인 중) 권한 없음이라고 말하지 않고 조회하지 않는다', async () => {
    dashboardHarness.user.permissions = [];
    dashboardHarness.authLoading = true;
    await renderDashboard();
    expect(screen.queryByRole('tablist', { name: '로그 카테고리' })).toBeNull();
    expect(screen.queryByText(/로그 조회 권한이 없습니다/)).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect((dashboardHarness.latestQueryOptions as { enabled?: boolean }).enabled).toBe(false);
  });
});
