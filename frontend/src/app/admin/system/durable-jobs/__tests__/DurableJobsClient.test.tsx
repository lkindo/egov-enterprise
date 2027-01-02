import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import DurableJobsClient from '../DurableJobsClient';

/**
 * 후속 작업 상태(2026-10-01 결정 19).
 *
 * 실패한 작업만, DWORK_RETRY 가 있을 때만 다시 처리하고, 확인을 거치며 같은 작업을 두 번 보내지 않는다.
 */
const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  getDurableJobs: vi.fn(),
  retryDurableJob: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'ops', name: '운영자', groups: [], permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/services/foundation/system/OperationsRecordAdminService', () => ({
  operationsRecordAdminService: { getDurableJobs: mocks.getDurableJobs, retryDurableJob: mocks.retryDurableJob },
}));
// 상태 필터는 주소 파생값이라 주소와 replace 를 시험이 쥔다.
const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace, prefetch: vi.fn() }),
  usePathname: () => '/admin/system/durable-jobs',
  useSearchParams: () => nav.params,
}));

const JOBS = {
  list: [
    { id: '11', type: 'NOTIFICATION_DELIVERY', status: 'FAILED', attempts: 8, availableAt: '2026-10-01T01:00:00', completedAt: null, retryable: true },
    { id: '12', type: 'FILE_DELETE', status: 'SUCCEEDED', attempts: 1, availableAt: '2026-10-01T01:00:00', completedAt: '2026-10-01T01:00:05', retryable: false },
  ],
  total: 2,
  totalPages: 1,
};

function renderClient(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(<QueryClientProvider client={client}><DurableJobsClient /></QueryClientProvider>);
  return client;
}

