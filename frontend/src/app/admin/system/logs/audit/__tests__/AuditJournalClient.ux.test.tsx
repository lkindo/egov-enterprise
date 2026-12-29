import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import AuditJournalClient from '../AuditJournalClient';

const mocks = vi.hoisted(() => ({
  getAuditJournal: vi.fn(),
  getAuditJournalOperations: vi.fn(),
  exportAuditJournal: vi.fn(),
  toast: vi.fn(),
  search: '',
  replace: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  usePathname: () => '/admin/system/logs/audit',
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock('@/services/foundation/system/OperationsRecordAdminService', () => ({
  operationsRecordAdminService: {
    getAuditJournal: mocks.getAuditJournal,
    getAuditJournalOperations: mocks.getAuditJournalOperations,
    exportAuditJournal: mocks.exportAuditJournal,
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const ROW = {
  id: '7',
  requestId: 'r-1',
  stage: 'FAILED',
  operation: 'ADMIN_PASSWORD_RESET',
  actorId: 'admin',
  occurredAt: '2026-12-01T09:00:00',
  targetId: 'USR_1',
  clientIp: '10.0.0.1',
  description: '민감 작업',
  httpStatus: 500,
};

function renderClient(client?: QueryClient) {
  const queryClient = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <AuditJournalClient />
    </QueryClientProvider>
  );
  const view = render(tree());
  mocks.replace.mockImplementation((url: string) => {
    const next = new URL(url, 'http://localhost');
    mocks.search = next.search.replace(/^\?/, '');
    view.rerender(tree());
  });
  return { ...view, rerenderTree: () => view.rerender(tree()) };
}

describe('AuditJournalClient 단계 필터·서버 정렬·복구·세션 경계 UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.search = '';
    mocks.getAuditJournal.mockResolvedValue({ list: [ROW], total: 1 });
    mocks.getAuditJournalOperations.mockResolvedValue(['ADMIN_PASSWORD_RESET']);
    mocks.exportAuditJournal.mockResolvedValue(new Blob(['xlsx']));
    URL.createObjectURL = vi.fn(() => 'blob:audit');
    URL.revokeObjectURL = vi.fn();
  });

  it('단계 필터가 목록 조회·접힘 요약 칩·XLSX 내보내기에 동일하게 반영된다', async () => {
    const user = userEvent.setup();
    renderClient();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      expect(await screen.findByText('민감 작업')).toBeInTheDocument();

      await user.selectOptions(screen.getByRole('combobox', { name: '단계' }), 'FAILED');
      await waitFor(() => expect(mocks.getAuditJournal).toHaveBeenLastCalledWith(
        expect.objectContaining({ stage: 'FAILED', page: 1, size: 20 }),
      ));

      const details = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
      details.open = false;
      fireEvent(details, new Event('toggle'));
      expect(await screen.findByText('단계: 실패')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /전체 결과 내보내기/ }));
      const dialog = await screen.findByRole('dialog', { name: '감사 원장 내보내기' });
      await user.type(within(dialog).getByLabelText('내보내기 사유'), '월간 점검');
      await user.click(within(dialog).getByRole('button', { name: '내보내기' }));

      await waitFor(() => expect(mocks.exportAuditJournal).toHaveBeenCalledWith({
        stage: 'FAILED',
        reason: '월간 점검',
      }));
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('일시 서버 정렬은 asc→desc→기본으로 순환하고 비개인정보 설정만 sessionStorage에 저장한다', async () => {
    const user = userEvent.setup();
    renderClient();
    expect(await screen.findByText('민감 작업')).toBeInTheDocument();

    await user.type(screen.getByLabelText('행위자 로그인 ID'), 'secret-actor{Enter}');
    await waitFor(() => expect(mocks.getAuditJournal).toHaveBeenLastCalledWith(
      expect.objectContaining({ actorId: 'secret-actor' }),
    ));

    await user.click(screen.getByRole('button', { name: /일시/ }));
    await waitFor(() => expect(mocks.getAuditJournal).toHaveBeenLastCalledWith(
      expect.objectContaining({ sortBy: 'adtDt', sortDir: 'asc' }),
    ));
    expect(screen.getByRole('columnheader', { name: '일시' })).toHaveAttribute('aria-sort', 'ascending');

    await user.click(screen.getByRole('button', { name: /일시/ }));
    await waitFor(() => expect(mocks.getAuditJournal).toHaveBeenLastCalledWith(
      expect.objectContaining({ sortBy: 'adtDt', sortDir: 'desc' }),
    ));
    expect(screen.getByRole('columnheader', { name: '일시' })).toHaveAttribute('aria-sort', 'descending');

    const stored = window.sessionStorage.getItem('egov.list-session.v1:system-logs-audit');
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored!)).toEqual({ sortBy: 'adtDt', sortDir: 'desc' });
    expect(stored).not.toContain('secret-actor');
    expect(stored).not.toContain('actorId');

    await user.click(screen.getByRole('button', { name: /일시/ }));
    await waitFor(() => {
      const last = mocks.getAuditJournal.mock.calls.at(-1)?.[0];
      expect(last).not.toHaveProperty('sortBy');
      expect(last).not.toHaveProperty('sortDir');
    });
  });

  it('필터 적용 0건에서 조건 완화 막대와 조건 모두 지우기를 제공하고 입력창에 초점을 되돌린다', async () => {
    const user = userEvent.setup();
    mocks.getAuditJournal.mockResolvedValue({ list: [], total: 0 });
    renderClient();

    const opSelect = await screen.findByLabelText('작업 종류');
    await waitFor(() => expect(within(opSelect).getAllByRole('option')).toHaveLength(2));
    await user.selectOptions(opSelect, 'ADMIN_PASSWORD_RESET');
    await user.selectOptions(screen.getByRole('combobox', { name: '단계' }), 'FAILED');
    await user.click(screen.getByRole('button', { name: '최근 1주' }));

    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '전체 작업으로 보기' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '전체 단계로 보기' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '기간 필터 해제' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '조건 모두 지우기' })).toBeInTheDocument();

    await user.click(within(recovery).getByRole('button', { name: '전체 단계로 보기' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '단계' })).toHaveValue(''));
    expect(screen.getByLabelText('작업 종류')).toHaveValue('ADMIN_PASSWORD_RESET');

    await user.click(screen.getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => {
      expect(screen.getByLabelText('작업 종류')).toHaveValue('');
      expect(screen.getByRole('combobox', { name: '단계' })).toHaveValue('');
    });
    await waitFor(() => expect(screen.getByLabelText('행위자 로그인 ID')).toHaveFocus());
  });

  it('5쪽에서 조건을 바꿔 비동기 page=1 복귀를 기다리는 동안 옛 쪽 조회·보정이 일어나지 않고 행 유지·내보내기 잠금이 유지된다', async () => {
    const user = userEvent.setup();
    mocks.search = 'page=5';
    mocks.getAuditJournal.mockImplementation(({ stage }: { stage?: string }) => (
      stage === 'FAILED'
        ? Promise.resolve({ list: [{ ...ROW, id: '9' }], total: 60 })
        : Promise.resolve({ list: [ROW], total: 100 })
    ));
    const appClient = createAppQueryClient();
    appClient.setDefaultOptions({ queries: { ...appClient.getDefaultOptions().queries, retry: false } });
    const view = renderClient(appClient);
    let commitPageOne: (() => void) | null = null;
    mocks.replace.mockImplementation((url: string) => {
      const next = new URL(url, 'http://localhost');
      commitPageOne = () => {
        mocks.search = next.search.replace(/^\?/, '');
        view.rerenderTree();
      };
    });

    expect(await screen.findByText('민감 작업')).toBeInTheDocument();
    mocks.replace.mockClear();
    await user.selectOptions(screen.getByRole('combobox', { name: '단계' }), 'FAILED');
    await act(async () => { await Promise.resolve(); });

    expect(commitPageOne).not.toBeNull();
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/logs/audit', { scroll: false });
    expect(mocks.getAuditJournal).not.toHaveBeenCalledWith(
      expect.objectContaining({ page: 5, stage: 'FAILED' }),
    );
    expect(screen.getByText('민감 작업')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: '민감 작업 감사 원장' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /전체 결과 내보내기/ })).toBeDisabled();

    act(() => {
      commitPageOne?.();
    });
    await waitFor(() => expect(mocks.getAuditJournal).toHaveBeenLastCalledWith(
      expect.objectContaining({ stage: 'FAILED', page: 1, size: 20 }),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: /전체 결과 내보내기/ })).toBeEnabled());
  });

  it('5쪽에서 쪽 크기를 20→50으로 바꿔 비동기 page=1 복귀를 기다리는 동안 표 내부 보정이 page=2로 덮어쓰지 않는다', async () => {
    const user = userEvent.setup();
    mocks.search = 'page=5';
    mocks.getAuditJournal.mockResolvedValue({ list: [ROW], total: 100 });
    const appClient = createAppQueryClient();
    appClient.setDefaultOptions({ queries: { ...appClient.getDefaultOptions().queries, retry: false } });
    const view = renderClient(appClient);
    let commitPageOne: (() => void) | null = null;
    mocks.replace.mockImplementation((url: string) => {
      const next = new URL(url, 'http://localhost');
      commitPageOne = () => {
        mocks.search = next.search.replace(/^\?/, '');
        view.rerenderTree();
      };
    });

    expect(await screen.findByText('민감 작업')).toBeInTheDocument();
    mocks.replace.mockClear();
    await user.click(screen.getByRole('combobox', { name: '페이지당 항목 수' }));
    await user.click(await screen.findByRole('option', { name: '50개씩' }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/logs/audit', { scroll: false });
    expect(mocks.getAuditJournal).not.toHaveBeenCalledWith(
      expect.objectContaining({ page: 5, size: 50 }),
    );
    expect(screen.getByText('민감 작업')).toBeInTheDocument();

    act(() => {
      commitPageOne?.();
    });
    await waitFor(() => expect(mocks.getAuditJournal).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, size: 50 }),
    ));
  });

  it('역순 기간은 목록 조회·요약 칩·내보내기에 싣지 않는다', async () => {
    const user = userEvent.setup();
    renderClient();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      expect(await screen.findByText('민감 작업')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('기간(작업 일시) 시작일'), { target: { value: '2026-12-20' } });
      fireEvent.change(screen.getByLabelText('기간(작업 일시) 종료일'), { target: { value: '2026-12-10' } });
      await act(async () => { await Promise.resolve(); });

      expect(mocks.getAuditJournal.mock.calls.some(([params]) => 'fromDate' in params || 'toDate' in params)).toBe(false);

      const details = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
      details.open = false;
      fireEvent(details, new Event('toggle'));
      expect(screen.queryByText(/^기간:/)).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /전체 결과 내보내기/ }));
      const dialog = await screen.findByRole('dialog', { name: '감사 원장 내보내기' });
      await user.type(within(dialog).getByLabelText('내보내기 사유'), '월간 점검');
      await user.click(within(dialog).getByRole('button', { name: '내보내기' }));

      await waitFor(() => expect(mocks.exportAuditJournal).toHaveBeenCalledWith({
        reason: '월간 점검',
      }));
    } finally {
      clickSpy.mockRestore();
    }
  });
});
