import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { EventApplicationsPanel } from '../EventApplicationsPanel';

/**
 * [V2_152] 행사 신청자 패널 계약. 승인·반려 버튼은 행사 수정 권한(EVENT_UPDATE)이 있을 때만 보인다. 승인은 신청(APPLIED)에만,
 * 반려는 신청·승인에 있고 확인을 거친다. 결정은 목록에서 읽은 신청 버전으로 보낸다. 목록 조회 거부(403)는 서버 문구로 보인다.
 */
const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  getApplications: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));
vi.mock('@/services/foundation/operation/eventParticipationService', async () => {
  const actual = await vi.importActual<typeof import('@/services/foundation/operation/eventParticipationService')>(
    '@/services/foundation/operation/eventParticipationService');
  return {
    ...actual,
    eventParticipationService: { getApplications: mocks.getApplications, approve: mocks.approve, reject: mocks.reject },
  };
});
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const applied = { evntAplySn: 31, evntSn: 7, aplcntId: 'esntl-1', aplcntNm: '홍신청', aplySttsCd: 'APPLIED', version: 2 };
const approved = { evntAplySn: 32, evntSn: 7, aplcntId: 'esntl-2', aplcntNm: '김승인', aplySttsCd: 'APPROVED', version: 5 };
const cancelled = { evntAplySn: 33, evntSn: 7, aplcntId: 'esntl-3', aplcntNm: '이취소', aplySttsCd: 'CANCELLED', version: 1 };

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><EventApplicationsPanel evntSn={7} eventName="가을 워크숍" /></QueryClientProvider>);
  return client;
}

