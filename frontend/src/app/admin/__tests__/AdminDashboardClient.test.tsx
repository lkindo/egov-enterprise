import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { ADMIN_DASHBOARD_QUERY_PERMISSIONS } from '../admin-dashboard-queries';

/**
 * [2026-10-20] 관리자 홈(/admin). ① 보는 사람에게 권한이 있는 조회만 부르고 권한이 없는 카드는 그리지 않는다 — '조회 실패' 경고로
 * 권한 부족을 말하지 않는다. ② 이름은 원천과 같다 — 그 목록은 시스템 로그(4xx 이상 실패 요청)이지 보안 감사가
 * 아니고, 링크는 리다이렉트 스텁이 아니라 시스템 로그 화면이다. ③ 운영 신호는 서버가 실어 준 것만 그리고 셀 수 없으면 0건이 아니다.
 */
const api = vi.hoisted(() => ({
  user: null as null | { id: string; name: string; permissions: string[]; authorizationVersion: string },
  getAuditLogs: vi.fn(),
  getUserList: vi.fn(),
  getAuthorList: vi.fn(),
  getOperationalSignals: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: api.user, loading: false });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/services/foundation/system/AuditAdminService', () => ({ auditAdminService: { getAuditLogs: api.getAuditLogs } }));
vi.mock('@/services/foundation/system/UserAdminService', () => ({ userAdminService: { getUserList: api.getUserList } }));
vi.mock('@/services/foundation/system/AuthorAdminService', () => ({ authorAdminService: { getAuthorList: api.getAuthorList } }));
vi.mock('@/services/foundation/system/AdminDashboardService', () => ({
  adminDashboardService: { getOperationalSignals: api.getOperationalSignals },
}));

const { default: AdminDashboardClient } = await import('../AdminDashboardClient');

/** 관리자 기본 그룹(ROLE_ADMIN) — 후속 작업 조회(DWORK_READ)는 기본 그룹에 없어 따로 준다. */
const ADMIN = ['DASHBOARD_ADMIN_READ', 'USER_READ', 'AUTHRT_READ', 'SYS_LOG_READ'];
/** 감사 담당 묶음(log-audit-viewer)의 관리자 홈 관련 권한 — 사용자·권한 조회가 없다. */
const LOG_AUDIT_VIEWER = ['DASHBOARD_ADMIN_READ', 'DWORK_READ', 'SYS_LOG_READ', 'LOGIN_LOG_READ', 'ADT_LOG_READ'];

const OBSERVED_AT = '2026-10-19T23:30:00Z';
const SYS_LOG = { sysLogSn: 9, srvcNm: 'BoardApiController', methodNm: 'getBoard', dmndUserId: 'user01', ocrnYmd: '20261020', rqesterIp: '10.0.0.1' };
/** 최근 실패 요청 상자의 부제 — 뒤에 받은 건수나 조회 한도가 붙는다. */
const RECENT_FAILED_SUBTITLE = '시스템 로그에 기록된 최근 실패 요청(4xx 이상) ';

function signIn(permissions: string[]) {
  api.user = { id: 'admin', name: '관리자', permissions, authorizationVersion: 'v1' };
}

function renderHome() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AdminDashboardClient />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** 카드 제목(p)에서 카드로 — 목적지가 있으면 링크, 없으면 카드 상자다. */
const card = (title: string) => {
  const heading = screen.getByText(title, { selector: 'p' });
  return (heading.closest('a') ?? heading.closest('div.rounded-md')) as HTMLElement;
};

describe('관리자 홈 — 권한에 맞는 조회와 원천에 맞는 이름', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getAuditLogs.mockResolvedValue({ list: [SYS_LOG], total: 61 });
    api.getUserList.mockResolvedValue({ list: [], total: 2 });
    api.getAuthorList.mockResolvedValue({ list: [], total: 3 });
    api.getOperationalSignals.mockResolvedValue({ observedAt: OBSERVED_AT, signals: [] });
  });

  it('새로고침은 권한이 있는 원천만 다시 조회하고 새 집계를 반영한다', async () => {
    signIn(LOG_AUDIT_VIEWER);
    renderHome();
    expect(await screen.findByText('61')).toBeVisible();
    const refresh = screen.getByRole('button', { name: '관리 현황 새로고침' });
    await waitFor(() => expect(refresh).toHaveAttribute('aria-disabled', 'false'));
    api.getAuditLogs.mockResolvedValue({ list: [SYS_LOG], total: 62 });
    fireEvent.click(refresh);
    expect(await screen.findByText('62')).toBeVisible();
    expect(api.getOperationalSignals).toHaveBeenCalledTimes(2);
    expect(api.getUserList).not.toHaveBeenCalled();
    expect(api.getAuthorList).not.toHaveBeenCalled();
  });

  it('관리자 기본 그룹: 세 카드·운영 신호·최근 실패 요청을 그리고 실패 요청은 시스템 로그 화면으로 잇는다', async () => {
    signIn(ADMIN);
    api.getOperationalSignals.mockResolvedValue({ observedAt: OBSERVED_AT, signals: [
      { kind: 'LOCKED_ACCOUNTS', count: 2 }, { kind: 'FAILED_REQUESTS_TODAY', count: 5 },
    ] });
    renderHome();

    expect(await screen.findByText('2')).toBeInTheDocument();
    expect(await screen.findByText('3개 그룹')).toBeInTheDocument();
    expect(await screen.findByText('61')).toBeInTheDocument();
    const failedRequests = card('실패 요청 로그');
    expect(failedRequests).toHaveAttribute('href', '/admin/system/logs/system');
    expect(within(failedRequests).getByText('시스템 로그에 기록된 실패 요청(4xx 이상) 전체 건수')).toBeInTheDocument();

    const signals = (await screen.findByRole('heading', { level: 2, name: '운영 신호' })).closest('section') as HTMLElement;
    expect(within(signals).getByText('2건')).toBeInTheDocument();
    expect(within(signals).getByText('5건')).toBeInTheDocument();
    // 관측 시각은 한국 시각이다(서버는 순간 값을 Z 표기로 보낸다). 시각은 <time> 이 기계용 원값을 함께 싣는다.
    expect(within(signals).getByText(/DB 에서 센 값입니다/)).toHaveTextContent('관측 시각 2026-10-20 08:30:00');
    expect(within(signals).getByText('2026-10-20 08:30:00').tagName).toBe('TIME');
    expect(card('잠긴 계정')).toHaveAttribute('href', '/admin/user/manage');
    expect(card('오늘 실패 요청')).toHaveAttribute('href', '/admin/system/logs/system');
    // 서버가 싣지 않은 신호(후속 작업 조회 권한 없음)는 그리지 않는다.
    expect(screen.queryByText('실패한 후속 작업')).toBeNull();

    expect(screen.getByRole('heading', { level: 2, name: '최근 실패 요청' })).toBeInTheDocument();
    expect(await screen.findByText('BoardApiController.getBoard')).toBeInTheDocument();
    // 제목은 둘레 상자 하나가 말한다 — 목록은 자기 제목을 다시 달지 않고 검색 칸 이름에만 쓴다.
    expect(screen.queryByRole('heading', { name: '실패 요청 기록' })).toBeNull();
    expect(screen.getByRole('textbox', { name: '실패 요청 기록 검색' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '전체 보기' })).toHaveAttribute('href', '/admin/system/logs/system');
    expect(screen.getByRole('link', { name: '실패 요청 로그' })).toHaveAttribute('href', '/admin/system/logs/system');
    // 이름은 원천과 같다 — 보안 감사가 아니고, 리다이렉트 스텁으로 가지 않는다.
    expect(document.body.textContent).not.toMatch(/보안 감사|감사 로그 건수|감사 이력/);
    expect(document.querySelector('a[href="/admin/system/audit"]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('🚨 감사 담당 묶음: 사용자·권한 조회를 부르지 않고 그 카드를 그리지 않으며, 조회 실패 경고를 띄우지 않는다', async () => {
    signIn(LOG_AUDIT_VIEWER);
    api.getOperationalSignals.mockResolvedValue({ observedAt: OBSERVED_AT, signals: [
      { kind: 'FAILED_DURABLE_JOBS', count: 1 }, { kind: 'FAILED_REQUESTS_TODAY', count: 4 },
    ] });
    renderHome();

    expect(await screen.findByText('1건')).toBeInTheDocument();
    // 성공 행이 쌓여도 실패만 보이게 상태 필터로 연다.
    expect(card('실패한 후속 작업')).toHaveAttribute('href', '/admin/system/durable-jobs?status=FAILED');
    expect(await screen.findByText('61')).toBeInTheDocument();
    expect(api.getUserList).not.toHaveBeenCalled();
    expect(api.getAuthorList).not.toHaveBeenCalled();
    expect(screen.queryByText('등록 사용자')).toBeNull();
    expect(screen.queryByText('권한 그룹')).toBeNull();
    expect(screen.queryByText('조회 실패')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('link', { name: '사용자 확인' })).toBeNull();
    expect(screen.queryByRole('link', { name: '권한 그룹 관리' })).toBeNull();
  });

  it('관리자 홈 권한만 있으면 아무 목록도 부르지 않고, 볼 수 있는 현황이 없다고 말한다', async () => {
    signIn(['DASHBOARD_ADMIN_READ']);
    renderHome();

    expect(await screen.findByRole('status')).toHaveTextContent('이 계정으로 볼 수 있는 관리 현황이 없습니다.');
    expect(api.getOperationalSignals).toHaveBeenCalledTimes(1);
    expect(api.getAuditLogs).not.toHaveBeenCalled();
    expect(api.getUserList).not.toHaveBeenCalled();
    expect(api.getAuthorList).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { level: 2, name: '운영 신호' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: '최근 실패 요청' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('셀 수 없는 운영 신호는 0건이 아니라 조회 실패라고 말한다', async () => {
    signIn([...ADMIN, 'DWORK_READ']);
    api.getOperationalSignals.mockResolvedValue({ observedAt: OBSERVED_AT, signals: [
      { kind: 'FAILED_DURABLE_JOBS', count: null }, { kind: 'LOCKED_ACCOUNTS', count: 0 },
    ] });
    renderHome();

    const signals = (await screen.findByRole('heading', { level: 2, name: '운영 신호' })).closest('section') as HTMLElement;
    expect(within(card('실패한 후속 작업')).getByText('조회 실패')).toBeInTheDocument();
    expect(within(signals).getByText('0건')).toBeInTheDocument();
  });

  it('부른 조회가 실패하면 그 조회만 경고에 적는다', { timeout: 15000 }, async () => {
    signIn(ADMIN);
    api.getOperationalSignals.mockRejectedValue(new Error('signals down'));
    renderHome();

    // 화면의 조회는 한 번 다시 시도한다(5초 뒤) — 그 뒤에 실패를 알린다.
    const alert = await screen.findByRole('alert', undefined, { timeout: 8000 });
    expect(alert).toHaveTextContent('운영 신호 조회에 실패했습니다.');
    expect(alert).not.toHaveTextContent('사용자 수');
    expect(api.getOperationalSignals).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByText('3개 그룹')).toBeInTheDocument());
  });

  // 권한이 바뀐 직후의 403 처럼 다시 보내도 같은 답인 실패를 5초 뒤에 한 번 더 보내면, 실패 안내만 그만큼 늦는다.
  it('권한 없음 같은 4xx 는 네 조회 모두 다시 보내지 않고 알린다', { timeout: 15000 }, async () => {
    signIn(ADMIN);
    const forbidden = () => Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 } });
    api.getAuditLogs.mockRejectedValue(forbidden());
    api.getUserList.mockRejectedValue(forbidden());
    api.getAuthorList.mockRejectedValue(forbidden());
    api.getOperationalSignals.mockRejectedValue(forbidden());
    renderHome();

    const alert = await screen.findByRole('alert', undefined, { timeout: 8000 });
    await waitFor(
      () => expect(alert).toHaveTextContent('사용자 수 · 권한 그룹 수 · 실패 요청 기록 · 운영 신호 조회에 실패했습니다.'),
      { timeout: 8000 },
    );
    expect(api.getAuditLogs).toHaveBeenCalledTimes(1);
    expect(api.getUserList).toHaveBeenCalledTimes(1);
    expect(api.getAuthorList).toHaveBeenCalledTimes(1);
    expect(api.getOperationalSignals).toHaveBeenCalledTimes(1);
  });

  // [2026-11-07 화면 용어 원장 검토] 경고 끝에 axios 의 message 를 그대로 붙여 '(Network Error)' 같은 전송 원문이 보였다.
  it('실패 요청 기록 조회 실패는 서버가 준 사유만 덧붙이고 전송 원문은 보이지 않는다', { timeout: 15000 }, async () => {
    signIn(ADMIN);
    api.getAuditLogs.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    renderHome();

    const alert = await screen.findByRole('alert', undefined, { timeout: 8000 });
    expect(alert).toHaveTextContent('실패 요청 기록 조회에 실패했습니다.');
    expect(alert).not.toHaveTextContent('Network Error');
    expect(alert.textContent).not.toMatch(/\(\s*\)/);
    // 받은 건수가 없으니 부제는 조회 한도만 말한다.
    expect(screen.getByText(`${RECENT_FAILED_SUBTITLE}최대 5건`)).toBeInTheDocument();
  });

  // 목록은 최대 5건이다 — 부제가 늘 '5건' 이면 1~4건일 때 실제 건수를 어디서도 알 수 없다.
  it('최근 실패 요청 부제는 받은 건수를 말하고, 조회 중이거나 받은 기록이 없으면 조회 한도만 말한다', async () => {
    signIn(ADMIN);
    let resolveLogs!: (value: unknown) => void;
    api.getAuditLogs.mockImplementation(() => new Promise((resolve) => { resolveLogs = resolve; }));
    const { unmount } = renderHome();

    expect(await screen.findByText(`${RECENT_FAILED_SUBTITLE}최대 5건`)).toBeInTheDocument();
    await waitFor(() => expect(api.getAuditLogs).toHaveBeenCalled());
    await act(async () => { resolveLogs({ list: [SYS_LOG], total: 61 }); });

    expect(await screen.findByText(`${RECENT_FAILED_SUBTITLE}1건`)).toBeInTheDocument();
    expect(screen.queryByText(`${RECENT_FAILED_SUBTITLE}최대 5건`)).toBeNull();
    unmount();

    api.getAuditLogs.mockResolvedValue({ list: [], total: 0 });
    renderHome();
    expect(await screen.findByText('표시할 실패 요청 기록이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText(`${RECENT_FAILED_SUBTITLE}최대 5건`)).toBeInTheDocument();
  });

  it('서버가 사유를 주면 실패 요청 기록 경고에 그 사유를 덧붙인다', { timeout: 15000 }, async () => {
    signIn(ADMIN);
    api.getAuditLogs.mockRejectedValue(Object.assign(new Error('Request failed with status code 503'), {
      isAxiosError: true, response: { status: 503, data: { message: '로그 저장소를 점검하고 있습니다.' } },
    }));
    renderHome();

    const alert = await screen.findByRole('alert', undefined, { timeout: 8000 });
    expect(alert).toHaveTextContent('실패 요청 기록 조회에 실패했습니다. (로그 저장소를 점검하고 있습니다.)');
    expect(alert).not.toHaveTextContent('status code');
  });

  // 앱 QueryClient 는 데이터 없는 첫 조회의 5xx 를 오류 경계로 올린다. 네 조회는 모두 화면 안 경고·카드가 실패를 말하므로
  // 하나라도 그 규칙을 따르면 관리자 홈 전체가 오류 화면으로 바뀐다 — 넷 다 5xx 로 실패시켜 모두 화면 안에 남는지 본다.
  it('🚨 첫 조회가 5xx 로 실패해도 관리자 홈을 오류 경계로 바꾸지 않고 화면 안 경고로 알린다', { timeout: 15000 }, async () => {
    signIn(ADMIN);
    const serverError = () => Object.assign(new Error('HTTP 503'), { response: { status: 503 } });
    api.getAuditLogs.mockRejectedValue(serverError());
    api.getUserList.mockRejectedValue(serverError());
    api.getAuthorList.mockRejectedValue(serverError());
    api.getOperationalSignals.mockRejectedValue(serverError());
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <TooltipProvider>
          <AdminDashboardClient />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const alert = await screen.findByRole('alert', undefined, { timeout: 8000 });
    expect(alert).toHaveTextContent('관리 현황을 불러오지 못했습니다.');
    await waitFor(() => expect(alert).toHaveTextContent('사용자 수 · 권한 그룹 수 · 실패 요청 기록 · 운영 신호 조회에 실패했습니다.'));
    expect(within(card('등록 사용자')).getByText('조회 실패')).toBeInTheDocument();
    expect(screen.getByText('실패 요청 기록을 불러오지 못했습니다.')).toBeInTheDocument();
  });

  it('서버 미리 채우기는 화면과 같은 조회 권한을 쓴다', () => {
    expect(ADMIN_DASHBOARD_QUERY_PERMISSIONS).toEqual({
      recentFailedRequests: 'SYS_LOG_READ',
      users: 'USER_READ',
      authors: 'AUTHRT_READ',
      operationalSignals: 'DASHBOARD_ADMIN_READ',
    });
  });
});
