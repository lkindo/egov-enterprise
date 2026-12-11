import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { LoginLog, PageResponse, SysLog } from '@/types/foundation/system';
import MonitoringHubClient from '../MonitoringHubClient';

/**
 * 감시 허브 목록 탭 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 세 목록 탭은 각자 다른 조회다. 새 쪽의 응답이 올 때까지 그 탭의 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역
 * keepPreviousPageData). 화면이 탭마다 그 탭 조회의 상태를 표에 넘겨야 직전 쪽 행 위에서 '불러오는 중'을 알린다.
 * 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({
  query: '',
  replace: vi.fn(),
  audit: vi.fn(),
  system: vi.fn(),
  login: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['SYS_LOG_READ', 'LOGIN_LOG_READ'], authorizationVersion: 'v1' }, loading: false }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/system/monitoring',
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('next/dynamic', () => ({
  default: () => function DynamicPanel() { return null; },
}));
vi.mock('@/services/foundation/system/AuditAdminService', () => ({
  auditAdminService: { getAuditLogs: mocks.audit },
}));
vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: { getSystemLogs: mocks.system, getLoginLogs: mocks.login },
}));
vi.mock('@/services/foundation/system/MonitoringAdminService', () => ({
  monitoringAdminService: { getHealth: vi.fn(), getCpuUsage: vi.fn(), getMemoryUsage: vi.fn() },
}));
vi.mock('@/services/foundation/system/AttachmentIntegrityService', () => ({
  attachmentIntegrityService: { scan: vi.fn() },
}));

const sysLog = (sysLogSn: number, methodNm: string): SysLog => ({ sysLogSn, srvcNm: 'SYSTEM', methodNm, ocrnYmd: '20260815' });
const loginLog = (lgnSn: number, loginId: string): LoginLog => ({ lgnSn, loginId, loginMthd: 'PASSWORD', creatDt: '2026-08-15' });
const pageOf = <T,>(row: T): PageResponse<T> => ({ list: [row], total: 150, page: 1, size: 50, totalPage: 3 });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function renderHub(query: string) {
  mocks.query = query;
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <MonitoringHubClient />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { rerenderHub: () => view.rerender(tree()) };
}

describe('감시 허브 목록 탭 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query = '';
  });

  it.each([
    ['tab=security', mocks.audit, '시스템 로그(감사 보기)', pageOf(sysLog(11, '첫 쪽 감사')), '첫 쪽 감사', pageOf(sysLog(12, '둘째 쪽 감사')), '둘째 쪽 감사'],
    ['tab=system', mocks.system, '시스템 로그', pageOf(sysLog(21, '첫 쪽 시스템')), '첫 쪽 시스템', pageOf(sysLog(22, '둘째 쪽 시스템')), '둘째 쪽 시스템'],
    ['tab=login', mocks.login, '로그인 시도 이력', pageOf(loginLog(31, '첫 쪽 계정')), '첫 쪽 계정', pageOf(loginLog(32, '둘째 쪽 계정')), '둘째 쪽 계정'],
  ] as const)(
    '%s — 다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다',
    async (query, service, label, firstPage, firstText, secondPage, secondText) => {
      const user = userEvent.setup();
      const busyText = `${label} 목록 불러오는 중…`;
      const nextPage = deferred<unknown>();
      service.mockImplementation(({ page }: { page: number }) => (page === 1 ? Promise.resolve(firstPage) : nextPage.promise));
      const hub = renderHub(query);
      const table = () => screen.getByRole('table', { name: `${label} 목록` });
      expect(await screen.findByText(firstText)).toBeInTheDocument();
      expect(table()).not.toHaveAttribute('aria-busy');

      // 쪽은 주소에 실린다 — 다음 페이지 단추가 고른 주소를 라우터처럼 적용해 다시 그린다.
      await user.click(screen.getByRole('button', { name: '다음 페이지' }));
      mocks.query = new URL(String(mocks.replace.mock.calls.at(-1)?.[0]), 'http://localhost').searchParams.toString();
      hub.rerenderHub();

      await waitFor(() => expect(table()).toHaveAttribute('aria-busy', 'true'));
      expect(service).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
      expect(screen.getByText(firstText)).toBeInTheDocument();
      expect(screen.getByText((_, element) => element?.textContent === busyText)).not.toHaveClass('sr-only');

      nextPage.resolve(secondPage);
      expect(await screen.findByText(secondText)).toBeInTheDocument();
      expect(table()).not.toHaveAttribute('aria-busy');
      expect(screen.queryByText((_, element) => element?.textContent === busyText)).not.toBeInTheDocument();
    },
  );
});
