import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setHandoffOwner } from '@/lib/navigation/target-handoff';
import type { components } from '@/types/generated-api';
import type { PageResponse } from '@/types/foundation/system';

interface MockColumn {
  header: string;
  accessor: string | ((item: Record<string, unknown>, index?: number) => ReactNode);
  sortKey?: string;
  serverSortKey?: string;
}

interface MockPagination {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  totalCount?: number;
  pageSize?: number;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
}

interface MockSearch {
  value?: string;
  onSearch: (keyword: string) => void;
  onClear?: () => void;
}

interface MockTableProps {
  columns: MockColumn[];
  data: Array<Record<string, unknown>>;
  keyField?: string;
  serverSort?: {
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    onSortChange: (next: { sortBy?: string; sortDir?: 'asc' | 'desc' }) => void;
  };
  pagination?: MockPagination;
  search?: MockSearch;
}

const clientHarness = vi.hoisted(() => ({
  queryData: undefined as unknown,
  queryIsError: false,
  queryIsPlaceholderData: false,
  latestTableProps: undefined as unknown,
  latestQueryOptions: undefined as unknown,
  queryKeys: [] as unknown[],
  latestExportProps: undefined as unknown,
  setPage: vi.fn(),
}));

const ALL_EXPORT_PERMISSIONS = ['LOGIN_LOG_EXPORT', 'SYS_LOG_EXPORT', 'USER_LOG_EXPORT', 'WEB_LOG_EXPORT', 'PRIVACY_EXPORT'];
const authHarness = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'admin', permissions: authHarness.permissions, authorizationVersion: 'v1' } }),
}));
// 기본은 반출 권한을 모두 가진 관리자다 — 권한을 줄이는 시험이 남긴 값이 다음 시험으로 새지 않게 시험마다 되돌린다.
beforeEach(() => { authHarness.permissions = [...ALL_EXPORT_PERMISSIONS]; });

// 인계는 계정이 확정된 문서만 받는다(target-handoff) — 이 파일은 AuthProvider 대신 useAuth 를 모의하므로 그 사용자를 인계의 계정으로 알린다.
beforeEach(() => { setHandoffOwner({ id: 'admin' }); });
afterEach(() => { setHandoffOwner(null); });

const toastHarness = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

const downloadHarness = vi.hoisted(() => ({
  navigateToDownload: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => {
    clientHarness.latestQueryOptions = options;
    clientHarness.queryKeys.push((options as { queryKey?: unknown }).queryKey);
    return {
      data: clientHarness.queryData,
      error: clientHarness.queryIsError ? new Error('조회 실패') : null,
      isError: clientHarness.queryIsError,
      isPlaceholderData: clientHarness.queryIsPlaceholderData,
      isLoading: false,
      refetch: vi.fn(),
    };
  },
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({
    toast: vi.fn(),
    success: toastHarness.success,
    error: toastHarness.error,
    removeToast: () => {},
  }),
}));

vi.mock('@/lib/navigation/full-result-download', () => ({
  navigateToDownload: downloadHarness.navigateToDownload,
}));

vi.mock('@/app/admin/system/logs/use-log-url-state', () => ({
  usePageParam: () => [1, clientHarness.setPage],
}));

vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title, highlight, actions }: { title: string; highlight?: string; actions?: ReactNode }) => (
    <header>{title} {highlight}{actions}</header>
  ),
}));

vi.mock('@/app/components/ui/data-export-excel', () => ({
  DataExportExcel: (props: unknown) => {
    clientHarness.latestExportProps = props;
    return null;
  },
}));

vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: (rawProps: unknown) => {
    const props = rawProps as MockTableProps;
    clientHarness.latestTableProps = props;

    return (
      <div data-testid="data-table">
        {props.data.map((item, rowIndex) => (
          <div data-testid="data-row" key={`row-${rowIndex}`}>
            {props.columns.map((column, columnIndex) => (
              <span key={`${column.header}-${columnIndex}`}>
                {typeof column.accessor === 'function'
                  ? column.accessor(item, rowIndex)
                  : item[column.accessor] as ReactNode}
              </span>
            ))}
          </div>
        ))}
      </div>
    );
  },
}));

