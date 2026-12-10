import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 실제 등록된 모니터링 탭 목록과 기존 주소의 이동 동작을 확인한다. */
const ALL_TABS = ['시스템 로그(감사 보기)', '시스템 로그', '로그인 시도 이력', '가동 상태'];

const mocks = vi.hoisted(() => ({
  query: '',
  pathname: '/admin/system/monitoring/hub',
  replace: vi.fn(),
  permissions: [] as string[],
  authLoading: false,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'u', permissions: mocks.permissions, authorizationVersion: 'v1' }, loading: mocks.authLoading });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('next/dynamic', () => ({ default: () => function DynamicPanel() { return <div />; } }));
const page = (list: unknown[]) => ({ list, total: list.length, totalPage: 1 });
vi.mock('@/services/foundation/system/AuditAdminService', () => ({ auditAdminService: { getAuditLogs: async () => page([]) } }));
vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: {
    getSystemLogs: async () => page([{ sysLogSn: 22, srvcNm: 'SYSTEM', methodNm: 'healthCheck', ocrnYmd: '20260815' }]),
    getLoginLogs: async () => page([]),
  },
}));
vi.mock('@/services/foundation/system/MonitoringAdminService', () => ({
  monitoringAdminService: { getHealth: async () => ({ status: 'UP', components: {} }), getCpuUsage: async () => 1, getMemoryUsage: async () => 1 },
}));
vi.mock('@/services/foundation/system/AttachmentIntegrityService', () => ({ attachmentIntegrityService: { scan: vi.fn() } }));
vi.mock('@/app/components/ui/standard-modal', () => ({
  StandardModal: ({ isOpen, title, children }: { isOpen: boolean; title: string; children: React.ReactNode }) =>
    (isOpen ? <section aria-label={title}>{children}</section> : null),
}));
vi.mock('@/app/components/ui/data-export-excel', () => ({ DataExportExcel: () => <button type="button">CSV 반출</button> }));

import MonitoringHubClient from '../MonitoringHubClient';

function renderHub(query: string, defaultTab?: Parameters<typeof MonitoringHubClient>[0]['defaultTab']) {
  mocks.query = query;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><MonitoringHubClient defaultTab={defaultTab} /></QueryClientProvider>);
}

/** 탭 이름(아이콘 대역의 글자는 뺀다)과 선택 상태. */
const tabState = () => within(screen.getByRole('tablist', { name: '모니터링 허브 영역 선택' })).getAllByRole('tab').map(tab => {
  const label = tab.cloneNode(true) as HTMLElement;
  label.querySelectorAll('[data-testid^="icon-"]').forEach(icon => icon.remove());
  return [label.textContent, tab.getAttribute('aria-selected')];
});
const selected = (name: string, tabs = ALL_TABS) => tabs.map(label => [label, String(label === name)]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = '/admin/system/monitoring/hub';
  mocks.permissions = ['OPS_READ', 'SYS_LOG_READ', 'WEB_LOG_READ', 'LOGIN_LOG_READ'];
  mocks.authLoading = false;
});

