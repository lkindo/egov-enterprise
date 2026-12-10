import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 실제 등록된 모니터링 탭 목록과 기존 주소의 이동 동작을 확인한다. */
const ALL_TABS = ['시스템 로그(감사 보기)', '시스템 로그', '로그인 시도 이력', '가동 상태'];

const page = (list: unknown[]) => ({ list, total: list.length, totalPage: 1 });

const mocks = vi.hoisted(() => ({
  query: '',
  pathname: '/admin/system/monitoring/hub',
  replace: vi.fn(),
  permissions: [] as string[],
  loading: false,
  audit: vi.fn(),
  system: vi.fn(),
  login: vi.fn(),
  health: vi.fn(),
  cpu: vi.fn(),
  memory: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'u', permissions: mocks.permissions, authorizationVersion: 'v1' }, loading: mocks.loading });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('next/dynamic', () => ({ default: () => function DynamicPanel() { return <div />; } }));
vi.mock('@/services/foundation/system/AuditAdminService', () => ({ auditAdminService: { getAuditLogs: mocks.audit } }));
vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: { getSystemLogs: mocks.system, getLoginLogs: mocks.login },
}));
vi.mock('@/services/foundation/system/MonitoringAdminService', () => ({
  monitoringAdminService: { getHealth: mocks.health, getCpuUsage: mocks.cpu, getMemoryUsage: mocks.memory },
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

/** 조회가 시작될 기회(구독 효과·마이크로태스크)를 넘긴다 — 0회 단언이 너무 일러 통과하지 않게 한다. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const NOTICE_TAIL = '조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = '/admin/system/monitoring/hub';
  mocks.permissions = ['OPS_READ', 'SYS_LOG_READ', 'WEB_LOG_READ', 'LOGIN_LOG_READ'];
  mocks.loading = false;
  mocks.audit.mockResolvedValue(page([]));
  mocks.system.mockResolvedValue(page([{ sysLogSn: 22, srvcNm: 'SYSTEM', methodNm: 'healthCheck', ocrnYmd: '20260815' }]));
  mocks.login.mockResolvedValue(page([]));
  mocks.health.mockResolvedValue({ status: 'UP', components: {} });
  mocks.cpu.mockResolvedValue(1);
  mocks.memory.mockResolvedValue(1);
});

describe('감시 허브 탭과 기존 주소', () => {
  /*
   * 탭은 그 탭을 조회할 수 있거나 지금 연 탭일 때 보인다. 가동 상태 탭은 늘 보인다(그 안의 첨부 정합성 점검 권한을 화면이 읽지 않는다). 네 조회 권한을 모두 가진
   * 사용자의 탭 목록·순서는 권한 거르기와 무관하게 네 탭 그대로다 — 앞 세 줄이 그것을 지킨다.
   */
  it.each([
    ['로그 조회 권한만', ['OPS_READ', 'SYS_LOG_READ', 'WEB_LOG_READ', 'LOGIN_LOG_READ'], '', ALL_TABS],
    ['+ 댓글 전체 조회', ['OPS_READ', 'SYS_LOG_READ', 'WEB_LOG_READ', 'LOGIN_LOG_READ', 'COMMENT_READ_ALL'], '', ALL_TABS],
    ['+ 댓글 삭제 대행', ['OPS_READ', 'SYS_LOG_READ', 'WEB_LOG_READ', 'LOGIN_LOG_READ', 'COMMENT_READ_ALL', 'COMMENT_DELETE_ALL'], '', ALL_TABS],
    ['시스템 로그 조회만', ['SYS_LOG_READ'], '', ['시스템 로그(감사 보기)', '시스템 로그', '가동 상태']],
    ['로그인 이력 조회만 — 기본 탭은 그대로 둔다', ['LOGIN_LOG_READ'], '', ['시스템 로그(감사 보기)', '로그인 시도 이력', '가동 상태']],
    ['가동 상태 조회만', ['OPS_READ'], 'tab=observability', ['가동 상태']],
    ['웹 로그 조회만(어느 탭도 읽지 않는다)', ['WEB_LOG_READ'], '', ['시스템 로그(감사 보기)', '가동 상태']],
    ['댓글 권한만', ['COMMENT_READ_ALL'], '', ['시스템 로그(감사 보기)', '가동 상태']],
  ])('[M1] 탭 목록은 탭별 권한과 지금 연 탭으로 정한다 — %s', (_label, permissions, query, tabs) => {
    mocks.permissions = permissions;
    renderHub(query);
    const active = query === 'tab=observability' ? '가동 상태' : '시스템 로그(감사 보기)';
    expect(tabState()).toEqual(selected(active, tabs));
    const readsActiveTab = active === '가동 상태' ? permissions.includes('OPS_READ') : permissions.includes('SYS_LOG_READ');
    if (readsActiveTab) expect(screen.queryByText(new RegExp(NOTICE_TAIL))).toBeNull();
    else expect(screen.getByText(`${active} ${NOTICE_TAIL}`)).toBeInTheDocument();
  });

  // 메뉴 '시스템 상태 모니터링'(`?tab=observability`)은 쿼리를 뗀 경로로 노출을 판정해 OPS_READ 가 없어도 보인다 — 그 자리에서 안내한다.
  it('[M2] 가동 상태 조회 권한 없이 `?tab=observability` 로 들어오면 그 탭을 연 채 조회 없이 안내한다', async () => {
    mocks.permissions = ['SYS_LOG_READ'];
    renderHub('tab=observability');
    await settle();

    expect(tabState()).toEqual(selected('가동 상태', ['시스템 로그(감사 보기)', '시스템 로그', '가동 상태']));
    expect(screen.getByRole('heading', { level: 1, name: '가동 상태' })).toBeInTheDocument();
    expect(screen.getByText(`가동 상태 ${NOTICE_TAIL}`)).toBeInTheDocument();
    expect(screen.queryByText('서버 상태 정보를 가져오지 못했습니다')).toBeNull();
    for (const call of [mocks.health, mocks.cpu, mocks.memory, mocks.audit, mocks.system]) expect(call).not.toHaveBeenCalled();
  });

  it('[M2] 로그인 이력 조회 권한 없이 `?tab=login` 으로 들어오면 그 탭을 연 채 로그인 이력을 조회하지 않고 안내한다', async () => {
    mocks.permissions = ['SYS_LOG_READ'];
    renderHub('tab=login');
    await settle();

    expect(tabState()).toEqual(selected('로그인 시도 이력', ['시스템 로그(감사 보기)', '시스템 로그', '로그인 시도 이력', '가동 상태']));
    expect(screen.getByText(`로그인 시도 이력 ${NOTICE_TAIL}`)).toBeInTheDocument();
    for (const call of [mocks.login, mocks.audit, mocks.system]) expect(call).not.toHaveBeenCalled();
  });

  it('권한을 확인하는 동안에는 권한 안내 대신 빈 자리만 두고 조회하지 않는다', async () => {
    mocks.permissions = [];
    mocks.loading = true;
    renderHub('');
    await settle();

    expect(screen.queryByText(new RegExp(NOTICE_TAIL))).toBeNull();
    expect(screen.getByRole('tabpanel').querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(mocks.audit).not.toHaveBeenCalled();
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