import SystemLogsLoginClient from '../login/SystemLogsLoginClient';
import SystemLogsPrivacyClient from '../privacy/SystemLogsPrivacyClient';
import SystemLogsSystemClient from '../system/SystemLogsSystemClient';
import SystemLogsUserClient from '../user/SystemLogsUserClient';
import SystemLogsWebClient from '../web/SystemLogsWebClient';
import { metadata as userLogMetadata } from '../user/page';
import { SITE_IDENTITY } from '@/config/site-identity';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import {
  exportLoginLogsOperation,
  exportPrivacyLogsOperation,
  exportSystemLogsOperation,
  exportUserLogsOperation,
  exportWebLogsOperation,
} from '@/types/generated-operations';

type SysLogDto = components['schemas']['SysLogDto'];
type LoginLogDto = components['schemas']['LoginLogDto'];
type UserLogDto = components['schemas']['UserLogDto'];
type WebLogDto = components['schemas']['WebLogDto'];
type PrivacyLogDto = components['schemas']['PrivacyLogDto'];

function pageOf<T>(row: T): PageResponse<T> {
  return {
    list: [row],
    total: 1,
    page: 1,
    size: 10,
    totalPage: 1,
  };
}

function currentTableProps(): MockTableProps {
  if (!clientHarness.latestTableProps) throw new Error('StandardDataTable was not rendered');
  return clientHarness.latestTableProps as MockTableProps;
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
  errOccrrAt: 'Y',
  errorCode: 'E_AUTH',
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

const PRIVACY_ROW = {
  prvcLogSn: 101,
  dmndId: 'PRV-001',
  inqDt: '2026-08-13T10:11:12',
  srvcNm: 'ResidentService',
  inqInfo: 'resident-name',
  trprId: 'USR_SUBJECT_01',
  dmndUserId: 'privacy-admin',
  dmndUserIpAddr: '10.0.0.4',
} satisfies PrivacyLogDto;

describe('dedicated system log clients generated-DTO contracts', () => {
  beforeEach(() => {
    clientHarness.queryData = undefined;
    clientHarness.latestTableProps = undefined;
    clientHarness.setPage.mockReset();
  });

  it('publishes a stable descriptive document title for the user-log route', () => {
    expect(userLogMetadata.title).toBe(`사용자 로그 | ${SITE_IDENTITY.frameworkName}`);
    expect(userLogMetadata.description).toBeTruthy();
  });

  it('renders the SYS generated DTO fields and uses sysLogSn as the row key', () => {
    clientHarness.queryData = pageOf(SYSTEM_ROW);
    render(<SystemLogsSystemClient />);

    const table = within(screen.getByTestId('data-table'));
    for (const value of ['SYS-001', '2026-08-13', 'AccountService', 'findAccounts', '12', 'SUCCESS']) {
      expect(table.getByText(value)).toBeInTheDocument();
    }
    expect(currentTableProps().keyField).toBe('sysLogSn');
  });

  it('renders the LGN generated DTO fields and uses lgnSn as the row key', () => {
    clientHarness.queryData = pageOf(LOGIN_ROW);
    render(<SystemLogsLoginClient />);

    const table = within(screen.getByTestId('data-table'));
    for (const value of ['101', '2026-08-13 10:11:12', 'alice', '10.0.0.2', 'LOGIN', 'E_AUTH']) {
      expect(table.getByText(value)).toBeInTheDocument();
    }
    expect(currentTableProps().keyField).toBe('lgnSn');
  });

  it('사용자 상세에서 넘어오면 그 사람의 로그인 ID 로 조회해 연다(탭 세션 인계, 2026-10-01)', async () => {
    const { handOffTarget, clearTargetHandoff } = await import('@/lib/navigation/target-handoff');
    handOffTarget('login-log-user', { id: 'ESNTL_A', loginId: 'alice', name: '앨리스' });
    try {
      clientHarness.queryData = pageOf(LOGIN_ROW);
      render(<SystemLogsLoginClient />);
      expect((clientHarness.latestQueryOptions as { queryKey: unknown[] }).queryKey).toContain('alice');
    } finally {
      clearTargetHandoff('login-log-user');
    }
  });

  it('계정이 실리지 않은 옛 인계나 다른 계정이 둔 인계로는 그 로그인 ID 로 조회하지 않는다 — 계정을 확정하기 전에도 마찬가지다', () => {
    const key = 'egov.target-handoff.v1:login-log-user';
    const stored = (owner?: string) => JSON.stringify({ id: 'ESNTL_A', loginId: 'alice', name: '앨리스', at: Date.now(), ...(owner ? { owner } : {}) });
    try {
      clientHarness.queryData = pageOf(LOGIN_ROW);
      clientHarness.queryKeys = [];
      // 서버가 사용자를 주지 못해 계정을 아직 모르는 새 문서에, 계정이 실리지 않은 옛 인계가 남아 있다.
      setHandoffOwner(null);
      window.sessionStorage.setItem(key, stored());
      const view = render(<SystemLogsLoginClient />);
      act(() => setHandoffOwner({ id: 'admin' }));
      // 다른 계정이 둔 인계.
      window.sessionStorage.setItem(key, stored(JSON.stringify(['other', null])));
      view.rerender(<SystemLogsLoginClient />);

      expect(clientHarness.queryKeys.length).toBeGreaterThan(0);
      expect(JSON.stringify(clientHarness.queryKeys)).not.toContain('alice');
    } finally {
      window.sessionStorage.removeItem(key);
    }
  });

  // 접속 방법 열은 아는 코드를 한국어로 보이고(WEB → 웹) 모르는 코드는 원문 그대로다. 현재 쪽 CSV 는 머리글만 같은 이름이고 값은 원문 코드다.
  it('LGN 접속 방법은 화면에서 한국어로 보이고, 현재 쪽 CSV 는 같은 머리글 이름에 원문 코드를 싣는다', () => {
    clientHarness.queryData = pageOf({ ...LOGIN_ROW, loginMthd: 'WEB' });
    clientHarness.latestExportProps = undefined;
    render(<SystemLogsLoginClient />);

    const table = within(screen.getByTestId('data-table'));
    expect(table.getByText('웹')).toBeInTheDocument();
    expect(table.queryByText('WEB')).toBeNull();

    const exportProps = clientHarness.latestExportProps as { headers: { label: string; key: string }[]; data: { loginMthd?: string }[] } | undefined;
    if (!exportProps) throw new Error('DataExportExcel was not rendered');
    expect(exportProps.headers).toContainEqual({ label: '접속 방법', key: 'loginMthd' });
    expect(exportProps.headers.map((header) => header.label)).not.toContain('구분');
    expect(exportProps.data[0]?.loginMthd).toBe('WEB');
  });

  it('LGN 실패 사유 코드는 관리자가 읽을 말로 보이고, 원문은 title 로 남는다 (DIP S6 ⑤)', () => {
    clientHarness.queryData = pageOf({ ...LOGIN_ROW, errorCode: 'POLICY_IP' });
    render(<SystemLogsLoginClient />);

    const table = within(screen.getByTestId('data-table'));
    const label = table.getByText('정책: 허용되지 않은 IP');
    expect(label).toHaveAttribute('title', 'POLICY_IP');
    expect(table.queryByText('POLICY_IP')).toBeNull();
  });

  it('builds a stable USR composite row identifier and renders all aggregate counters', () => {
    clientHarness.queryData = pageOf(USER_ROW);
    render(<SystemLogsUserClient />);

    const table = within(screen.getByTestId('data-table'));
    // [2026-09-02] '출력'(otptCnt) 은 렌더 목록에서 뺐다 — 집계기가 OUTPUT 을 어떤 HTTP 메서드에도
    //   매핑하지 않아 구조적으로 항상 0 인 값이다. 숫자로 그리면 "출력이 없었다" 로 읽히므로
    //   화면은 '측정 안 함' 표식을 그리고, 아래에서 원시 숫자가 새어 나오지 않는지도 함께 본다.
    // 발생일자는 저장 형식이 아니라 yyyy-MM-dd 로 보인다. 행 식별자(rowKey)는 원문 그대로다.
    for (const value of ['2026-08-13', 'UserService', 'updateUser', 'Alice Kim', '1', '2', '3', '4', '6']) {
      expect(table.getByText(value)).toBeInTheDocument();
    }
    expect(table.queryByText('20260813')).toBeNull();
    expect(table.getByText('출력 건수 측정 안 함')).toHaveClass('sr-only');
    expect(table.queryByText('5')).toBeNull();

    const props = currentTableProps();
    expect(props.keyField).toBe('rowKey');
    expect(props.data[0]).toMatchObject({
      rowKey: '20260813:user-001:UserService:updateUser',
    });
  });

  it('renders every WEB generated DTO field and uses webLogSn as the row key', () => {
    clientHarness.queryData = pageOf(WEB_ROW);
    render(<SystemLogsWebClient />);

    const table = within(screen.getByTestId('data-table'));
    for (const value of ['101', '/api/v1/orders/42', 'web-admin', '37', '10.0.0.3', '2026-08-13']) {
      expect(table.getByText(value)).toBeInTheDocument();
    }
    expect(currentTableProps().keyField).toBe('webLogSn');
  });

  it('renders the PRV generated DTO fields and uses prvcLogSn as the row key', () => {
    clientHarness.queryData = pageOf(PRIVACY_ROW);
    render(<SystemLogsPrivacyClient />);

    const table = within(screen.getByTestId('data-table'));
    for (const value of ['2026-08-13 10:11:12', 'resident-name', 'USR_SUBJECT_01', 'ResidentService', 'privacy-admin', '10.0.0.4']) {
      expect(table.getByText(value)).toBeInTheDocument();
    }
    expect(currentTableProps().keyField).toBe('prvcLogSn');
  });
});

type LogServiceMethod = 'getLoginLogs' | 'getSystemLogs' | 'getUserLogs' | 'getWebLogs' | 'getPrivacyLogs';

interface ClusterCase {
  name: string;
  Component: () => ReactNode;
  row: Record<string, unknown>;
  method: LogServiceMethod;
  /** header → 원시 정렬 키(sortKey). 현재 페이지 클라이언트 정렬 계약(StandardDataTable). */
  sortKeys: Record<string, string>;
  /** [Wave 4 GAP-UI-001] header → 서버 정렬 키(serverSortKey). 인덱스가 받치는 열만 서버가 목록 전체를 정렬한다. */
  serverSortKeys?: Record<string, string>;
}

const CLUSTER_CASES: ClusterCase[] = [
  {
    name: 'LGN',
    Component: SystemLogsLoginClient,
    row: LOGIN_ROW,
    method: 'getLoginLogs',
    // [Wave 4] 발생시점은 서버가 접속일시(ix_tb_login_log_crt_dt)로 목록 전체를 정렬한다. 나머지는 인덱스가 없어 현재 페이지 정렬이다.
    sortKeys: { 사용자ID: 'loginId', '접속 방법': 'loginMthd' },
    serverSortKeys: { 발생시점: 'crtDt' },
  },
  {
    name: 'SYS',
    Component: SystemLogsSystemClient,
    row: SYSTEM_ROW,
    method: 'getSystemLogs',
    sortKeys: { 서비스설명: 'srvcNm', 처리구분: 'prcsSeCd', 응답: 'rspnsCd' },
    serverSortKeys: { 요청ID: 'dmndId', 발생일자: 'ocrnYmd' },
  },
  {
    name: 'USR',
    Component: SystemLogsUserClient,
    row: USER_ROW,
    method: 'getUserLogs',
    sortKeys: { 요청자: 'dmndUserId', 서비스설명: 'srvcNm' },
    serverSortKeys: { 발생일자: 'ocrnYmd' },
  },
  {
    name: 'WEB',
    Component: SystemLogsWebClient,
    row: WEB_ROW,
    method: 'getWebLogs',
    sortKeys: { 요청자: 'dmndUserId', 응답시간: 'prcsTm' },
    serverSortKeys: { '웹 로그 일련번호': 'webLogSn', 발생일자: 'occrYmd' },
  },
  {
    name: 'PRV',
    Component: SystemLogsPrivacyClient,
    row: PRIVACY_ROW,
    method: 'getPrivacyLogs',
    sortKeys: { 조회자: 'dmndUserId', 서비스명: 'srvcNm' },
    serverSortKeys: { 조회일시: 'inqDt' },
  },
];

function currentQueryFn(): () => Promise<unknown> {
  const options = clientHarness.latestQueryOptions as { queryFn?: () => Promise<unknown> } | undefined;
  if (!options?.queryFn) throw new Error('useQuery options were not captured');
  return options.queryFn;
}

describe('logs cluster modernization (m-1): page-size opt-in and current-page sorting', () => {
  beforeEach(() => {
    clientHarness.queryData = undefined;
    clientHarness.latestTableProps = undefined;
    clientHarness.latestQueryOptions = undefined;
    clientHarness.setPage.mockReset();
    vi.restoreAllMocks();
    // 고른 건수·기간은 이 브라우저에 남는다(DIP B5 F3) — 테스트 사이로 새지 않게 비운다.
    window.localStorage.clear();
  });

  it.each(CLUSTER_CASES)(
    '🚨 $name client 는 이 화면에서 마지막으로 고른 건수와 기간 프리셋으로 다시 연다 (DIP B5 F3)',
    async ({ Component, row, method }) => {
      clientHarness.queryData = pageOf(row);
      const first = render(<Component />);
      act(() => currentTableProps().pagination?.onPageSizeChange?.(50));
      fireEvent.click(screen.getByRole('button', { name: '최근 1주' }));
      first.unmount();

      render(<Component />);
      await act(async () => { await Promise.resolve(); });
      expect(currentTableProps().pagination?.pageSize).toBe(50);
      expect(screen.getByRole('button', { name: '최근 1주' })).toHaveAttribute('aria-pressed', 'true');

      const spy = vi.spyOn(systemLogAdminService, method).mockResolvedValue(pageOf(row) as never);
      await currentQueryFn()();
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ size: 50, searchKeywordFrom: expect.any(String), searchKeywordTo: expect.any(String) }));
    },
  );

  it.each(CLUSTER_CASES)(
    '$name client opts into the page-size selector and forwards the chosen size to the service',
    async ({ Component, row, method }) => {
      clientHarness.queryData = pageOf(row);
      render(<Component />);

      const { pagination } = currentTableProps();
      expect(pagination?.pageSize).toBe(10);
      expect(pagination?.pageSizeOptions).toEqual([10, 20, 50, 100]);
      expect(typeof pagination?.onPageSizeChange).toBe('function');

      act(() => pagination?.onPageSizeChange?.(50));

      // 페이지 크기 변경은 1페이지로 복귀해야 한다(범위를 벗어난 현재 페이지 방지).
      expect(clientHarness.setPage).toHaveBeenCalledWith(1);
      expect(currentTableProps().pagination?.pageSize).toBe(50);

      // 최신 렌더의 queryFn 이 바뀐 size 를 서비스에 전달한다
      // (size 를 그대로 넘기는지는 SystemLogAdminService.test.ts 가 별도 검증).
      const spy = vi
        .spyOn(systemLogAdminService, method)
        .mockResolvedValue(pageOf(row) as never);
      await currentQueryFn()();
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ size: 50 }));
    },
  );

  it.each(CLUSTER_CASES)(
    '$name client marks date/user/type columns sortable via sortKey (current-page sorting)',
    ({ Component, row, sortKeys, serverSortKeys = {} }) => {
      clientHarness.queryData = pageOf(row);
      render(<Component />);

      const { columns } = currentTableProps();
      for (const [header, serverSortKey] of Object.entries(serverSortKeys)) {
        const column = columns.find((candidate) => candidate.header === header);
        expect(column?.serverSortKey, `${header} serverSortKey`).toBe(serverSortKey);
      }
      const serverSortableHeaders = columns.filter((c) => c.serverSortKey !== undefined).map((c) => c.header);
      expect(serverSortableHeaders.sort()).toEqual(Object.keys(serverSortKeys).sort());
      for (const [header, sortKey] of Object.entries(sortKeys)) {
        const column = columns.find((candidate) => candidate.header === header);
        expect(column, `${header} column`).toBeDefined();
        expect(column?.sortKey, `${header} sortKey`).toBe(sortKey);
      }
      // 정렬은 opt-in 이다 — 지정한 열 밖에는 sortKey 가 새지 않아야 한다.
      const sortableHeaders = columns.filter((c) => c.sortKey !== undefined).map((c) => c.header);
      expect(sortableHeaders.sort()).toEqual(Object.keys(sortKeys).sort());
    },
  );

  it.each([
    ['SYS', SystemLogsSystemClient, SYSTEM_ROW, 'getSystemLogs', 'ocrnYmd'],
    ['USR', SystemLogsUserClient, USER_ROW, 'getUserLogs', 'ocrnYmd'],
    ['WEB', SystemLogsWebClient, WEB_ROW, 'getWebLogs', 'occrYmd'],
    ['PRV', SystemLogsPrivacyClient, PRIVACY_ROW, 'getPrivacyLogs', 'inqDt'],
  ] as const)(
    '%s client resets to page 1 and forwards server sort parameters on serverSort change',
    async (_name, Component, row, method, sortBy) => {
      clientHarness.queryData = pageOf(row);
      render(<Component />);

      const { serverSort } = currentTableProps();
      expect(typeof serverSort?.onSortChange).toBe('function');

      act(() => serverSort?.onSortChange({ sortBy, sortDir: 'asc' }));

      expect(clientHarness.setPage).toHaveBeenCalledWith(1);
      const spy = vi.spyOn(systemLogAdminService, method).mockResolvedValue(pageOf(row) as never);
      await currentQueryFn()();
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ sortBy, sortDir: 'asc' }));
    },
  );
});