describe('감시 허브 탭과 기존 주소', () => {
  it.each([
    ['로그·가동 상태 권한 전부', ['OPS_READ', 'SYS_LOG_READ', 'WEB_LOG_READ', 'LOGIN_LOG_READ'], ALL_TABS],
    ['+ 댓글 권한은 탭을 더하지 않는다', ['OPS_READ', 'SYS_LOG_READ', 'WEB_LOG_READ', 'LOGIN_LOG_READ', 'COMMENT_READ_ALL', 'COMMENT_DELETE_ALL'], ALL_TABS],
    ['시스템 로그만', ['SYS_LOG_READ'], ['시스템 로그(감사 보기)', '시스템 로그']],
    ['로그인 이력만', ['LOGIN_LOG_READ'], ['로그인 시도 이력']],
    ['가동 상태만', ['OPS_READ'], ['가동 상태']],
  ])('탭은 그 탭이 부르는 조회 권한이 있을 때만 보이고 순서는 그대로다 — %s', (_label, permissions, tabs) => {
    mocks.permissions = permissions;
    renderHub('');
    expect(tabState()).toEqual(selected(tabs[0]!, tabs));
  });

  it('권한이 없어 숨긴 탭을 주소로 열면 기본 탭(숨겼으면 보이는 첫 탭)을 연다', () => {
    mocks.permissions = ['LOGIN_LOG_READ', 'OPS_READ'];
    renderHub('tab=system');
    expect(tabState()).toEqual(selected('로그인 시도 이력', ['로그인 시도 이력', '가동 상태']));
  });

  it.each([['웹 로그 권한만', ['WEB_LOG_READ']], ['댓글 권한만', ['COMMENT_READ_ALL']]])('보이는 탭이 없으면 탭 목록 대신 권한 안내를 보인다 — %s', (_label, permissions) => {
    mocks.permissions = permissions;
    renderHub('tab=system');
    expect(screen.queryByRole('tablist', { name: '모니터링 허브 영역 선택' })).toBeNull();
    expect(screen.getByText('로그·가동 상태 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('권한을 아직 모르면(사용자 확인 중) 권한 없음이라고 말하지 않는다', () => {
    mocks.permissions = [];
    mocks.authLoading = true;
    renderHub('');
    expect(screen.queryByRole('tablist', { name: '모니터링 허브 영역 선택' })).toBeNull();
    expect(screen.queryByText(/조회 권한이 없습니다/)).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it.each([
    ['tab=security', '시스템 로그(감사 보기)'],
    ['tab=SYSTEM', '시스템 로그'],
    ['tab=login', '로그인 시도 이력'],
    ['tab=observability', '가동 상태'],
    ['tab=health', '가동 상태'],
    ['tab=harness', '시스템 로그(감사 보기)'],
    ['tab=topology', '시스템 로그(감사 보기)'],
    ['tab=policy', '시스템 로그(감사 보기)'],
  ])('`?%s` 는 %s 탭을 연다', (query, label) => {
    renderHub(query);
    expect(tabState()).toEqual(selected(label));
    expect(screen.getByRole('heading', { level: 1, name: label })).toBeInTheDocument();
  });

  it('[H6] 의견 탭은 없다 — `?tab=comments` 는 기본 탭을 연다', () => {
    renderHub('tab=comments');
    expect(tabState()).toEqual(selected('시스템 로그(감사 보기)'));
    expect(screen.queryByRole('tab', { name: /의견/ })).toBeNull();
  });

  it('실제 로그 상세에는 샘플 고지가 없다', async () => {
    renderHub('tab=system');
    fireEvent.click((await screen.findAllByRole('button', { name: /상세 열기/ }))[0]!);
    const detail = await screen.findByRole('region', { name: '선택 항목 상세' });
    expect(within(detail).queryByText(/샘플 데이터/)).toBeNull();
  });

  it('탭 전환은 소문자 탭 값만 남기고 쪽 번호와 다른 쿼리를 버린다', () => {
    renderHub('tab=system&page=3&q=x');
    act(() => fireEvent.click(screen.getByRole('tab', { name: '로그인 시도 이력' })));
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/monitoring/hub?tab=login', { scroll: false });
  });

  it('목록이 없는 탭의 반출 안내 문구', () => {
    renderHub('tab=observability');
    fireEvent.click(screen.getByRole('button', { name: /리포트 스냅샷/ }));
    const modal = screen.getByRole('region', { name: '현재 조회 결과 반출' });
    expect(within(modal).getByText('현재 탭은 목록 데이터가 없어 반출할 수 없습니다. 시스템 로그(감사 보기)·시스템 로그·로그인 시도 이력 탭에서 실행해 주세요.'))
      .toBeInTheDocument();
  });
});
