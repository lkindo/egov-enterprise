import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import MonitoringHubClient from '../MonitoringHubClient';

const mocks = vi.hoisted(() => ({
  query: '',
  replace: vi.fn(),
  audit: vi.fn(),
  system: vi.fn(),
  login: vi.fn(),
  health: vi.fn(),
  cpu: vi.fn(),
  memory: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  usePathname: () => '/admin/system/monitoring/hub',
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u', permissions: ['OPS_READ', 'SYS_LOG_READ', 'LOGIN_LOG_READ'], authorizationVersion: 'v1' },
    loading: false,
  }),
}));
vi.mock('next/dynamic', () => ({ default: () => function DynamicPanel() { return null; } }));
vi.mock('@/services/foundation/system/AuditAdminService', () => ({
  auditAdminService: { getAuditLogs: mocks.audit },
}));
vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: { getSystemLogs: mocks.system, getLoginLogs: mocks.login },
}));
vi.mock('@/services/foundation/system/MonitoringAdminService', () => ({
  monitoringAdminService: { getHealth: mocks.health, getCpuUsage: mocks.cpu, getMemoryUsage: mocks.memory },
}));
vi.mock('@/services/foundation/system/AttachmentIntegrityService', () => ({
  attachmentIntegrityService: { scan: vi.fn() },
}));

const SYSTEM_ROW = { sysLogSn: 22, srvcNm: 'SYSTEM', methodNm: 'healthCheck', ocrnYmd: '20260815' };

function renderHub(query = '', client?: QueryClient) {
  mocks.query = query;
  const queryClient = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <MonitoringHubClient />
    </QueryClientProvider>
  );
  const view = render(tree());
  mocks.replace.mockImplementation((url: string) => {
    const next = new URL(url, 'http://localhost');
    mocks.query = next.search.replace(/^\?/, '');
    view.rerender(tree());
  });
  return { ...view, rerenderTree: () => view.rerender(tree()) };
}

function appQueryClient() {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return client;
}