describe('logs cluster modernization (m-1): LGN full-result xlsx export wiring', () => {
  beforeEach(() => {
    clientHarness.queryData = undefined;
    clientHarness.latestTableProps = undefined;
    clientHarness.latestQueryOptions = undefined;
    clientHarness.setPage.mockReset();
    toastHarness.error.mockReset();
    downloadHarness.navigateToDownload.mockReset();
  });

  it.each([
    ['LGN', SystemLogsLoginClient, LOGIN_ROW, exportLoginLogsOperation],
    ['SYS', SystemLogsSystemClient, SYSTEM_ROW, exportSystemLogsOperation],
    ['USR', SystemLogsUserClient, USER_ROW, exportUserLogsOperation],
    ['WEB', SystemLogsWebClient, WEB_ROW, exportWebLogsOperation],
    ['PRV', SystemLogsPrivacyClient, PRIVACY_ROW, exportPrivacyLogsOperation],
  ] as const)(
    '%s client binds its download to the exact generated binary operation',
    (_name, Component, row, operation) => {
      clientHarness.queryData = pageOf(row);
      render(<Component />);

      fireEvent.click(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' }));
      fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '월간 점검' } });
      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));

      expect(downloadHarness.navigateToDownload).toHaveBeenCalledWith(operation, { reason: '월간 점검' });
    },
  );

  it('carries the current search keyword into the export URL', () => {
    clientHarness.queryData = pageOf(LOGIN_ROW);
    render(<SystemLogsLoginClient />);

    // [2026-08-24 A1 이행] 조회 조건이 표 내부 검색창에서 WorkListPage 조회 조건 영역으로 올라갔다.
    //   검사 의도(적용된 검색어가 export URL 로 전달되는가)는 그대로이고 입력 경로만 바뀐다.
    fireEvent.change(screen.getByRole('textbox', { name: '로그인 ID · 접속 IP' }), {
      target: { value: 'alice' },
    });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    fireEvent.click(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' }));
    fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '접속 이상 조사' } });
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));

    expect(downloadHarness.navigateToDownload).toHaveBeenCalledWith(
      exportLoginLogsOperation,
      { reason: '접속 이상 조사', searchKeyword: 'alice' },
    );
  });

  it('사유 창을 연 뒤 조회 조건이 바뀌면 반출하지 않는다 — 인계한 로그인 ID 가 계정 전환으로 지워져도 전체 기간으로 넓어지지 않는다', async () => {
    const { handOffTarget, clearTargetHandoff, purgeAllHandoffs } = await import('@/lib/navigation/target-handoff');
    handOffTarget('login-log-user', { id: 'ESNTL_A', loginId: 'alice', name: '앨리스' });
    try {
      clientHarness.queryData = pageOf(LOGIN_ROW);
      render(<SystemLogsLoginClient />);

      // 조건이 그대로면 인계한 로그인 ID 로 반출한다.
      fireEvent.click(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' }));
      fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '접속 이상 조사' } });
      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
      expect(downloadHarness.navigateToDownload).toHaveBeenCalledWith(
        exportLoginLogsOperation,
        { reason: '접속 이상 조사', searchKeyword: 'alice' },
      );
      await waitFor(() => expect(screen.queryByLabelText('내보내기 사유')).toBeNull());
      downloadHarness.navigateToDownload.mockReset();

      fireEvent.click(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' }));
      fireEvent.change(screen.getByLabelText('내보내기 사유'), { target: { value: '접속 이상 조사' } });
      act(() => { purgeAllHandoffs(); });
      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));

      expect(downloadHarness.navigateToDownload).not.toHaveBeenCalled();
      expect(toastHarness.error).toHaveBeenCalledWith('조회 조건이 바뀌었습니다. 조건을 확인한 뒤 다시 내보내 주세요.');
      await waitFor(() => expect(screen.queryByLabelText('내보내기 사유')).toBeNull());
    } finally {
      clearTargetHandoff('login-log-user');
    }
  });

  it('blocks navigation and explains the server row cap when the result set exceeds it', () => {
    clientHarness.queryData = { ...pageOf(LOGIN_ROW), total: 100_001 };
    render(<SystemLogsLoginClient />);

    fireEvent.click(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' }));

    expect(downloadHarness.navigateToDownload).not.toHaveBeenCalled();
    expect(toastHarness.error).toHaveBeenCalledWith(expect.stringContaining('100,000'));
  });

  /*
   * [2026-08-26] 종전 이 테스트는 **엔드포인트가 없다는 사실**을 고정하고 있었다 — 로그인 로그
   * 외에는 서버측 전량 export 가 없었으므로 "가짜 버튼을 만들지 마라"가 옳은 계약이었다.
   * 나머지 4종에도 `/export.xlsx` 가 생겼으므로(binary census 등재) 계약을 뒤집는다:
   * 이제 **다섯 화면 모두** 전량 export 를 제공해야 하고, 그 버튼이 사라지면 red 다.
   */
  it('다섯 로그 화면 모두 서버측 전량 export 를 제공한다', () => {
    for (const { Component, row } of CLUSTER_CASES) {
      clientHarness.queryData = pageOf(row);
      const { unmount } = render(<Component />);
      expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeInTheDocument();
      unmount();
    }
  });

  it.each([
    ['LGN', SystemLogsLoginClient, LOGIN_ROW, 'LOGIN_LOG_EXPORT'],
    ['SYS', SystemLogsSystemClient, SYSTEM_ROW, 'SYS_LOG_EXPORT'],
    ['USR', SystemLogsUserClient, USER_ROW, 'USER_LOG_EXPORT'],
    ['WEB', SystemLogsWebClient, WEB_ROW, 'WEB_LOG_EXPORT'],
    ['PRV', SystemLogsPrivacyClient, PRIVACY_ROW, 'PRIVACY_EXPORT'],
  ] as const)('%s 화면은 제 반출 권한이 없으면 전량 반출 단추를 내지 않는다 — 다른 로그의 반출 권한으로는 열리지 않는다', (_name, Component, row, permission) => {
    clientHarness.queryData = pageOf(row);
    authHarness.permissions = ALL_EXPORT_PERMISSIONS.filter((code) => code !== permission);
    const withoutOwn = render(<Component />);
    expect(screen.queryByRole('button', { name: '전체 결과 엑셀 다운로드' })).not.toBeInTheDocument();
    withoutOwn.unmount();

    authHarness.permissions = [permission];
    render(<Component />);
    expect(screen.getByRole('button', { name: '전체 결과 엑셀 다운로드' })).toBeInTheDocument();
  });
});