describe('EventApplicationsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['EVENT_READ', 'EVENT_UPDATE'];
    mocks.getApplications.mockResolvedValue({ list: [applied, approved, cancelled], total: 3 });
    mocks.approve.mockResolvedValue(undefined);
    mocks.reject.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('신청자가 한 쪽(20명)을 넘으면 다음 쪽으로 넘겨 뒤 신청자도 처리할 수 있다', async () => {
    const user = userEvent.setup();
    mocks.getApplications.mockImplementation((_evntSn: number, { page }: { page: number }) => Promise.resolve(page === 2
      ? { list: [{ ...applied, evntAplySn: 121, aplcntNm: '백스물하나' }], total: 21 }
      : { list: [applied], total: 21 }));
    renderPanel();
    await screen.findByRole('button', { name: '홍신청 승인' });
    expect(mocks.getApplications).toHaveBeenLastCalledWith(7, { page: 1, size: 20 });

    await user.click(screen.getByRole('button', { name: '2' }));
    await screen.findByRole('button', { name: '백스물하나 승인' });
    expect(mocks.getApplications).toHaveBeenLastCalledWith(7, { page: 2, size: 20 });
  });

  it.each(['승인', '반려'])('승인 대기 마지막 쪽의 한 명을 %s하면 남은 쪽을 다시 읽는다', async (action) => {
    const user = userEvent.setup();
    const first = Array.from({ length: 20 }, (_, i) => ({ ...applied, evntAplySn: i + 1, aplcntNm: `신청자${i + 1}` }));
    mocks.getApplications.mockImplementation(async (_: number, { page, status }: { page: number; status?: string }) => {
      const processed = status === 'APPLIED' && (mocks.approve.mock.calls.length + mocks.reject.mock.calls.length > 0);
      const pending = processed ? first : [...first, applied];
      return { list: pending.slice((page - 1) * 20, page * 20), total: pending.length };
    });
    renderPanel();
    await user.click(screen.getByRole('button', { name: '승인 대기' }));
    await user.click(await screen.findByRole('button', { name: '2' }));
    await user.click(await screen.findByRole('button', { name: `홍신청 ${action}` }));

    await screen.findByRole('heading', { name: '신청자 (20명)' });
    await waitFor(() => expect(mocks.getApplications).toHaveBeenLastCalledWith(7, { page: 1, size: 20, status: 'APPLIED' }));
    expect(await screen.findAllByRole('listitem')).toHaveLength(20);
    expect(screen.queryByText('아직 신청한 사람이 없습니다.')).not.toBeInTheDocument();
  });

  it('수정 권한이 없으면 신청자만 보이고 승인·반려 버튼이 없다', async () => {
    mocks.permissions = ['EVENT_READ'];
    renderPanel();
    expect(await screen.findByText(/홍신청/)).toBeInTheDocument();
    const list = screen.getByRole('list');
    expect(within(list).queryByRole('button', { name: /승인$/ })).not.toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /반려$/ })).not.toBeInTheDocument();
  });

  it('신청자가 있어도 상태 필터에 맞는 사람이 없으면 전체가 비었다고 안내하지 않는다', async () => {
    mocks.getApplications.mockResolvedValueOnce({ list: [approved], total: 1 }).mockResolvedValue({ list: [], total: 0 });
    renderPanel();
    await screen.findByRole('heading', { name: '신청자 (1명)' });
    await userEvent.click(screen.getByRole('button', { name: '승인 대기' }));
    await screen.findByRole('heading', { name: '신청자 (0명)' });
    expect(screen.getByText('선택한 상태의 신청자가 없습니다.')).toBeInTheDocument();
  });

  it('승인은 신청에만 있고 읽은 버전으로 보낸다 — 반려는 확인 뒤 보낸다', async () => {
    const user = userEvent.setup();
    const client = renderPanel();
    const openPage = ['events', 'open', 2];
    const adminList = ['events-list', '', 1, 10];
    client.setQueryData(openPage, {});
    client.setQueryData(adminList, {});
    const region = await screen.findByRole('region', { name: '가을 워크숍 신청자' });
    await within(region).findByRole('button', { name: '홍신청 승인' });
    expect(within(region).queryByRole('button', { name: '김승인 승인' })).not.toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: /이취소/ })).not.toBeInTheDocument();

    await user.click(within(region).getByRole('button', { name: '홍신청 승인' }));
    await waitFor(() => expect(mocks.approve).toHaveBeenCalledWith(7, 31, 2));
    expect(mocks.confirm).not.toHaveBeenCalled();

    await user.click(within(region).getByRole('button', { name: '김승인 반려' }));
    await waitFor(() => expect(mocks.reject).toHaveBeenCalledWith(7, 32, 5));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(openPage)?.isInvalidated).toBe(true);
    expect(client.getQueryState(adminList)?.isInvalidated).toBe(true);
  });

  it('같은 행사에서 다음 쪽을 기다리는 동안 페이지 이동 버튼의 초점을 유지한다', async () => {
    const first = { list: [applied], total: 21 };
    mocks.getApplications.mockResolvedValueOnce(first).mockImplementationOnce(() => new Promise(() => undefined));
    renderPanel();
    const next = await screen.findByRole('button', { name: '2' });
    await userEvent.click(next);
    expect(mocks.getApplications).toHaveBeenLastCalledWith(7, { page: 2, size: 20 });
    expect(next).toHaveFocus();
  });

  it('행사를 바꿔 조회하는 동안 이전 행사의 신청자 수와 행을 노출하지 않는다', async () => {
    const client = createAppQueryClient();
    const panel = (id: number) => (
      <QueryClientProvider client={client}>
        <EventApplicationsPanel evntSn={id} eventName={`행사 ${id}`} />
      </QueryClientProvider>
    );
    const view = render(panel(7));
    await screen.findByRole('heading', { name: '신청자 (3명)' });
    mocks.getApplications.mockImplementationOnce(() => new Promise(() => undefined));
    view.rerender(panel(8));
    expect(screen.getByRole('heading', { name: '신청자' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍신청 승인' })).not.toBeInTheDocument();
  });

  it('신청자 수는 조회가 성공해야 표시하고, 거부 뒤 다시 조회한 실제 0명은 구분한다', async () => {
    mocks.getApplications.mockRejectedValueOnce(new Error('접근 권한이 없습니다.'))
      .mockResolvedValue({ list: [], total: 0 });
    renderPanel();
    expect(screen.getByRole('heading', { name: '신청자' })).toBeInTheDocument();
    expect(await screen.findByText('접근 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/신청자 \(0명\)/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('heading', { name: '신청자 (0명)' })).toBeInTheDocument();
  });

  it('홍신청 승인 은 처리 중 잠기고(aria-busy) 두 번 눌러도 한 번만 보내며 실패를 알린다', async () => {
    let rejectCall!: (reason?: unknown) => void;
    mocks.approve.mockReturnValueOnce(new Promise((_, reject) => { rejectCall = reject; }));
    renderPanel();
    const region = await screen.findByRole('region', { name: '가을 워크숍 신청자' });
    const control = await within(region).findByRole('button', { name: '홍신청 승인' });
    act(() => {
      fireEvent.click(control);
      fireEvent.click(control);
    });
    await waitFor(() => expect(mocks.approve).toHaveBeenCalledTimes(1));
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    rejectCall(new Error('처리하지 못했습니다'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('처리하지 못했습니다', 'error'));
  });

  it('김승인 반려 은 처리 중 잠기고(aria-busy) 두 번 눌러도 한 번만 보내며 실패를 알린다', async () => {
    let rejectCall!: (reason?: unknown) => void;
    mocks.reject.mockReturnValueOnce(new Promise((_, reject) => { rejectCall = reject; }));
    renderPanel();
    const region = await screen.findByRole('region', { name: '가을 워크숍 신청자' });
    const control = await within(region).findByRole('button', { name: '김승인 반려' });
    act(() => {
      fireEvent.click(control);
      fireEvent.click(control);
    });
    await waitFor(() => expect(mocks.reject).toHaveBeenCalledTimes(1));
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    rejectCall(new Error('처리하지 못했습니다'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('처리하지 못했습니다', 'error'));
  });

});
