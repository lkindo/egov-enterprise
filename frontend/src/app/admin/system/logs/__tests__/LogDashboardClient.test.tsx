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
  keyField?: string;
  columns: MockColumn[];
  data: Array<Record<string, unknown>>;
  onRowClick?: (item: Record<string, unknown>) => void;
  rowActionLabel: string | ((item: Record<string, unknown>, index: number) => string);
  emptyMessage?: ReactNode;
}

interface MockQueryOptions {
  queryFn: () => Promise<unknown>;
  enabled?: boolean;
}

const dashboardHarness = vi.hoisted(() => ({
  activeCategory: 'SYS' as Category,
  page: 1,
  queryData: undefined as unknown,
  placeholder: false,
  latestQueryOptions: undefined as unknown,
  latestTableProps: undefined as unknown,
  setCategory: vi.fn(),
  setPage: vi.fn(),
  refetch: vi.fn(),
  getSystemLogs: vi.fn(),
  getLoginLogs: vi.fn(),
  getUserLogs: vi.fn(),
  getWebLogs: vi.fn(),
  requestFullExport: vi.fn(),
  authLoading: false,
  user: { id: 'admin', name: '관리자', groups: [] as string[], permissions: [] as string[], authorizationVersion: 'v1' },
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: dashboardHarness.user, loading: dashboardHarness.authLoading }),
}));

vi.mock('@/app/components/patterns/full-result-export', () => ({
  MAX_EXPORT_ROWS: 100_000,
  isOverExportCap: (totalCount?: number) => typeof totalCount === 'number' && totalCount > 100_000,
  requestFullExport: dashboardHarness.requestFullExport,
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ getQueryCache: () => ({ get: () => undefined }) }),
  useQuery: (options: unknown) => {
    dashboardHarness.latestQueryOptions = options;
    return {
      data: dashboardHarness.queryData,
      isPlaceholderData: dashboardHarness.placeholder,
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
    dashboardHarness.latestTableProps = props;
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
  occrYmd: '20260813',
  prcsTm: 37,
} satisfies WebLogDto;

/** 네 분류의 조회 권한. 목록을 보는 시험의 기본 권한이다. */
const READ_ALL = ['SYS_LOG_READ', 'LOGIN_LOG_READ', 'USER_LOG_READ', 'WEB_LOG_READ'];

async function renderDashboard() {
  const systemLogsPromise = Promise.resolve({
    ok: true as const,
    data: pageOf(SYSTEM_ROW),
  });
  const tree = () => (
    <Suspense fallback={<div>loading</div>}>
      <LogDashboardClient systemLogsPromise={systemLogsPromise} />
    </Suspense>
  );

  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(tree());
    await systemLogsPromise;
  });
  return {
    /** 같은 인스턴스를 다시 그린다 — 세션 중 권한 갱신은 화면을 다시 마운트하지 않는다. */
    rerender: async () => {
      await act(async () => {
        view?.rerender(tree());
      });
    },
  };
}

/** 세션 중 권한 갱신처럼 새 사용자 객체로 바꾼다. */
function replaceUser(permissions: string[], authorizationVersion = 'v2') {
  dashboardHarness.user = { ...dashboardHarness.user, permissions, authorizationVersion };
}

function currentQueryOptions(): MockQueryOptions {
  if (!dashboardHarness.latestQueryOptions) throw new Error('useQuery was not called');
  return dashboardHarness.latestQueryOptions as MockQueryOptions;
}

function categoryTabNames(): string[] {
  return within(screen.getByRole('tablist', { name: '로그 카테고리' }))
    .getAllByRole('tab')
    .map((tab) => tab.textContent ?? '');
}

function permissionNotice(label: string): string {
  return `${label} 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.`;
}