describe('DurableJobsClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    nav.params = new URLSearchParams();
    mocks.permissions = ['DWORK_READ'];
    mocks.getDurableJobs.mockResolvedValue(JOBS);
  });

  it('작업 종류와 상태를 사람이 읽는 말로 보이고, 재처리 권한이 없으면 버튼을 두지 않는다', async () => {
    renderClient();
    const table = screen.getByRole('table', { name: '후속 작업 목록' });
    expect(await within(table).findByText('알림 전달')).toBeInTheDocument();
    expect(within(table).getByText('첨부 파일 삭제')).toBeInTheDocument();
    expect(within(table).getByText('실패')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /다시 처리/ })).toBeNull();
  });

  it('메뉴 밖 화면이라 쓰는 고정 이동 경로는 지금의 메뉴 영역 이름으로 시작한다', async () => {
    renderClient();
    const table = screen.getByRole('table', { name: '후속 작업 목록' });
    expect(await within(table).findByText('알림 전달')).toBeInTheDocument();
    expect(screen.getByText('관리 센터')).toBeInTheDocument();
    expect(screen.queryByText('시스템관리')).toBeNull();
  });

  it('원장의 시각은 이미 한국 시각이라 그대로 보인다(시간을 더하지 않는다)', async () => {
    mocks.getDurableJobs.mockResolvedValue({
      list: [
        { id: '41', type: 'MAIL_DELIVERY', status: 'RETRY', attempts: 2, availableAt: '2026-10-01T01:00:00', completedAt: null, retryable: false },
        JOBS.list[1],
      ],
      total: 2,
      totalPages: 1,
    });
    renderClient();
    const table = screen.getByRole('table', { name: '후속 작업 목록' });
    expect(await within(table).findByText('메일 발송')).toBeInTheDocument();
    expect(within(table).getByText('2026-10-01 01:00:00')).toBeInTheDocument();
    expect(within(table).getByText('2026-10-01 01:00:05')).toBeInTheDocument();
    expect(within(table).queryByText('2026-10-01 10:00:00')).toBeNull();
    expect(within(table).queryByText('2026-10-01 10:00:05')).toBeNull();
  });

  it('다음 시도는 처리를 기다리는 작업에만 보인다 — 실패·완료한 작업에 남은 마지막 예약 시각은 다시 돈다는 뜻이 아니다', async () => {
    renderClient();
    const table = screen.getByRole('table', { name: '후속 작업 목록' });
    expect(await within(table).findByText('알림 전달')).toBeInTheDocument();
    expect(within(table).queryByText('2026-10-01 01:00:00')).toBeNull();
    expect(within(table).getByText('2026-10-01 01:00:05')).toBeInTheDocument();
  });

  it('주소를 지운 메일 실패처럼 서버가 재처리 불가로 판정한 작업에는 단추 대신 새로 보내라고 말한다', async () => {
    mocks.permissions = ['DWORK_READ', 'DWORK_RETRY'];
    mocks.getDurableJobs.mockResolvedValue({
      list: [
        { id: '21', type: 'MAIL_DELIVERY', status: 'FAILED', attempts: 8, availableAt: '2026-10-01T01:00:00', completedAt: null, retryable: false },
        { id: '22', type: 'SMS_DELIVERY', status: 'RETRY', attempts: 2, availableAt: '2026-10-01T01:00:00', completedAt: null, retryable: false },
      ],
      total: 2,
      totalPages: 1,
    });
    renderClient();
    const table = screen.getByRole('table', { name: '후속 작업 목록' });
    expect(await within(table).findByText('메일 발송')).toBeInTheDocument();
    expect(within(table).getByText('문자 발송')).toBeInTheDocument();
    expect(within(table).getByText('재시도 대기')).toBeInTheDocument();
    expect(within(table).getByText('새로 보내야 함')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /다시 처리/ })).toBeNull();
  });

  it('결재 결과 문자·메일 요청 작업을 한국어 유형 이름으로 보인다(2026-11-25)', async () => {
    mocks.getDurableJobs.mockResolvedValue({
      list: [
        { id: '31', type: 'SANCTION_EXTERNAL_NOTIFICATION', status: 'PENDING', attempts: 0, availableAt: '2026-10-01T01:00:00', completedAt: null, retryable: false },
      ],
      total: 1,
      totalPages: 1,
    });
    renderClient();
    expect(await screen.findByText('결재 결과 문자·메일 요청')).toBeInTheDocument();
    expect(screen.queryByText('SANCTION_EXTERNAL_NOTIFICATION')).toBeNull();
  });

  it.each(['SMS_DELIVERY', 'SMS_EXHAUSTION_NOTICE'])('%s 재처리 확인에서 문자와 알림의 영향을 구분한다', async type => {
    mocks.permissions = ['DWORK_READ', 'DWORK_RETRY'];
    mocks.getDurableJobs.mockResolvedValue({ ...JOBS, list: [{ ...JOBS.list[0], type }], total: 1 });
    mocks.confirm.mockResolvedValueOnce(false);
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: /다시 처리/ }));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining(type === 'SMS_DELIVERY' ? '미시도 문자가 발송될 수 있습니다' : '문자를 다시 보내지 않습니다'),
    }));
    expect(mocks.retryDurableJob).not.toHaveBeenCalled();
  });

  it('실패한 작업만 확인 뒤 한 번 다시 처리하고, 처리 중에는 다시 누를 수 없다', async () => {
    mocks.permissions = ['DWORK_READ', 'DWORK_RETRY'];
    mocks.confirm.mockResolvedValue(true);
    let release: () => void = () => {};
    mocks.retryDurableJob.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    renderClient();
    const buttons = await screen.findAllByRole('button', { name: /다시 처리/ });
    expect(buttons).toHaveLength(1);

    fireEvent.click(buttons[0]!);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(mocks.retryDurableJob).toHaveBeenCalledTimes(1));
    expect(mocks.retryDurableJob).toHaveBeenCalledWith('11');
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: /다시 처리/ })).toBeDisabled());
    expect(screen.getByRole('button', { name: /다시 처리/ })).toHaveAttribute('aria-busy', 'true');

    release();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('작업을 다시 처리 대기로 돌렸습니다.', 'success'));
  });

  it('재처리 실패는 사유를 알리고, 확인을 취소하면 보내지 않는다', async () => {
    mocks.permissions = ['DWORK_READ', 'DWORK_RETRY'];
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mocks.retryDurableJob.mockRejectedValue(new Error('이미 처리 중인 작업입니다.'));
    renderClient();
    const button = await screen.findByRole('button', { name: /다시 처리/ });

    fireEvent.click(button);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.retryDurableJob).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(screen.getByRole('button', { name: /다시 처리/ })).not.toBeDisabled();
  });
  it('주소의 status=FAILED 로 열면 실패한 작업만 조회하고, 상태를 바꾸면 주소를 replace 로 바꾼다', async () => {
    nav.params = new URLSearchParams('status=FAILED');
    renderClient();

    await waitFor(() => expect(mocks.getDurableJobs).toHaveBeenCalledWith(1, 20, 'FAILED'));
    const select = screen.getByLabelText('처리 상태') as HTMLSelectElement;
    expect(select.value).toBe('FAILED');

    fireEvent.change(select, { target: { value: '' } });
    expect(nav.replace).toHaveBeenCalledWith('/admin/system/durable-jobs', { scroll: false });
    fireEvent.change(select, { target: { value: 'PENDING' } });
    expect(nav.replace).toHaveBeenLastCalledWith('/admin/system/durable-jobs?status=PENDING', { scroll: false });
  });

  it('어휘 밖의 status 는 버리고 전체를 조회한다 — 서버가 400 으로 거부할 값을 보내지 않는다', async () => {
    nav.params = new URLSearchParams('status=DONE');
    renderClient();

    await waitFor(() => expect(mocks.getDurableJobs).toHaveBeenCalledWith(1, 20, undefined));
  });

  it.each([['DONE', 'page=2'], ['FAILED', 'status=FAILED&page=2']])('쪽을 옮기면 주소의 status=%s 를 화면이 읽은 값으로 다시 싣는다', async (raw, expected) => {
    nav.params = new URLSearchParams({ status: raw });
    mocks.getDurableJobs.mockResolvedValue({ ...JOBS, total: 45, totalPages: 3 });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '다음 페이지' }));
    expect(nav.replace).toHaveBeenLastCalledWith(`/admin/system/durable-jobs?${expected}`, { scroll: false });
  });

  // 새 쪽의 응답이 올 때까지 직전 쪽 응답이 자리표시로 남는다 — 그 규칙은 앱 조회 기본값에서 나오므로 앱 클라이언트로 그린다.
  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const busyText = '후속 작업 목록 불러오는 중…';
    let resolveNextPage!: (value: typeof JOBS) => void;
    const nextPage = new Promise<typeof JOBS>((resolve) => { resolveNextPage = resolve; });
    mocks.getDurableJobs.mockImplementation((page: number) => (
      page === 1 ? Promise.resolve({ ...JOBS, total: 45, totalPages: 3 }) : nextPage
    ));
    const client = createAppQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
    const view = render(<QueryClientProvider client={client}><DurableJobsClient /></QueryClientProvider>);
    nav.replace.mockImplementation((url: string) => {
      const qs = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      nav.params = new URLSearchParams(qs);
      view.rerender(<QueryClientProvider client={client}><DurableJobsClient /></QueryClientProvider>);
    });
    const table = () => screen.getByRole('table', { name: '후속 작업 목록' });
    expect(await within(table()).findByText('알림 전달')).toBeInTheDocument();
    expect(table()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(table()).toHaveAttribute('aria-busy', 'true'));
    expect(within(table()).getByText('알림 전달')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === busyText)).not.toHaveClass('sr-only');

    resolveNextPage({ list: [{ ...JOBS.list[0]!, id: '41', type: 'MAIL_DELIVERY' }], total: 45, totalPages: 3 });
    expect(await within(table()).findByText('메일 발송')).toBeInTheDocument();
    expect(table()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === busyText)).not.toBeInTheDocument();
  });

  it('재시도 성공 시 다른 상태 필터 캐시를 포함한 admin-durable-jobs 쿼리를 무효화한다', async () => {
    mocks.permissions = ['DWORK_READ', 'DWORK_RETRY'];
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.retryDurableJob.mockResolvedValueOnce(undefined);
    nav.params = new URLSearchParams('status=FAILED');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    client.setQueryData(['admin-durable-jobs', 'ALL', 'ALL', 1, 20], JOBS);
    client.setQueryData(['admin-durable-jobs', 'FAILED', 'ALL', 1, 20], JOBS);
    renderClient(client);

    fireEvent.click(await screen.findByRole('button', { name: /다시 처리/ }));

    await waitFor(() => expect(mocks.retryDurableJob).toHaveBeenCalledWith('11'));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['admin-durable-jobs'] }));
    expect(client.getQueryState(['admin-durable-jobs', 'ALL', 'ALL', 1, 20])?.isInvalidated).toBe(true);
  });

  it('첫 열 제목은 작업 ID 이고, 작업 유형을 고를 때만 4인자로 조회하며 0건 복구 막대로 해제한다', async () => {
    const user = userEvent.setup();
    mocks.getDurableJobs.mockImplementation((_page: number, _size: number, status?: string, type?: string) => (
      status === 'FAILED' && type === 'MAIL_DELIVERY'
        ? Promise.resolve({ list: [], total: 0, totalPages: 1 })
        : Promise.resolve(JOBS)
    ));
    nav.params = new URLSearchParams('status=FAILED');
    renderClient();

    expect(await screen.findByRole('columnheader', { name: '작업 ID' })).toBeInTheDocument();
    expect(mocks.getDurableJobs).toHaveBeenCalledWith(1, 20, 'FAILED');

    const typeSelect = screen.getByLabelText('작업 유형');
    await user.selectOptions(typeSelect, 'MAIL_DELIVERY');
    await waitFor(() => expect(mocks.getDurableJobs).toHaveBeenLastCalledWith(1, 20, 'FAILED', 'MAIL_DELIVERY'));
    expect(await screen.findByText('메일 발송 · 실패 상태인 후속 작업이 없습니다.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '전체 유형으로 보기' }));
    await waitFor(() => expect(mocks.getDurableJobs).toHaveBeenLastCalledWith(1, 20, 'FAILED'));
  });

  it('작업 유형은 세션 저장소에 저장된 값이 있어도 홈의 ?status=FAILED 진입 결과를 가리지 않는다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:system-durable-jobs',
      JSON.stringify({ jobType: 'FILE_DELETE', size: 20 }),
    );
    nav.params = new URLSearchParams('status=FAILED');
    renderClient();

    await waitFor(() => expect(mocks.getDurableJobs).toHaveBeenCalledWith(1, 20, 'FAILED'));
    expect(screen.getByLabelText('작업 유형')).toHaveValue('');
  });
});
