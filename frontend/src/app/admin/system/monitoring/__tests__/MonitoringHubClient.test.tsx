import { Component, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import MonitoringHubClient from '../MonitoringHubClient';

// [허브 분해 H6] 댓글 탭의 시험(검색 없음·확인 후 영구 삭제·동기 선점·삭제 대행 권한 표시)은 댓글 기능의 독립 화면 시험으로 옮겼다
//   (src/app/admin/system/comments/__tests__/CommentModerationClient.test.tsx). 이 허브에는 댓글 탭이 없다.

const mocks = vi.hoisted(() => ({
  query: '',
  replace: vi.fn(),
  audit: vi.fn(),
  system: vi.fn(),
  login: vi.fn(),
  health: vi.fn(),
  cpu: vi.fn(),
  memory: vi.fn(),
  integrity: vi.fn(),
}));

const READ_ONLY_PERMISSIONS = ['OPS_READ', 'SYS_LOG_READ', 'LOGIN_LOG_READ', 'FILE_AUDIT'];
const auth = vi.hoisted(() => ({ permissions: [] as string[], version: 'v1' }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: auth.version }, loading: false }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/system/monitoring',
  useSearchParams: () => new URLSearchParams(mocks.query),
}));

// 차트 대역은 받은 라벨·제목·점 수를 data 속성으로 남긴다 — 탭마다 어떤 차트가 그려지는지 본다.
vi.mock('next/dynamic', () => ({
  default: () => function DynamicPanel({ label, title, data }: { label?: string; title?: string; data?: unknown[] }) {
    return <div data-testid="dynamic-panel" data-chart={label ?? title} data-points={data?.length}>동적 관측 패널</div>;
  },
}));

vi.mock('@/lib/hooks/use-debounced-value', () => ({
  useDebouncedValue: (value: string) => value,
}));

vi.mock('@/services/foundation/system/AuditAdminService', () => ({
  auditAdminService: { getAuditLogs: mocks.audit },
}));

vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: {
    getSystemLogs: mocks.system,
    getLoginLogs: mocks.login,
  },
}));

vi.mock('@/services/foundation/system/MonitoringAdminService', () => ({
  monitoringAdminService: {
    getHealth: mocks.health,
    getCpuUsage: mocks.cpu,
    getMemoryUsage: mocks.memory,
  },
}));

vi.mock('@/services/foundation/system/AttachmentIntegrityService', () => ({
  attachmentIntegrityService: { scan: mocks.integrity },
}));

vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title, highlight, actions }: any) => (
    <header><span>{title} {highlight}</span>{actions}</header>
  ),
}));

// 반출 대역은 받은 속성을 남기고 잠금(disabled)을 단추에 옮긴다 — 머리글·행 값과 잠김 여부를 본다.
const exported = vi.hoisted(() => ({ props: undefined as { headers: unknown[]; data: Record<string, unknown>[] } | undefined }));
vi.mock('@/app/components/ui/data-export-excel', () => ({
  DataExportExcel: (props: any) => {
    exported.props = props;
    return <button type="button" disabled={props.disabled}>{props.filename} {props.data.length}건 반출</button>;
  },
}));

vi.mock('@/app/components/ui/standard-modal', () => ({
  StandardModal: ({ isOpen, title, children }: any) => isOpen
    ? <section aria-label={title}>{children}</section>
    : null,
}));

vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, onRowClick, onRetry, pagination, rowActionLabel, emptyMessage }: any) => (
    <div>
      {data.length === 0 && <p role="status">{emptyMessage}</p>}
      <table>
        <tbody>
          {data.map((item: any, rowIndex: number) => {
            const actionLabel = typeof rowActionLabel === 'function'
              ? rowActionLabel(item, rowIndex)
              : rowActionLabel;
            return (
              <tr key={rowIndex}>
                {columns.map((column: any, columnIndex: number) => (
                  <td key={columnIndex}>{column.accessor(item)}</td>
                ))}
                {onRowClick && (
                  <td>
                    <button type="button" aria-label={actionLabel} onClick={() => onRowClick(item)}>
                      {actionLabel}
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <button type="button" onClick={onRetry}>목록 재시도</button>
      <button type="button" onClick={() => pagination.onPageChange(2)}>다음 페이지</button>
    </div>
  ),
}));

// 상태 카드는 실제 부품을 그린다 — 받은 상태값이 아니라 사용자가 읽는 문구('상태 미확인' 등)를 본다. 탭 단추만 대역이다.
vi.mock('../components/MonitoringPanels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/MonitoringPanels')>();
  return {
    ...actual,
    NavButton: ({ label, active, onClick }: any) => (
      <button type="button" role="tab" aria-selected={active} onClick={onClick}>{label}</button>
    ),
  };
});

/** 이름표(label)로 실제 상태 카드를 찾는다 — 카드 안에서 그 구성요소의 상태 문구를 읽는다. */
const statusCard = (label: string) => screen.getByText(label, { selector: 'p' }).parentElement!.parentElement!;
const findStatusCard = async (label: string) => (await screen.findByText(label, { selector: 'p' })).parentElement!.parentElement!;

const auditRow = {
  sysLogSn: 11,
  srvcNm: 'AUTH',
  methodNm: 'authorize',
  ocrnYmd: '20260815',
};
const systemRow = {
  sysLogSn: 22,
  srvcNm: 'SYSTEM',
  methodNm: 'healthCheck',
  ocrnYmd: '20260815',
};
const loginRow = {
  lgnSn: 33,
  loginId: 'admin',
  loginMthd: 'PASSWORD',
  creatDt: '2026-08-15',
};

function page(list: unknown[]) {
  return { list, total: list.length, totalPage: 2 };
}

function renderHub(query = '', client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
})) {
  mocks.query = query;
  const tree = () => (
    <QueryClientProvider client={client}>
      <MonitoringHubClient />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, client, rerenderHub: () => view.rerender(tree()) };
}