describe('integrated log dashboard contracts', () => {
  beforeEach(() => {
    dashboardHarness.activeCategory = 'SYS';
    dashboardHarness.page = 1;
    dashboardHarness.queryData = pageOf(SYSTEM_ROW);
    dashboardHarness.placeholder = false;
    dashboardHarness.latestQueryOptions = undefined;
    dashboardHarness.authLoading = false;
    dashboardHarness.user = { ...dashboardHarness.user, permissions: [...READ_ALL], authorizationVersion: 'v1' };
    vi.clearAllMocks();
  });

  it('이전 조건의 건수로 반출을 시작하지 않고, 사유 입력 중 전환하더라도 사유를 보존한다', async () => {
    dashboardHarness.user.permissions = ['SYS_LOG_READ', 'SYS_LOG_EXPORT'];
    dashboardHarness.placeholder = true;
    const view = await renderDashboard();
    expect(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ })).toBeDisabled();
    dashboardHarness.placeholder = false;
    await view.rerender();
    fireEvent.click(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ }));
    fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '월간 점검' } });
    dashboardHarness.queryData = undefined;
    await view.rerender();
    expect(screen.getByRole('button', { name: '내보내기' })).toBeDisabled();
    expect(screen.getByLabelText('내보내기 사유')).toHaveValue('월간 점검');
    expect(screen.queryByText(/0건을 xlsx/)).toBeNull();
  });

  it('사유 입력 중 분류가 바뀌면 다른 분류로 반출하지 않는다', async () => {
    dashboardHarness.user.permissions = [...READ_ALL, 'SYS_LOG_EXPORT', 'LOGIN_LOG_EXPORT'];
    const view = await renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ }));
    fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '시스템 점검' } });
    dashboardHarness.activeCategory = 'LGN';
    dashboardHarness.queryData = pageOf(LOGIN_ROW);
    await view.rerender();
    expect(screen.queryByLabelText('내보내기 사유')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ }));
    expect(screen.getByLabelText('내보내기 사유')).toHaveValue('');
    expect(dashboardHarness.requestFullExport).not.toHaveBeenCalled();
  });

  it('사용자 활동 키는 같은 날의 서비스와 메서드를 구분하며 행 순서가 바뀌어도 유지된다', async () => {
    dashboardHarness.activeCategory = 'USR';
    const list = [USER_ROW, { ...USER_ROW, srvcNm: USER_ROW.srvcNm + ':x' },
      { ...USER_ROW, mthdNm: 'x:' + USER_ROW.mthdNm }];
    dashboardHarness.queryData = { ...pageOf(USER_ROW), list, total: list.length };
    const view = await renderDashboard();
    const keys = () => {
      const props = dashboardHarness.latestTableProps as MockTableProps;
      expect(props.keyField).toBe('rowKey');
      return props.data.map(row => row.rowKey);
    };
    const initial = keys();
    expect(new Set(initial).size).toBe(3);
    dashboardHarness.queryData = { ...pageOf(USER_ROW), list: [...list].reverse(), total: list.length };
    await view.rerender();
    expect(keys()).toEqual([...initial].reverse());
  });

  it('감사 원장·후속 작업 상태는 권한이 있을 때만 진입 링크를 보인다 (결정 19)', async () => {
    await renderDashboard();
    expect(screen.queryByRole('link', { name: '민감 작업 감사 원장' })).toBeNull();
    expect(screen.queryByRole('link', { name: '후속 작업 상태' })).toBeNull();
  });

  it('ADT_LOG_READ·DWORK_READ 가 있으면 두 화면으로 가는 링크를 보인다 (결정 19)', async () => {
    dashboardHarness.user.permissions = ['ADT_LOG_READ', 'DWORK_READ'];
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
    dashboardHarness.user.permissions = all.filter((code) => code !== permission);
    await renderDashboard();
    expect(screen.queryByRole('button', { name: /전체 결과 엑셀 다운로드/ })).toBeNull();
    cleanup();

    dashboardHarness.user.permissions = [permission];
    await renderDashboard();
    expect(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ })).toBeInTheDocument();
  });

  it.each([
    ['SYS', exportSystemLogsOperation],
    ['LGN', exportLoginLogsOperation],
  ] as const)('전체 결과 반출은 %s 분류의 서버 export 를 지금 조건으로 요청한다 (DIP C6)', async (category, operation) => {
    dashboardHarness.activeCategory = category;
    // 받은 총 건수(37)를 반출에 싣는지 보려면 그 분류의 목록을 읽을 수 있어야 한다.
    dashboardHarness.user.permissions = [...READ_ALL, category === 'SYS' ? 'SYS_LOG_EXPORT' : 'LOGIN_LOG_EXPORT'];
    dashboardHarness.queryData = { ...pageOf(category === 'SYS' ? SYSTEM_ROW : LOGIN_ROW), total: 37 };
    await renderDashboard();

    const periodLabel = category === 'LGN' ? '조회 기간(로그인 일자)' : '조회 기간(발생일자)';
    fireEvent.change(screen.getByLabelText(`${periodLabel} 시작일`), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText(`${periodLabel} 종료일`), { target: { value: '2026-09-10' } });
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
    for (const value of ['2026-08-13', 'web-admin', '/api/v1/orders/42', '10.0.0.3', '37']) {
      expect(row.getByText(value)).toBeInTheDocument();
    }
  });

  // 로그인로그 분류의 접속 방법 열은 아는 코드를 한국어로 보이고(WEB → 웹) 모르는 코드는 원문 그대로다.
  it.each([
    ['WEB', '웹'],
    ['LOGIN', 'LOGIN'],
  ] as const)('LGN 분류의 접속 방법 열은 %s 를 %s 로 보인다', async (code, shown) => {
    dashboardHarness.activeCategory = 'LGN';
    dashboardHarness.queryData = pageOf({ ...LOGIN_ROW, loginMthd: code });

    await renderDashboard();

    const headers = (dashboardHarness.latestTableProps as MockTableProps).columns.map((column) => column.header);
    expect(headers).toContain('접속 방법');
    expect(headers).not.toContain('구분');
    const row = within(screen.getByTestId('dashboard-row'));
    expect(row.getByText(shown)).toBeInTheDocument();
    if (shown !== code) expect(row.queryByText(code)).toBeNull();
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

  /*
   * 분류 탭의 권한별 노출. 활성 분류는 주소만의 함수이고(권한이 바뀌어도 다른 분류로 옮기지 않는다), 탭 목록은
   * 조회 또는 반출 권한이 있는 분류에 지금 연 분류를 더한 것이다. 목록 상태는 읽을 수 있는 활성 분류에서만 나온다.
   * 하네스의 useQuery 는 enabled 와 무관하게 자료를 돌려준다 — 화면이 읽을 수 없는 분류에서 그 자료를 쓰지 않는지를 본다.
   */
  describe('분류별 권한', () => {
    it('조회 권한이 없어도 반출 권한이 있는 분류의 탭은 보인다', async () => {
      dashboardHarness.user.permissions = ['SYS_LOG_READ', 'LOGIN_LOG_EXPORT'];
      await renderDashboard();

      expect(categoryTabNames()).toEqual(['시스템로그', '로그인로그']);
    });

    it('조회 없이 반출 권한만 가진 분류는 목록을 조회하지 않고 권한을 안내하며, 반출은 그 분류로 실행한다', async () => {
      dashboardHarness.activeCategory = 'LGN';
      dashboardHarness.user.permissions = ['SYS_LOG_READ', 'LOGIN_LOG_EXPORT'];
      dashboardHarness.queryData = { ...pageOf(LOGIN_ROW), total: 37 };
      await renderDashboard();

      expect(screen.getByRole('tab', { name: '로그인로그' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText(permissionNotice('로그인로그'))).toHaveAttribute('role', 'status');
      expect(screen.queryAllByTestId('dashboard-row')).toHaveLength(0);
      expect(currentQueryOptions().enabled).toBe(false);
      expect(dashboardHarness.getLoginLogs).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ }));
      fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '월간 점검' } });
      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));

      // 읽을 수 없는 분류의 반출은 건수를 모른다 — 상한은 서버가 판정한다.
      expect(dashboardHarness.requestFullExport).toHaveBeenCalledTimes(1);
      expect(dashboardHarness.requestFullExport).toHaveBeenCalledWith(expect.objectContaining({
        operation: exportLoginLogsOperation,
        reason: '월간 점검',
        totalCount: undefined,
      }));
    });

    it('기본 분류의 조회 권한이 없으면 다른 분류로 바꾸지 않고 그 자리에서 권한을 안내한다', async () => {
      dashboardHarness.user.permissions = ['LOGIN_LOG_READ'];
      await renderDashboard();

      expect(screen.getByRole('tab', { name: '시스템로그' })).toHaveAttribute('aria-selected', 'true');
      expect(categoryTabNames()).toEqual(['시스템로그', '로그인로그']);
      expect(screen.getByText(permissionNotice('시스템로그'))).toHaveAttribute('role', 'status');
      expect(currentQueryOptions().enabled).toBe(false);
      expect(dashboardHarness.getSystemLogs).not.toHaveBeenCalled();
      expect(dashboardHarness.getLoginLogs).not.toHaveBeenCalled();
    });

    /** 조회 권한은 분류마다 따로다 — 한 분류의 조회 권한은 짝 분류(SYS↔LGN, USR↔WEB)의 조회를 켜지 않는다. */
    const SINGLE_READ_CASES = [
      { category: 'SYS', permission: 'SYS_LOG_READ', label: '시스템로그', other: 'LGN', otherLabel: '로그인로그', tabs: ['시스템로그', '로그인로그'] },
      { category: 'LGN', permission: 'LOGIN_LOG_READ', label: '로그인로그', other: 'SYS', otherLabel: '시스템로그', tabs: ['시스템로그', '로그인로그'] },
      { category: 'USR', permission: 'USER_LOG_READ', label: '사용자 활동', other: 'WEB', otherLabel: '웹 로그', tabs: ['사용자 활동', '웹 로그'] },
      { category: 'WEB', permission: 'WEB_LOG_READ', label: '웹 로그', other: 'USR', otherLabel: '사용자 활동', tabs: ['사용자 활동', '웹 로그'] },
    ] as const;

    it.each(SINGLE_READ_CASES)(
      '$category 분류는 그 조회 권한($permission) 하나만으로 자기 주소에서 조회를 켜고 권한을 안내하지 않는다',
      async ({ category, permission, label }) => {
        dashboardHarness.activeCategory = category;
        dashboardHarness.user.permissions = [permission];
        await renderDashboard();

        expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true');
        expect(currentQueryOptions().enabled).toBe(true);
        expect(screen.queryByText(/조회 권한이 없습니다/)).toBeNull();
        expect(categoryTabNames()).toEqual([label]);
      },
    );

    it.each(SINGLE_READ_CASES)(
      '$permission 만 가진 사용자가 $other 분류 주소로 바로 들어오면 그 분류를 연 채 조회를 끄고 그 분류의 권한을 안내한다',
      async ({ permission, other, otherLabel, tabs }) => {
        dashboardHarness.activeCategory = other;
        dashboardHarness.user.permissions = [permission];
        await renderDashboard();

        expect(screen.getByRole('tab', { name: otherLabel })).toHaveAttribute('aria-selected', 'true');
        expect(currentQueryOptions().enabled).toBe(false);
        expect(screen.getByText(permissionNotice(otherLabel))).toHaveAttribute('role', 'status');
        expect(screen.queryAllByTestId('dashboard-row')).toHaveLength(0);
        expect(categoryTabNames()).toEqual(tabs);
      },
    );

    it('조회 권한이 회수돼 같은 화면이 다시 그려져도 연 분류를 유지하고 직전 행·새로고침을 거둔다', async () => {
      const view = await renderDashboard();
      expect(screen.getAllByTestId('dashboard-row')).toHaveLength(1);
      expect(screen.getByRole('button', { name: '새로고침' })).toBeInTheDocument();

      replaceUser(['LOGIN_LOG_READ']);
      await view.rerender();

      expect(screen.getByRole('tab', { name: '시스템로그' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryAllByTestId('dashboard-row')).toHaveLength(0);
      expect(screen.getByText(permissionNotice('시스템로그'))).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '새로고침' })).toBeNull();
      expect(currentQueryOptions().enabled).toBe(false);
    });

    it('사유를 적는 동안 조회 권한이 회수돼도 분류·창·사유가 그대로이고, 확인하면 같은 분류로 반출한다', async () => {
      dashboardHarness.user.permissions = ['SYS_LOG_READ', 'SYS_LOG_EXPORT', 'LOGIN_LOG_READ', 'LOGIN_LOG_EXPORT'];
      const view = await renderDashboard();
      fireEvent.click(screen.getByRole('button', { name: /전체 결과 엑셀 다운로드/ }));
      fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '월간 점검' } });

      replaceUser(['SYS_LOG_EXPORT', 'LOGIN_LOG_READ', 'LOGIN_LOG_EXPORT']);
      await view.rerender();

      expect(screen.getByRole('tab', { name: '시스템로그' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('dialog', { name: '시스템로그 내보내기' })).toBeInTheDocument();
      expect(screen.getByLabelText('내보내기 사유')).toHaveValue('월간 점검');
      expect(screen.getByText(/건수를 확인할 수 없습니다/)).toBeVisible();

      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));

      expect(dashboardHarness.requestFullExport).toHaveBeenCalledTimes(1);
      expect(dashboardHarness.requestFullExport).toHaveBeenCalledWith(expect.objectContaining({
        operation: exportSystemLogsOperation,
        reason: '월간 점검',
      }));
      expect(dashboardHarness.requestFullExport).not.toHaveBeenCalledWith(expect.objectContaining({
        operation: exportLoginLogsOperation,
      }));
    });

    it('사용자를 확인하는 동안에는 권한이 없다고 말하지 않고 자리만 두며 조회하지 않는다', async () => {
      dashboardHarness.authLoading = true;
      dashboardHarness.user.permissions = [];
      await renderDashboard();

      expect(screen.queryByText(/조회 권한이 없습니다/)).toBeNull();
      expect(screen.getByRole('tabpanel').querySelector('[aria-busy="true"]')).not.toBeNull();
      expect(currentQueryOptions().enabled).toBe(false);
    });
  });
});
