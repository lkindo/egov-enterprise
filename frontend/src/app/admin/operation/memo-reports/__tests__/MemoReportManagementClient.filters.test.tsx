// Radix Select 상호작용에 필요한 PointerEvent 를 JSDOM 에 둔다.
if (typeof window !== 'undefined' && !window.PointerEvent) {
  class PointerEvent extends MouseEvent {
    constructor(type: string, props: PointerEventInit = {}) {
      super(type, props);
    }
  }
  window.PointerEvent = PointerEvent as unknown as typeof window.PointerEvent;
}

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import MemoReportManagementClient from '../MemoReportManagementClient';

const mocks = vi.hoisted(() => ({
  query: '',
  replace: vi.fn(),
  getReceivedReports: vi.fn(),
  getMyReports: vi.fn(),
  getMemoReports: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/operation/memo-reports',
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'ROLE_USER', esntlId: 'USR_B', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_CREATE'], authorizationVersion: 'v1' } }),
}));
vi.mock('@/services/business/memoreport/memoReportService', () => ({
  memoReportService: {
    getReceivedReports: mocks.getReceivedReports,
    getMyReports: mocks.getMyReports,
    getMemoReports: mocks.getMemoReports,
    getMemoReport: vi.fn(),
  },
}));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { downloadFile: vi.fn() } }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/user-picker', () => ({ UserPicker: () => null }));
vi.mock('@/app/components/ui/standard-modal', () => ({ StandardModal: () => null }));

const SAMPLE = {
  memoRptSn: 11,
  rptTtl: '점검 결과 보고',
  userId: 'USR_A',
  wrterNm: '김작성',
  rptrId: 'USR_B',
  rptrNm: '박수신',
  memoRptYmd: '20261224',
  crtDt: '2026-12-24T09:00:00',
};

function renderScreen(providedClient?: QueryClient) {
  const client = providedClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoReportManagementClient />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, rerenderTree: () => view.rerender(tree()) };
}

describe('메모 보고 목록 — A1 navigation·G4 열·하이브리드 필터·0건 복구', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.query = '';
    mocks.getReceivedReports.mockResolvedValue({ list: [SAMPLE], total: 1 });
  });

  it('탭을 navigation 슬롯으로 분리하고 번호 열을 제거하며 보고 일자를 yyyy-MM-dd 로 표시한다', async () => {
    renderScreen();
    expect(await screen.findByText('점검 결과 보고')).toBeInTheDocument();

    expect(within(screen.getByTestId('work-list-navigation')).getByRole('tablist', { name: '메모 보고 구분' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '번호' })).not.toBeInTheDocument();
    expect(screen.getByText('2026-12-24')).toBeInTheDocument();
    expect(screen.queryByText('20261224')).not.toBeInTheDocument();
  });

  it('미열람만·지시 여부 즉시 필터, 초안 배너, 0건 복구 막대와 Esc 초기화를 제공한다', async () => {
    renderScreen();
    await screen.findByText('점검 결과 보고');

    fireEvent.click(screen.getByRole('button', { name: '지시 있음' }));
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ searchKeyword: '', instructed: true, page: 1, size: 10 }),
    ));
    const toggle = screen.getByRole('checkbox', { name: '미열람만' });
    expect(toggle).toHaveTextContent('미열람만');
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ searchKeyword: '', unreadOnly: true, instructed: true, page: 1, size: 10 }),
    ));

    mocks.getReceivedReports.mockResolvedValue({ list: [], total: 0 });
    fireEvent.change(screen.getByRole('textbox', { name: '보고 제목' }), { target: { value: '없는보고' } });
    expect(await screen.findByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    expect(await screen.findByText('"없는보고" 및 선택한 조건에 맞는 메모 보고가 없습니다.')).toBeInTheDocument();
    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '미열람만 해제' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '지시 여부 조건 해제' })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('textbox', { name: '보고 제목' }), { key: 'Escape' });
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenLastCalledWith(
      { searchKeyword: '', page: 1, size: 10 },
    ));
    expect(screen.getByRole('checkbox', { name: '미열람만' })).not.toBeChecked();
  });

  it('5쪽에서 지시 여부 조건을 바꿔 비동기 page=1 복귀를 기다리는 동안 옛 쪽 조회가 일어나지 않고 행 유지가 보인다', async () => {
    mocks.query = 'page=5';
    mocks.getReceivedReports.mockResolvedValue({ list: [SAMPLE], total: 50 });
    const appClient = createAppQueryClient();
    appClient.setDefaultOptions({ queries: { ...appClient.getDefaultOptions().queries, retry: false } });
    const view = renderScreen(appClient);
    let commitPageOne: (() => void) | null = null;
    mocks.replace.mockImplementation((url: string) => {
      const next = new URL(url, 'http://localhost');
      commitPageOne = () => {
        mocks.query = next.search.replace(/^\?/, '');
        view.rerenderTree();
      };
    });

    expect(await screen.findByText('점검 결과 보고')).toBeInTheDocument();
    mocks.replace.mockClear();

    fireEvent.click(screen.getByRole('button', { name: '지시 있음' }));
    await act(async () => { await Promise.resolve(); });

    expect(commitPageOne).not.toBeNull();
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/admin/operation/memo-reports', { scroll: false });
    expect(mocks.getReceivedReports).not.toHaveBeenCalledWith(
      expect.objectContaining({ page: 5, instructed: true }),
    );
    expect(screen.getByText('점검 결과 보고')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: '메모 보고 목록' })).toHaveAttribute('aria-busy', 'true');

    act(() => { commitPageOne?.(); });
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, instructed: true, size: 10 }),
    ));
  });

  it('5쪽에서 쪽 크기를 10→20으로 바꿔 비동기 page=1 복귀를 기다리는 동안 표 내부 보정이 page=3으로 덮어쓰지 않는다', async () => {
    mocks.query = 'page=5';
    mocks.getReceivedReports.mockResolvedValue({ list: [SAMPLE], total: 50 });
    const appClient = createAppQueryClient();
    appClient.setDefaultOptions({ queries: { ...appClient.getDefaultOptions().queries, retry: false } });
    const view = renderScreen(appClient);
    let commitPageOne: (() => void) | null = null;
    mocks.replace.mockImplementation((url: string) => {
      const next = new URL(url, 'http://localhost');
      commitPageOne = () => {
        mocks.query = next.search.replace(/^\?/, '');
        view.rerenderTree();
      };
    });

    expect(await screen.findByText('점검 결과 보고')).toBeInTheDocument();
    mocks.replace.mockClear();

    fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
    fireEvent.click(await screen.findByRole('option', { name: '20개씩' }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/admin/operation/memo-reports', { scroll: false });
    expect(mocks.getReceivedReports).not.toHaveBeenCalledWith(
      expect.objectContaining({ page: 5, size: 20 }),
    );
    expect(screen.getByText('점검 결과 보고')).toBeInTheDocument();

    act(() => { commitPageOne?.(); });
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, size: 20 }),
    ));
  });
});