/**
 * 같은 인스턴스에 권한이 바뀐 사용자를 넣는다 — AuthContext 는 권한 버전이 바뀌면 캐시를 비우고(재마운트 없이) 새 사용자를 넣는다.
 */
function changePermissions(hub: ReturnType<typeof renderHub>, permissions: string[], version: string) {
  auth.permissions = permissions;
  auth.version = version;
  act(() => hub.client.clear());
  hub.rerenderHub();
}

describe('MonitoringHubClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    exported.props = undefined;
    auth.permissions = READ_ONLY_PERMISSIONS;
    auth.version = 'v1';
    mocks.query = '';
    mocks.audit.mockResolvedValue(page([auditRow]));
    mocks.system.mockResolvedValue(page([systemRow]));
    mocks.login.mockResolvedValue(page([loginRow]));
    // 기본 백엔드의 health 응답에는 redis 구성요소가 없다.
    mocks.health.mockResolvedValue({
      status: 'UP',
      components: { db: { status: 'UP' } },
    });
    mocks.cpu.mockResolvedValue(12.34);
    mocks.memory.mockResolvedValue(45.67);
    mocks.integrity.mockResolvedValue({ checked: 0, missing: 0, samples: [], storageRoot: '/srv/uploads', storedFilesChecked: 0, orphanCandidates: 0, undecidable: 0, orphanSamples: [] });
  });

  it('감사 보기도 전체 시스템 로그를 표시하며 보안 전용 분류가 없음을 알린다', async () => {
    mocks.audit.mockResolvedValue(page([auditRow, systemRow]));
    renderHub('tab=security');

    expect(await screen.findByText('AUTH')).toBeInTheDocument();
    expect(screen.getByText('SYSTEM')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '시스템 로그(감사 보기)' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('시스템 로그 탭과 같은 전체 데이터이며 보안 전용 분류를 제공하지 않습니다.')).toBeInTheDocument();
    expect(mocks.audit).toHaveBeenCalledWith({ page: 1, size: 50, searchKeyword: '' });
    expect(mocks.system).not.toHaveBeenCalled();
  });

  it('로그인 이력은 성공·실패·미상 시도를 구분하며 세 종류를 모두 보존한다', async () => {
    mocks.login.mockResolvedValue(page([
      { ...loginRow, lgnSn: 31, loginId: '성공 계정', errOccrrAt: 'N' },
      { ...loginRow, lgnSn: 32, loginId: '실패 입력', errOccrrAt: 'Y' },
      { ...loginRow, lgnSn: 33, loginId: '미상 기록', errOccrrAt: null },
    ]));
    renderHub('tab=login');

    await screen.findByText('성공 계정');
    for (const [id, result] of [['성공 계정', '성공'], ['실패 입력', '실패'], ['미상 기록', '결과 미상']] as const) {
      expect(within(screen.getByText(id).closest('tr')!).getByText(result)).toBeInTheDocument();
    }
    expect(screen.getByRole('tab', { name: '로그인 시도 이력' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('성공·실패·결과 미상 로그인 시도를 조회합니다. 성공 로그인 통계와 집계 범위가 다릅니다.')).toBeInTheDocument();
  });

  /**
   * 조회 조건 입력의 접근 이름(KeywordFilter 의 label).
   *
   * [2026-08-29] 라벨이 **탭마다 다르다.** 종전에는 세 탭이 '서비스명 · 메서드 · 계정' 하나를
   * 공유했는데, 서버 술어는 탭마다 다르다 — SECURITY·SYSTEM 은 /logs/system 의
   * `srvcNm OR dmndId`, LOGIN 은 /logs/login 의 `userId OR lgnIpAddr` 다. 어느 탭에서도
   * 메서드·계정으로는 걸리지 않았고, 로그인 탭에서는 서비스명조차 축이 아니었다.
   * 라벨이 술어와 어긋나면 빈 결과가 "그 계정 기록이 없다" 로 오독된다.
   */
  const LOG_SEARCH_LABEL = '서비스명 · 요청ID';
  const LOGIN_SEARCH_LABEL = '로그인 ID · 접속 IP';

  it.each([
    ['', mocks.audit, 'authorize', LOG_SEARCH_LABEL],
    ['tab=system', mocks.system, 'healthCheck', LOG_SEARCH_LABEL],
    ['tab=login', mocks.login, 'PASSWORD', LOGIN_SEARCH_LABEL],
  ])('loads, selects, searches and pages a list tab (%s)', async (query, service, rowText, searchLabel) => {
    renderHub(query);

    expect(await screen.findByText(rowText)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /상세 열기/ }));
    // [2026-08-25 A1 이행] 우측 3열 패널이 표 아래 상세 섹션으로 바뀌었다.
    expect(screen.getByRole('region', { name: '선택 항목 상세' })).toBeInTheDocument();

    // 조회 시점이 타이핑 디바운스에서 `조회` 제출로 바뀌었다 — 입력만으로는 재조회되지 않는다.
    fireEvent.change(screen.getByRole('textbox', { name: searchLabel }), {
      target: { value: 'needle' },
    });
    expect(service).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(service).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(mocks.replace).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '현재 탭 새로고침' }));
    fireEvent.click(screen.getByRole('button', { name: '리포트 스냅샷' }));
    expect(screen.getByRole('region', { name: '현재 조회 결과 반출' }))
      .toHaveTextContent('1건 반출');
  });

  // 조건 없이 비면 기록 자체가 없다는 첫 사용 문구, 검색어로 비면 검색어를 인용한다(G15) — 조건 없는 0건이 조건을 암시하지 않는다.
  it.each([
    ['', mocks.audit, '기록된 감사 로그가 없습니다.', LOG_SEARCH_LABEL],
    ['tab=system', mocks.system, '기록된 시스템 로그가 없습니다.', LOG_SEARCH_LABEL],
    ['tab=login', mocks.login, '기록된 로그인 시도 이력이 없습니다.', LOGIN_SEARCH_LABEL],
  ])('빈 목록 문구는 조건 적용 여부를 가른다 (%s)', async (query, service, firstUse, searchLabel) => {
    service.mockResolvedValue(page([]));
    renderHub(query);

    expect(await screen.findByText(firstUse)).toBeInTheDocument();
    expect(screen.queryByText(/조회 조건에 해당하는/)).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: searchLabel }), { target: { value: 'needle' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    expect(await screen.findByText('"needle"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(firstUse)).toBeNull();
  });

  // [허브 분해 H6] 댓글 탭은 댓글 기능의 독립 화면으로 옮겼다. 종전 주소는 없는 탭을 그리지 않고 기본 탭으로 떨어진다.
  it('[H6] 댓글 탭은 없다 — `?tab=comments` 는 기본 탭을 연다', () => {
    renderHub('tab=comments');
    expect(screen.queryByRole('tab', { name: /의견/ })).toBeNull();
    expect(screen.getByRole('tab', { name: '시스템 로그(감사 보기)' })).toHaveAttribute('aria-selected', 'true');
  });

  // [2026-11-08 URL 상태 소급 확인] 페이지를 바꿔도 주소의 원래 tab·page 를 옮기지 않는다 — 화면이 연 탭(기본 탭이면 지운다)과
  //   1 이상의 정수 쪽으로 싣는다. 종전에는 `?tab=bogus` 를 그대로 다시 실었다.
  it.each([
    ['tab=bogus&page=2.5', 'page=2'],
    ['tab=SYSTEM', 'page=2&tab=system'],
    ['tab=security', 'page=2'],
  ])('페이지를 바꿀 때 주소에는 화면이 연 탭만 싣는다 (%s)', async (query, expected) => {
    renderHub(query);
    fireEvent.click(await screen.findByRole('button', { name: '다음 페이지' }));
    const target = new URL(String(mocks.replace.mock.calls.at(-1)?.[0]), 'http://localhost');
    expect(target.pathname).toBe('/admin/system/monitoring');
    expect([...target.searchParams].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('&')).toBe(expected);
  });

  it('기본 탭으로 바꾸면 주소에서 tab 과 page 를 모두 지운다', async () => {
    renderHub('tab=system&page=3');
    fireEvent.click(await screen.findByRole('tab', { name: '시스템 로그(감사 보기)' }));
    expect(mocks.replace.mock.calls.at(-1)?.[0]).toBe('/admin/system/monitoring');
  });

  // 표 대역은 늘 2쪽을 넘기므로, 화면이 주소의 page 를 정수로 읽는지는 첫 조회의 쪽 번호로 본다(Codex 15차).
  it.each(['2.5', 'Infinity', '1e3'])('형식이 아닌 page(%s)로 들어오면 1쪽을 조회한다', async (value) => {
    renderHub(`page=${value}`);
    await waitFor(() => expect(mocks.audit).toHaveBeenCalled());
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }));
  });

  it('shows honest actuator failure state and retries health collection', async () => {
    mocks.health.mockRejectedValueOnce(new Error('actuator unavailable'));
    renderHub('tab=observability');

    expect(await screen.findByRole('alert')).toHaveTextContent('서버 상태 정보를 가져오지 못했습니다');
    expect(within(statusCard('API 서버')).getByText('상태 미확인')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(mocks.health).toHaveBeenCalledTimes(2));
  });

  // 배너는 실패한 health 조회만 말한다 — CPU·메모리는 따로 조회해 값이 없으면 게이지가 '측정값 없음'을 그린다.
  it('health 실패 배너는 CPU·메모리 수치를 불신하라고 하지 않고 내부 경로를 보이지 않는다', async () => {
    mocks.health.mockRejectedValueOnce(new Error('actuator unavailable'));
    renderHub('tab=observability');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('다시 시도하거나 운영 담당자에게 알려 주세요.');
    expect(alert).not.toHaveTextContent(/CPU|메모리|실측값/);
    expect(alert).not.toHaveTextContent(/actuator|`/);
  });

  // 갱신이 실패하면 남아 있는 이전 응답(UP)으로 지시등을 그리지 않는다 — '상태 미확인' 제목과 한 화면에서 어긋난다.
  it('UP 을 받은 뒤 갱신이 실패하면 상태 카드는 이전 UP 대신 상태 미확인이라고 말한다', async () => {
    renderHub('tab=observability');
    expect(await within(await findStatusCard('API 서버')).findByText('UP')).toBeInTheDocument();

    mocks.health.mockRejectedValue(new Error('actuator unavailable'));
    fireEvent.click(screen.getByRole('button', { name: '현재 탭 새로고침' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('서버 상태 정보를 가져오지 못했습니다');
    for (const label of ['API 서버', '데이터베이스']) {
      const card = statusCard(label);
      expect(within(card).getByText('상태 미확인')).toBeInTheDocument();
      expect(within(card).queryByText('UP')).toBeNull();
      expect(within(card).queryByText('UNKNOWN')).toBeNull();
    }
    expect(screen.getByText('시스템 상태 미확인')).toBeInTheDocument();
  });

  // 앱 전역 QueryClient 는 첫 조회의 5xx 를 오류 경계로 올린다. health 실패는 관측 패널이 배너로 알리므로 허브 전체를 바꾸지 않는다.
  it('첫 health 조회가 5xx 로 실패해도 허브를 오류 경계로 바꾸지 않고 배너로 알린다', async () => {
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.state.failed ? <p>오류 경계</p> : this.props.children; }
    }
    mocks.health.mockRejectedValue(Object.assign(new Error('HTTP 500'), { response: { status: 500 } }));
    mocks.query = 'tab=observability';
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <Boundary><MonitoringHubClient /></Boundary>
      </QueryClientProvider>,
    );

    // 앱 QueryClient 는 5xx 를 한 번 다시 보낸 뒤(기본 지연 1초) 실패를 확정한다.
    expect(await screen.findByRole('alert', {}, { timeout: 4000 })).toHaveTextContent('서버 상태 정보를 가져오지 못했습니다');
    expect(screen.queryByText('오류 경계')).toBeNull();
    expect(within(statusCard('API 서버')).getByText('상태 미확인')).toBeInTheDocument();
  });

  // 기본 백엔드에는 Redis 가 없다 — 응답에 없는 구성요소를 늘 '미확인' 카드로 그리면 정상(UP) 제목과 한 화면에서 어긋난다.
  it('health 응답에 redis 가 없으면 Redis 카드를 그리지 않고 두 카드로 격자를 채운다', async () => {
    renderHub('tab=observability');

    const apiCard = await findStatusCard('API 서버');
    expect(await within(apiCard).findByText('UP')).toBeInTheDocument();
    expect(within(statusCard('데이터베이스')).getByText('UP')).toBeInTheDocument();
    expect(screen.queryByText(/Redis/)).toBeNull();
    expect(apiCard.parentElement).toHaveClass('md:grid-cols-2');
    expect(apiCard.parentElement).not.toHaveClass('md:grid-cols-3');
  });

  it('health 응답에 redis 가 있으면 그 실제 상태로 Redis 카드를 그린다', async () => {
    mocks.health.mockResolvedValue({
      status: 'UP',
      components: { db: { status: 'UP' }, redis: { status: 'DOWN' } },
    });
    renderHub('tab=observability');

    const redisCard = await findStatusCard('Redis 캐시');
    expect(await within(redisCard).findByText('DOWN')).toBeInTheDocument();
    expect(redisCard.parentElement).toHaveClass('md:grid-cols-3');
  });

  // 탭 패널 안의 두 구획은 형제다 — 화면 제목(h1) 아래 같은 단계로 읽혀야 제목 탐색이 단계를 건너뛰지 않는다.
  it('가동 상태 탭의 두 구획 제목은 모두 h2 다', async () => {
    renderHub('tab=observability');

    expect(await screen.findByRole('heading', { level: 2, name: '첨부 정합성 (DB ↔ 저장소)' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 2, name: /^시스템 상태: 정상/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
    expect(screen.queryByRole('heading', { level: 4 })).toBeNull();
  });

  /*
   * DB↔저장소 드리프트는 정상 운영에서도 생긴다. 문제는 어긋났을 때 알 방법이 없어
   * 사용자가 깨진 이미지로 먼저 발견했다는 점이다. 이 화면이 그것을 먼저 보여준다.
   */
  it('점검을 누르기 전에는 저장소를 훑지 않는다', async () => {
    renderHub('tab=observability');
    await screen.findByRole('button', { name: '점검 실행' });

    // 전량 스캔이 배경에서 주기적으로 돌면 진단이 그 자체로 부하가 된다.
    expect(mocks.integrity).not.toHaveBeenCalled();
  });

  // 단추의 disabled 와 aria-busy 는 같은 상태로 묶는다(use-single-flight 관례).
  it('점검이 도는 동안 단추는 잠기고 aria-busy 로 진행 중임을 알린다', async () => {
    mocks.integrity.mockReturnValue(new Promise(() => {}));
    renderHub('tab=observability');

    const idle = await screen.findByRole('button', { name: '점검 실행' });
    expect(idle).not.toHaveAttribute('aria-busy');
    fireEvent.click(idle);

    const running = await screen.findByRole('button', { name: '점검 중…' });
    expect(running).toBeDisabled();
    expect(running).toHaveAttribute('aria-busy', 'true');
  });

  it('어긋난 첨부가 있으면 건수와 조치 대상을 알린다', async () => {
    mocks.integrity.mockResolvedValue({
      checked: 120,
      missing: 2,
      samples: ['atchFileSn=7 seq=1 path=general/2026/a.png'],
      storageRoot: '/srv/uploads',
      storedFilesChecked: 118,
      orphanCandidates: 0,
      undecidable: 0,
      orphanSamples: [],
    });
    renderHub('tab=observability');

    fireEvent.click(screen.getByRole('button', { name: '점검 실행' }));

    const alert = await screen.findByText(/저장소에 없습니다/);
    expect(alert).toHaveTextContent('120');
    expect(alert).toHaveTextContent('2');
    // 조치하려면 어느 파일인지 특정할 수 있어야 한다.
    expect(screen.getByText('atchFileSn=7 seq=1 path=general/2026/a.png')).toBeInTheDocument();
  });

  /**
   * [2026-08-29] 역방향(저장소 → DB) census.
   *
   * ⚠ 이 화면의 숫자는 사람이 **파일을 지우는** 근거가 된다. 그래서 두 가지를 고정한다:
   *   ① 확정이 아니라 **후보**라고 말하는가 — 커밋 전 업로드와 진짜 고아는 저장소에서 같은
   *      모습이라, 확정처럼 말하면 살아 있는 업로드를 지우게 한다.
   *   ② **어느 트리를 본 결과인지** 말하는가 — 저장소 경로 기본값이 상대 경로라 프로세스
   *      작업 디렉터리에 따라 다른 트리를 본다(실제로 이 저장소에 루트가 둘 있다).
   */
  it('고아 후보를 확정이 아니라 후보로 말하고 훑은 저장소를 밝힌다', async () => {
    mocks.integrity.mockResolvedValue({
      checked: 10,
      missing: 0,
      samples: [],
      storageRoot: '/srv/uploads',
      storedFilesChecked: 12,
      orphanCandidates: 2,
      undecidable: 1,
      orphanSamples: ['고아 후보: general/7/ghost.png', '판정 불가(구 키 형식 디렉터리): general/FILE_0001'],
    });
    renderHub('tab=observability');

    fireEvent.click(screen.getByRole('button', { name: '점검 실행' }));

    expect(await screen.findByText(/커밋되지 않은 파일일 수 있습니다/)).toBeInTheDocument();
    expect(screen.getByText('/srv/uploads')).toBeInTheDocument();
    expect(screen.getByText('고아 후보: general/7/ghost.png')).toBeInTheDocument();
    // 판정 불가를 고아로 합산해 말하면 사람이 지울 대상을 과장해서 읽는다.
    expect(screen.getByText('판정 불가(구 키 형식 디렉터리): general/FILE_0001')).toBeInTheDocument();
  });

  it('정상이면 정상이라고 말한다 — 침묵으로 대신하지 않는다', async () => {
    mocks.integrity.mockResolvedValue({ checked: 120, missing: 0, samples: [], storageRoot: '/srv/uploads', storedFilesChecked: 0, orphanCandidates: 0, undecidable: 0, orphanSamples: [] });
    renderHub('tab=observability');

    fireEvent.click(screen.getByRole('button', { name: '점검 실행' }));

    expect(await screen.findByText(/모두 저장소에 실물이 있습니다/)).toHaveTextContent('120');
  });

  it('점검 실패를 정상으로 위장하지 않는다', async () => {
    mocks.integrity.mockRejectedValue(new Error('boom'));
    renderHub('tab=observability');

    fireEvent.click(screen.getByRole('button', { name: '점검 실행' }));

    expect(await screen.findByText(/점검을 실행하지 못했습니다/)).toBeInTheDocument();
  });

  // 앱 전역 QueryClient 는 첫 조회의 5xx 를 오류 경계로 올린다. 점검 실패는 관측 패널이 인라인으로 알리므로 허브 전체를 바꾸지 않는다.
  it('첫 점검이 5xx 로 실패해도 허브를 오류 경계로 바꾸지 않고 인라인으로 알린다', async () => {
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.state.failed ? <p>오류 경계</p> : this.props.children; }
    }
    mocks.integrity.mockRejectedValue(Object.assign(new Error('HTTP 503'), { response: { status: 503 } }));
    mocks.query = 'tab=observability';
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <Boundary><MonitoringHubClient /></Boundary>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '점검 실행' }));

    expect(await screen.findByText(/점검을 실행하지 못했습니다/)).toBeInTheDocument();
    expect(screen.queryByText('오류 경계')).toBeNull();
  });

  // 인프라 구성도 탭은 계측 소스 없이 늘 빈 화면이라 네트워크 모니터링과 함께 걷었다.
  //   예전 주소는 없는 탭을 그리지 않고 기본 탭으로 떨어진다.
  it('퇴역한 인프라 구성도 탭 주소는 기본 탭으로 떨어지고 탭 목록에 없다', () => {
    renderHub('tab=topology');
    expect(screen.queryByRole('tab', { name: /인프라 구성도/ })).toBeNull();
    expect(screen.getByRole('tab', { name: '시스템 로그(감사 보기)' })).toHaveAttribute('aria-selected', 'true');
  });

  /*
   * 시스템 상태는 받은 health 응답과 받은 시각만 말한다. 조회 중·실패는 장애 단정(점검 필요)도
   * 근거 없는 최상급(최적 상태)도 아니다.
   */
  it('health 응답이 UP 이면 받은 시각과 함께 정상이라고 말하고 최상급 표현을 쓰지 않는다', async () => {
    renderHub('tab=observability');

    const headline = await screen.findByText((text) => text.startsWith('시스템 상태: 정상 (health 응답 UP, ') && text.endsWith(' 기준)'));
    expect(headline.textContent).toMatch(/UP, \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 기준\)$/);
    expect(screen.queryByText(/최적 상태|코어 엔진/)).toBeNull();
  });

  it('health 조회가 실패하면 점검 필요로 단정하지 않고 상태 미확인이라고 말한다', async () => {
    mocks.health.mockRejectedValueOnce(new Error('actuator unavailable'));
    renderHub('tab=observability');

    await screen.findByRole('alert');
    expect(screen.getByText('시스템 상태 미확인')).toBeInTheDocument();
    expect(screen.queryByText(/점검 필요/)).toBeNull();
  });

  it('UP 이 아닌 health 응답은 받은 상태 그대로 점검 필요라고 말한다', async () => {
    mocks.health.mockResolvedValue({ status: 'DOWN', components: {} });
    renderHub('tab=observability');

    expect(await screen.findByText('시스템 상태: 점검 필요 (health 응답: DOWN)')).toBeInTheDocument();
  });

  it('가동 상태 탭에는 고정 배열 표본과 샘플 배지가 없다', async () => {
    renderHub('tab=observability');

    await screen.findByText((text) => text.startsWith('시스템 상태: 정상'));
    expect(screen.queryByText('추세 · 다차원 상태(미연동)')).toBeNull();
    expect(screen.queryByText('샘플 데이터')).toBeNull();
    // 이 탭의 차트는 실측 게이지 둘뿐이다.
    expect(screen.getAllByTestId('dynamic-panel').map((chart) => chart.dataset.chart)).toEqual(['CPU 사용률', '메모리 사용률']);
  });

  it('실제 로그 기록의 상세에는 샘플 데이터 고지를 붙이지 않는다', async () => {
    renderHub('tab=system');
    fireEvent.click((await screen.findAllByRole('button', { name: /상세 열기/ }))[0]!);

    const detail = await screen.findByRole('region', { name: '선택 항목 상세' });
    expect(within(detail).queryByText('샘플 데이터')).toBeNull();
  });

  /*
   * 탭별 권한. 탭은 그 탭을 조회할 수 있거나 지금 연 탭일 때 보이고(가동 상태 탭은 늘 보인다), 목록·지표는 읽을 수 있는 활성 탭에서만 조회한다.
   * 숨김과 안내는 화면의 노출 판정이다 — 자료는 서버가 요청마다 거부한다.
   */
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const STATUS_NOTICE = '가동 상태 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.';

  // 점검은 상태 조회(OPS_READ)와 따로 주어지는 권한이다 — 탭은 열어 두고 FILE_AUDIT 이 있을 때 점검 버튼을 보인다.
  it('[M4] 가동 상태 조회 권한이 없어도 FILE_AUDIT 이 있으면 점검 칸을 실행할 수 있다', async () => {
    auth.permissions = ['SYS_LOG_READ', 'FILE_AUDIT'];
    renderHub('tab=observability');

    fireEvent.click(await screen.findByRole('button', { name: '점검 실행' }));
    await waitFor(() => expect(mocks.integrity).toHaveBeenCalledTimes(1));

    expect(screen.getByText(STATUS_NOTICE)).toBeInTheDocument();
    // 지표를 조회하지 않았으므로 조회 실패라고 말하지 않는다.
    expect(screen.queryByText('서버 상태 정보를 가져오지 못했습니다')).toBeNull();
    expect(screen.queryAllByTestId('dynamic-panel')).toHaveLength(0);
    expect(screen.queryByText('시스템 상태 미확인')).toBeNull();
    for (const call of [mocks.health, mocks.cpu, mocks.memory]) expect(call).not.toHaveBeenCalled();
  });

  it('[M5] 가동 상태 조회만 가진 사용자는 지표는 보고 첨부 정합성 점검 실행 버튼은 숨긴다', async () => {
    auth.permissions = ['OPS_READ'];
    renderHub('tab=observability');

    expect(await screen.findByText((text) => text.startsWith('시스템 상태: 정상'))).toBeInTheDocument();
    expect(screen.getAllByTestId('dynamic-panel').map((chart) => chart.dataset.chart)).toEqual(['CPU 사용률', '메모리 사용률']);
    expect(screen.queryByRole('button', { name: '점검 실행' })).toBeNull();
    expect(screen.getByText('첨부 정합성 점검 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '첨부 정합성 (DB ↔ 저장소)' })).toBeInTheDocument();
    expect(screen.queryByText(STATUS_NOTICE)).toBeNull();
  });

  it('첨부 정합성 점검이 403 으로 거부되면 일시 오류 재시도 대신 권한 안내를 보인다', async () => {
    auth.permissions = ['OPS_READ', 'FILE_AUDIT'];
    mocks.integrity.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { response: { status: 403 } }));
    renderHub('tab=observability');

    fireEvent.click(await screen.findByRole('button', { name: '점검 실행' }));

    expect(await screen.findByText('첨부 정합성 점검 권한이 없습니다. 시스템 관리자에게 문의해 주세요.')).toBeInTheDocument();
    expect(screen.queryByText(/점검을 실행하지 못했습니다/)).toBeNull();
  });

  // 앱 QueryClient(전역 자리표시 규칙)로 본다 — 권한 버전이 바뀌어 캐시를 비워도 관찰자는 직전 쪽을 자리표시로 쥐고 있다.
  it('[M6] 보던 탭의 조회 권한이 회수되면 그 탭을 둔 채 목록·새로고침을 거두고 다시 조회하지 않는다', async () => {
    const hub = renderHub('tab=system', createAppQueryClient());
    expect(await screen.findByText('healthCheck')).toBeInTheDocument();
    expect(mocks.system).toHaveBeenCalledTimes(1);

    changePermissions(hub, ['OPS_READ', 'LOGIN_LOG_READ'], 'v2');
    await settle();

    expect(screen.getByRole('tab', { name: '시스템 로그' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('healthCheck')).toBeNull();
    // 조회 조건 영역은 목록 탭이면 읽을 수 없어도 남는다(아래 접힘 상태 사례).
    expect(screen.getByRole('textbox', { name: LOG_SEARCH_LABEL })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '현재 탭 새로고침' })).toBeNull();
    expect(screen.getByText('시스템 로그 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toBeInTheDocument();
    expect(mocks.system).toHaveBeenCalledTimes(1);
  });

  it('[M7] 리포트 안내는 조회 권한이 있는 목록 탭 이름만 말한다', () => {
    auth.permissions = ['OPS_READ', 'LOGIN_LOG_READ'];
    renderHub('tab=observability');

    fireEvent.click(screen.getByRole('button', { name: '리포트 스냅샷' }));
    const modal = screen.getByRole('region', { name: '현재 조회 결과 반출' });
    expect(modal).toHaveTextContent('현재 탭은 목록 데이터가 없어 반출할 수 없습니다. 로그인 시도 이력 탭에서 실행해 주세요.');
    expect(modal).not.toHaveTextContent('시스템 로그');
  });

  it.each([
    ['가동 상태 조회만, 기본 탭', ['OPS_READ']],
    ['웹 로그 조회만', ['WEB_LOG_READ']],
  ])('[M8] 리포트할 목록 탭이 없으면 리포트 단추를, 읽을 수 없는 탭에서는 새로고침 단추를 그리지 않는다 — %s', async (_label, permissions) => {
    auth.permissions = permissions;
    renderHub('');
    await settle();

    expect(screen.queryByRole('button', { name: '리포트 스냅샷' })).toBeNull();
    expect(screen.queryByRole('button', { name: '현재 탭 새로고침' })).toBeNull();
  });

  it('[M9] 활성 탭을 읽을 수 없으면 새로고침 단추가 없고 그 목록을 조회하지 않는다', async () => {
    auth.permissions = ['LOGIN_LOG_READ'];
    renderHub('');
    await settle();

    expect(screen.queryByRole('button', { name: '현재 탭 새로고침' })).toBeNull();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(screen.getByText('시스템 로그(감사 보기) 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toBeInTheDocument();
  });

  // 셸은 조회 조건의 저장한 접힘 상태를 마운트 때 한 번 복원한다 — 읽을 수 없는 목록 탭에서 조건 영역을 빼면 읽을 수 있는 탭으로 옮겼을 때 복원되지 않는다.
  it('읽을 수 없는 기본 탭으로 들어와도 조회 조건 영역이 있어 저장한 접힘 상태가 복원되고, 읽을 수 있는 탭으로 옮겨도 유지된다', async () => {
    window.localStorage.setItem('work-list-filter-open:system-monitoring', 'false');
    try {
      auth.permissions = ['LOGIN_LOG_READ'];
      const hub = renderHub('');
      await settle();
      const filter = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
      expect(filter.open).toBe(false);

      mocks.query = 'tab=login';
      hub.rerenderHub();
      await settle();
      expect(screen.getByRole('tab', { name: '로그인 시도 이력' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('work-list-filter')).toBe(filter);
      expect(filter.open).toBe(false);
    } finally {
      window.localStorage.removeItem('work-list-filter-open:system-monitoring');
    }
  });

  it('리포트 창은 단추와 같은 수명이다 — 리포트할 탭이 사라지면 닫히고, 권한이 돌아와도 저절로 다시 열리지 않는다', () => {
    const hub = renderHub('tab=observability');
    fireEvent.click(screen.getByRole('button', { name: '리포트 스냅샷' }));
    expect(screen.getByRole('region', { name: '현재 조회 결과 반출' })).toBeInTheDocument();

    changePermissions(hub, ['OPS_READ'], 'v2');
    expect(screen.queryByRole('button', { name: '리포트 스냅샷' })).toBeNull();
    expect(screen.queryByRole('region', { name: '현재 조회 결과 반출' })).toBeNull();

    changePermissions(hub, READ_ONLY_PERMISSIONS, 'v3');
    expect(screen.getByRole('button', { name: '리포트 스냅샷' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '현재 조회 결과 반출' })).toBeNull();
  });

  /*
   * 리포트 반출은 지금 조회 조건의 행만 낸다. 쪽을 옮긴 뒤 응답 전에는 직전 쪽 행이 자리표시로 보이고, 다시 읽기에 실패하면 남은 행이
   * 보인다 — 그 행을 '현재 페이지'로 내보내지 않게 잠근다.
   */
  const reportExportButton = () => within(screen.getByRole('region', { name: '현재 조회 결과 반출' })).getByRole('button', { name: /건 반출$/ });

  // 앱 QueryClient(전역 자리표시 규칙)로 본다 — 새 쪽의 키에는 아직 데이터가 없어 직전 쪽 행이 자리표시로 남는다.
  // 세 목록 탭은 각자 다른 조회다 — 탭마다 그 탭 조회의 자리표시 여부로 잠근다(다른 탭 조회의 것을 이으면 그 탭은 잠기지 않는다).
  it.each([
    ['tab=security', mocks.audit, 'authorize', [{ ...auditRow, sysLogSn: 12 }, { ...auditRow, sysLogSn: 13 }]],
    ['tab=system', mocks.system, 'healthCheck', [{ ...systemRow, sysLogSn: 23 }, { ...systemRow, sysLogSn: 24 }]],
    ['tab=login', mocks.login, 'PASSWORD', [{ ...loginRow, lgnSn: 34 }, { ...loginRow, lgnSn: 35 }]],
  ])('리포트 반출은 직전 쪽 자리표시 행을 보이는 동안 잠기고, 새 쪽 데이터가 오면 풀린다 (%s)', async (query, service, rowText, nextPageRows) => {
    const hub = renderHub(query, createAppQueryClient());
    expect(await screen.findByText(rowText)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '리포트 스냅샷' }));
    expect(reportExportButton()).toBeEnabled();

    let resolveNextPage!: (value: unknown) => void;
    service.mockReturnValue(new Promise((resolve) => { resolveNextPage = resolve; }));
    mocks.query = `${query}&page=2`;
    hub.rerenderHub();

    await waitFor(() => expect(service).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    expect(reportExportButton()).toHaveTextContent('1건 반출');
    expect(reportExportButton()).toBeDisabled();

    await act(async () => {
      resolveNextPage(page(nextPageRows));
    });
    await waitFor(() => expect(reportExportButton()).toHaveTextContent('2건 반출'));
    expect(reportExportButton()).toBeEnabled();
  });

  it('리포트 반출은 다시 읽기에 실패해 남은 행을 보이는 동안 잠긴다', async () => {
    renderHub('tab=login');
    expect(await screen.findByText('PASSWORD')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '리포트 스냅샷' }));
    expect(reportExportButton()).toBeEnabled();

    mocks.login.mockRejectedValue(new Error('network'));
    fireEvent.click(screen.getByRole('button', { name: '현재 탭 새로고침' }));

    await waitFor(() => expect(reportExportButton()).toBeDisabled());
    expect(reportExportButton()).toHaveTextContent('1건 반출');
  });

  // 화면은 접속 방법 코드를 한국어로 읽히게 보이고(모르는 값은 원문), 반출은 머리글만 같은 이름이고 값은 원문 코드다.
  it('로그인 탭은 접속 방법을 화면에 웹으로 보이고, 반출에는 접속 방법 머리글과 원문 코드를 싣는다', async () => {
    mocks.login.mockResolvedValue(page([
      { ...loginRow, lgnSn: 31, loginId: '웹 계정', loginMthd: 'WEB' },
      { ...loginRow, lgnSn: 32, loginId: '다른 계정', loginMthd: 'SSO' },
    ]));
    renderHub('tab=login');

    const webRow = (await screen.findByText('웹 계정')).closest('tr')!;
    expect(within(webRow).getByText('웹')).toBeInTheDocument();
    expect(within(webRow).queryByText('WEB')).toBeNull();
    expect(within(screen.getByText('다른 계정').closest('tr')!).getByText('SSO')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '리포트 스냅샷' }));
    expect(exported.props?.headers).toContainEqual({ label: '접속 방법', key: 'loginMthd' });
    expect(exported.props?.data.map((row) => row.loginMthd)).toEqual(['WEB', 'SSO']);
  });
});