describe('MonitoringHubClient navigation 슬롯·칩·복구·경합·세션 경계 UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.query = '';
    mocks.audit.mockResolvedValue({ list: [], total: 0, page: 1, size: 50, totalPage: 1 });
    mocks.system.mockResolvedValue({ list: [], total: 0, page: 1, size: 50, totalPage: 1 });
    mocks.login.mockResolvedValue({ list: [], total: 0, page: 1, size: 50, totalPage: 1 });
    mocks.health.mockResolvedValue({ status: 'UP', components: {} });
    mocks.cpu.mockResolvedValue(10);
    mocks.memory.mockResolvedValue(20);
  });

  it('영역 전환 탭은 actions 가 아닌 WorkListPage navigation 슬롯에 분리된다', async () => {
    renderHub('tab=system');
    const navSlot = screen.getByTestId('work-list-navigation');
    const tablist = within(navSlot).getByRole('tablist', { name: '모니터링 허브 영역 선택' });
    expect(tablist).toBeInTheDocument();
    const header = screen.getByRole('heading', { level: 1, name: '시스템 로그' }).closest('header')!;
    expect(within(header).queryByRole('tablist')).toBeNull();
    expect(within(header).getByRole('button', { name: '리포트 스냅샷' })).toBeInTheDocument();
  });

  it('기간은 즉시 조회되고, 검색어 칩 개별 해제와 접힌 상태 0건 복구 막대의 초점 복귀가 동작한다', async () => {
    const user = userEvent.setup();
    renderHub('tab=system');
    const input = await screen.findByRole('textbox', { name: '서비스명 · 요청ID' });

    await user.click(screen.getByRole('button', { name: '최근 1주' }));
    await waitFor(() => expect(mocks.system).toHaveBeenLastCalledWith(
      expect.objectContaining({
        searchKeywordFrom: expect.stringMatching(/^\d{8}$/),
        searchKeywordTo: expect.stringMatching(/^\d{8}$/),
      }),
    ));

    await user.type(input, 'missing-req{Enter}');
    await waitFor(() => expect(mocks.system).toHaveBeenLastCalledWith(
      expect.objectContaining({ searchWrd: 'missing-req' }),
    ));

    const details = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
    details.open = false;
    fireEvent(details, new Event('toggle'));
    expect(await screen.findByText('검색어: missing-req')).toBeInTheDocument();
    expect(screen.getByText(/^기간: \d{4}-\d{2}-\d{2} ~ \d{4}-\d{2}-\d{2}$/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '검색어: missing-req 해제' }));
    await waitFor(() => {
      const afterChip = mocks.system.mock.calls.at(-1)?.[0];
      expect(afterChip.searchWrd).toBe('');
      expect(afterChip.searchKeywordFrom).toMatch(/^\d{8}$/);
    });
    expect(screen.queryByText('검색어: missing-req')).toBeNull();
    expect(screen.getByText(/^기간: \d{4}-\d{2}-\d{2} ~ \d{4}-\d{2}-\d{2}$/)).toBeInTheDocument();

    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '기간 필터 해제' })).toBeInTheDocument();
    await user.click(within(recovery).getByRole('button', { name: '조건 모두 지우기' }));

    await waitFor(() => {
      const last = mocks.system.mock.calls.at(-1)?.[0];
      expect(last.searchWrd).toBe('');
      expect(last.searchKeywordFrom).toBeUndefined();
    });
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
    await waitFor(() => expect(details.querySelector('summary')).toHaveFocus());
  });

  it('로그인 탭 검색어는 개인정보 경계상 sessionStorage 에 저장하지 않고 쪽 크기만 유지한다', async () => {
    const user = userEvent.setup();
    renderHub('tab=login');
    const input = await screen.findByRole('textbox', { name: '로그인 ID · 접속 IP' });
    await user.type(input, 'sensitive-user{Enter}');
    await waitFor(() => expect(mocks.login).toHaveBeenLastCalledWith(
      expect.objectContaining({ searchWrd: 'sensitive-user' }),
    ));

    const sizeTrigger = screen.getByRole('combobox', { name: '페이지당 항목 수' });
    await user.click(sizeTrigger);
    await user.click(await screen.findByRole('option', { name: '20개씩' }));
    await waitFor(() => expect(mocks.login).toHaveBeenLastCalledWith(
      expect.objectContaining({ size: 20 }),
    ));

    const stored = window.sessionStorage.getItem('egov.list-session.v1:system-monitoring');
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored!)).toEqual({ size: 20 });
    expect(stored).not.toContain('sensitive-user');
    expect(stored).not.toContain('searchKeyword');
  });

  it('5쪽에서 검색어 변경 시 비동기 page=1 복귀 전에 옛 쪽 조회나 page=3 보정이 덮어쓰지 않는다', async () => {
    const user = userEvent.setup();
    mocks.system.mockImplementation(({ searchWrd }: { searchWrd?: string }) => (
      searchWrd === 'needle'
        ? Promise.resolve({ list: [SYSTEM_ROW], total: 150, page: 1, size: 50, totalPage: 3 })
        : Promise.resolve({ list: [SYSTEM_ROW], total: 250, page: 5, size: 50, totalPage: 5 })
    ));
    const view = renderHub('tab=system&page=5', appQueryClient());
    let commitNavigation: (() => void) | null = null;
    mocks.replace.mockImplementation((url: string) => {
      const next = new URL(url, 'http://localhost');
      commitNavigation = () => {
        mocks.query = next.search.replace(/^\?/, '');
        view.rerenderTree();
      };
    });

    expect(await screen.findByText('healthCheck')).toBeInTheDocument();
    mocks.replace.mockClear();
    const input = screen.getByRole('textbox', { name: '서비스명 · 요청ID' });
    await user.type(input, 'needle{Enter}');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/monitoring/hub?tab=system', { scroll: false });
    expect(mocks.system).not.toHaveBeenCalledWith(expect.objectContaining({ page: 5, searchWrd: 'needle' }));

    act(() => {
      commitNavigation?.();
    });
    await waitFor(() => expect(mocks.system).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, searchWrd: 'needle' }),
    ));
  });

  it('5쪽에서 쪽 크기를 50→100으로 바꿔도 비동기 page=1 복귀 전에 표 내부 보정이 page=3으로 덮어쓰지 않는다', async () => {
    const user = userEvent.setup();
    mocks.system.mockResolvedValue({ list: [SYSTEM_ROW], total: 250, page: 5, size: 50, totalPage: 5 });
    const view = renderHub('tab=system&page=5', appQueryClient());
    let commitNavigation: (() => void) | null = null;
    mocks.replace.mockImplementation((url: string) => {
      const next = new URL(url, 'http://localhost');
      commitNavigation = () => {
        mocks.query = next.search.replace(/^\?/, '');
        view.rerenderTree();
      };
    });

    expect(await screen.findByText('healthCheck')).toBeInTheDocument();
    mocks.replace.mockClear();
    await user.click(screen.getByRole('combobox', { name: '페이지당 항목 수' }));
    await user.click(await screen.findByRole('option', { name: '100개씩' }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/monitoring/hub?tab=system', { scroll: false });
    expect(mocks.system).not.toHaveBeenCalledWith(expect.objectContaining({ page: 5, size: 100 }));

    act(() => {
      commitNavigation?.();
    });
    await waitFor(() => expect(mocks.system).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, size: 100 }),
    ));
  });

  it('범위 초과 쪽 조회 응답이 탭 전환 직후 도착해도 탭 전환 주소를 덮어쓰지 않는다', async () => {
    let resolveSystem!: (value: unknown) => void;
    mocks.system.mockReturnValue(new Promise((resolve) => { resolveSystem = resolve; }));
    renderHub('tab=system&page=3', appQueryClient());
    mocks.replace.mockImplementation(() => {});

    fireEvent.click(screen.getByRole('tab', { name: '시스템 로그(감사 보기)' }));
    await act(async () => {
      resolveSystem({ list: [SYSTEM_ROW], total: 1, page: 3, size: 50, totalPage: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/monitoring/hub', { scroll: false });
  });

  it('탭 전환 대기 중 옛 탭에서 다음 페이지를 누르면 마지막 이동이 우선하고 목록이 멈추지 않는다', async () => {
    const user = userEvent.setup();
    mocks.system.mockImplementation(({ page }: { page: number }) => (
      Promise.resolve({ list: [{ ...SYSTEM_ROW, sysLogSn: page === 2 ? 23 : 22, methodNm: page === 2 ? 'pageTwoMethod' : 'healthCheck' }], total: 100, page, size: 50, totalPage: 2 })
    ));
    const view = renderHub('tab=system', appQueryClient());
    let lastUrl = '';
    mocks.replace.mockImplementation((url: string) => {
      lastUrl = url;
    });

    expect(await screen.findByText('healthCheck')).toBeInTheDocument();
    mocks.replace.mockClear();
    await user.click(screen.getByRole('tab', { name: '시스템 로그(감사 보기)' }));
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(lastUrl).toBe('/admin/system/monitoring/hub?tab=system&page=2');

    act(() => {
      const next = new URL(lastUrl, 'http://localhost');
      mocks.query = next.search.replace(/^\?/, '');
      view.rerenderTree();
    });

    await waitFor(() => expect(mocks.system).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    expect(await screen.findByText('pageTwoMethod')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: '시스템 로그 목록' })).not.toHaveAttribute('aria-busy');
  });
});