/*
 * 현재 페이지 CSV 는 넘겨받은 행을 그대로 파일로 쓴다. 그 행이 지금 조회 조건의 결과가 아니면
 * (첫 조회 중·실패·쪽을 바꾼 직후의 이전 쪽 자리표시 데이터) 실패가 0행 파일로, 이전 쪽 행이 지금 쪽으로 나간다.
 */
describe('logs cluster: current-page CSV export is locked until the rows belong to the current query', () => {
  const EXPORT_CASES = [
    ['LGN', SystemLogsLoginClient, LOGIN_ROW],
    ['SYS', SystemLogsSystemClient, SYSTEM_ROW],
  ] as const;

  function currentExportDisabled(): boolean | undefined {
    if (!clientHarness.latestExportProps) throw new Error('DataExportExcel was not rendered');
    return (clientHarness.latestExportProps as { disabled?: boolean }).disabled;
  }

  beforeEach(() => {
    clientHarness.queryData = undefined;
    clientHarness.queryIsError = false;
    clientHarness.queryIsPlaceholderData = false;
    clientHarness.latestExportProps = undefined;
  });
  afterEach(() => {
    clientHarness.queryIsError = false;
    clientHarness.queryIsPlaceholderData = false;
  });

  it.each(EXPORT_CASES)('%s: 확인된 결과는 행이 있든 0건이든 내보낼 수 있다', (_name, Component, row) => {
    clientHarness.queryData = pageOf(row);
    const withRows = render(<Component />);
    expect(currentExportDisabled()).toBe(false);
    withRows.unmount();

    clientHarness.queryData = { list: [], total: 0, page: 1, size: 10, totalPage: 0 };
    render(<Component />);
    expect(currentExportDisabled()).toBe(false);
  });

  it.each(EXPORT_CASES)('%s: 첫 조회가 끝나기 전에는 잠근다', (_name, Component) => {
    clientHarness.queryData = undefined;
    render(<Component />);
    expect(currentExportDisabled()).toBe(true);
  });

  it.each(EXPORT_CASES)('%s: 조회가 실패하면 잠근다 — 실패를 머리글만 있는 파일로 위장하지 않는다', (_name, Component, row) => {
    clientHarness.queryIsError = true;
    const firstFailure = render(<Component />);
    expect(currentExportDisabled()).toBe(true);
    firstFailure.unmount();

    // 다시 조회가 실패해도 직전 결과 행은 남는다 — 그 행을 지금 조건의 결과로 내보내지 않는다.
    clientHarness.queryData = pageOf(row);
    render(<Component />);
    expect(currentExportDisabled()).toBe(true);
  });

  it.each(EXPORT_CASES)('%s: 쪽·조건을 바꾼 직후 이전 결과를 자리표시로 보일 때는 잠근다', (_name, Component, row) => {
    clientHarness.queryData = pageOf(row);
    clientHarness.queryIsPlaceholderData = true;
    render(<Component />);
    expect(currentExportDisabled()).toBe(true);
  });
});
