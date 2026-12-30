import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { operationKeys } from '@/queries/operation-keys';
import EventParticipationClient from '../EventParticipationClient';

/**
 * [V2_152] 행사 참가 화면 계약. 자리 수·마감·내 신청 상태는 서버가 판정한 값을 그대로 보인다. 신청은 확인 없이, 취소는 확인 뒤
 * 보낸다. 마감됐거나 정원이 찬 행사는 신청 버튼이 잠기고, 반려된 신청은 다시 신청하는 버튼 대신 안내를 보인다. 정원이 그 사이 찬
 * 경우의 서버 거부(409)는 서버 문구로 보인다.
 */
const mocks = vi.hoisted(() => ({
  getOpenEvents: vi.fn(),
  apply: vi.fn(),
  cancel: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/services/foundation/operation/eventParticipationService', async () => {
  const actual = await vi.importActual<typeof import('@/services/foundation/operation/eventParticipationService')>(
    '@/services/foundation/operation/eventParticipationService');
  return {
    ...actual,
    eventParticipationService: { getOpenEvents: mocks.getOpenEvents, apply: mocks.apply, cancel: mocks.cancel },
  };
});
vi.mock('@/app/components/layout/page-header', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const open = { evntSn: 1, evntNm: '가을 워크숍', evntBgngYmd: '20261201', evntEndYmd: '20261202', pscpNope: 2, seatsTaken: 1,
  aplyDdlnYmd: '20261130', myStatus: null, acceptingApplications: true };
const mine = { ...open, evntSn: 2, evntNm: '송년회', pscpNope: null, seatsTaken: 3, myStatus: 'APPLIED' };
const full = { ...open, evntSn: 3, evntNm: '마감 행사', seatsTaken: 2, acceptingApplications: false };
const rejected = { ...open, evntSn: 4, evntNm: '반려 행사', myStatus: 'REJECTED' };

function renderClient(staleTime = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  render(<QueryClientProvider client={client}><EventParticipationClient /></QueryClientProvider>);
  return client;
}

describe('EventParticipationClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    mocks.getOpenEvents.mockResolvedValue({ list: [open, mine, full, rejected], total: 4 });
    mocks.apply.mockResolvedValue({});
    mocks.cancel.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it.each(['가을 워크숍 참가 신청', '송년회 신청 취소'])('%s 뒤 관리 목록의 자리 수도 다시 읽도록 한다', async (name) => {
    const client = renderClient(60_000);
    const key = [...operationKeys.eventsRoot, '워크숍', 1, 20, 'ALL'];
    client.setQueryData(key, { list: [open, mine], total: 2 });
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
  });

  it('여러 줄짜리 짧은 안내는 끝까지 보이고 긴 안내는 펼치고 접을 수 있다', async () => {
    const brief = '행사 안내\n접수\n교육\n점심\n확인증 수령';
    const long = '워크숍 세부 안내입니다. '.repeat(8).trim();
    mocks.getOpenEvents.mockResolvedValueOnce({
      list: [{ ...open, evntCn: brief }, { ...mine, evntCn: long }], total: 2,
    });
    renderClient();
    const first = within(await screen.findByRole('listitem', { name: '가을 워크숍' }));
    expect(first.getByText(/확인증 수령/)).not.toHaveClass('line-clamp-3');
    const second = within(screen.getByRole('listitem', { name: '송년회' }));
    expect(second.getByText(long)).toHaveClass('line-clamp-3');
    fireEvent.click(second.getByRole('button', { name: '상세 보기' }));
    expect(second.getByText(long)).not.toHaveClass('line-clamp-3');
    fireEvent.click(second.getByRole('button', { name: '접기' }));
    expect(second.getByText(long)).toHaveClass('line-clamp-3');
  });

  it('2쪽을 열 때 행사가 21건에서 20건으로 줄면 1쪽을 다시 읽고 페이지 이동을 닫는다', async () => {
    mocks.getOpenEvents
      .mockResolvedValueOnce({ list: [open], total: 21 })
      .mockResolvedValueOnce({ list: [], total: 20 })
      .mockResolvedValue({ list: [mine], total: 20 });
    renderClient(60_000);
    fireEvent.click(await screen.findByRole('button', { name: '2' }));
    expect(await screen.findByRole('listitem', { name: '송년회' })).toBeInTheDocument();
    expect(mocks.getOpenEvents).toHaveBeenLastCalledWith({ page: 1, size: 20 });
    expect(screen.queryByRole('button', { name: '2' })).not.toBeInTheDocument();
    expect(screen.queryByText('표시할 행사가 없습니다.')).not.toBeInTheDocument();
  });

  it('자리·마감·내 신청 상태를 서버 값대로 보이고 신청은 확인 없이 보낸다', async () => {
    const user = userEvent.setup();
    renderClient();
    const card = await screen.findByRole('listitem', { name: '가을 워크숍' });
    expect(within(card).getByText('1/2명')).toBeInTheDocument();
    expect(within(card).getByText('2026-11-30')).toBeInTheDocument();
    expect(within(card).getByText('신청 안 함')).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: '가을 워크숍 참가 신청' }));
    await waitFor(() => expect(mocks.apply).toHaveBeenCalledWith(1));
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('‘가을 워크숍’ 참가를 신청했습니다.', 'success');
  });

  it('내 신청은 확인 뒤 취소하고, 정원 없는 행사는 정원 없음으로 보인다', async () => {
    const user = userEvent.setup();
    renderClient();
    const card = await screen.findByRole('listitem', { name: '송년회' });
    expect(within(card).getByText('3명 신청 · 정원 없음')).toBeInTheDocument();
    expect(within(card).getByText('승인 대기')).toBeInTheDocument();

    mocks.confirm.mockResolvedValueOnce(false);
    await user.click(within(card).getByRole('button', { name: '송년회 신청 취소' }));
    expect(mocks.cancel).not.toHaveBeenCalled();
    await user.click(within(card).getByRole('button', { name: '송년회 신청 취소' }));
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith(2));
  });

  it('서버가 취소할 수 없다고 한 신청에는 취소 단추 대신 까닭을 보이고, 판정이 없거나 참이면 단추를 둔다', async () => {
    mocks.getOpenEvents.mockResolvedValue({ list: [
      { ...mine, cancellable: false },
      { ...mine, evntSn: 5, evntNm: '신년회', cancellable: true },
      { ...mine, evntSn: 6, evntNm: '판정 없는 행사' },
    ], total: 3 });
    renderClient();
    const started = await screen.findByRole('listitem', { name: '송년회' });
    expect(within(started).queryByRole('button')).not.toBeInTheDocument();
    expect(within(started).getByText('행사 시작일이 지나 신청을 취소할 수 없습니다.')).toBeInTheDocument();

    expect(within(screen.getByRole('listitem', { name: '신년회' })).getByRole('button', { name: '신년회 신청 취소' })).toBeEnabled();
    expect(within(screen.getByRole('listitem', { name: '판정 없는 행사' }))
      .getByRole('button', { name: '판정 없는 행사 신청 취소' })).toBeEnabled();
  });

  it('신청 기간 중에는 정원이 찬 행사도 포함하고 정원 마감으로 안내한다', async () => {
    const user = userEvent.setup();
    mocks.getOpenEvents.mockResolvedValue({ list: [open, full], total: 2 });
    renderClient();
    await user.click(screen.getByRole('button', { name: '신청 기간 중' }));
    await waitFor(() => expect(mocks.getOpenEvents).toHaveBeenLastCalledWith({ page: 1, size: 20, scope: 'OPEN' }));
    expect(await screen.findByRole('button', { name: '마감 행사 정원 마감' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '가을 워크숍 참가 신청' })).toBeEnabled();
  });

  it('정원 마감과 신청 마감을 구분하고, 반려된 신청은 다시 신청할 수 없다고 안내한다', async () => {
    const closed = { ...open, evntSn: 5, evntNm: '기간 종료', myStatus: 'CANCELLED', acceptingApplications: false };
    mocks.getOpenEvents.mockResolvedValue({ list: [full, closed, rejected], total: 3 });
    renderClient();
    const fullCard = await screen.findByRole('listitem', { name: '마감 행사' });
    expect(within(fullCard).getByRole('button', { name: '마감 행사 정원 마감' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '기간 종료 신청 마감' })).toBeDisabled();
    const rejectedCard = screen.getByRole('listitem', { name: '반려 행사' });
    expect(within(rejectedCard).queryByRole('button')).not.toBeInTheDocument();
    expect(within(rejectedCard).getByText(/반려된 신청입니다/)).toBeInTheDocument();
  });

  it('행사가 한 쪽(20건)을 넘으면 다음 쪽으로 넘겨 뒤 행사에도 신청할 수 있다', async () => {
    const user = userEvent.setup();
    mocks.getOpenEvents.mockImplementation(({ page }: { page: number }) => Promise.resolve(page === 2
      ? { list: [{ ...open, evntSn: 51, evntNm: '스물한째 행사' }], total: 21 }
      : { list: [open], total: 21 }));
    renderClient();
    await screen.findByRole('listitem', { name: '가을 워크숍' });
    expect(mocks.getOpenEvents).toHaveBeenLastCalledWith({ page: 1, size: 20 });

    await user.click(screen.getByRole('button', { name: '2' }));
    const card = await screen.findByRole('listitem', { name: '스물한째 행사' });
    expect(mocks.getOpenEvents).toHaveBeenLastCalledWith({ page: 2, size: 20 });
    await user.click(within(card).getByRole('button', { name: '스물한째 행사 참가 신청' }));
    await waitFor(() => expect(mocks.apply).toHaveBeenCalledWith(51));
  });

  it('정원이 그 사이 찬 거부(409)는 서버 문구로 보인다', async () => {
    const user = userEvent.setup();
    mocks.apply.mockRejectedValueOnce(new Error('정원이 찼습니다.'));
    renderClient();
    const card = await screen.findByRole('listitem', { name: '가을 워크숍' });
    await user.click(within(card).getByRole('button', { name: '가을 워크숍 참가 신청' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('정원이 찼습니다.', 'error'));
  });

  it('가을 워크숍 참가 신청 은 처리 중 잠기고(aria-busy) 두 번 눌러도 한 번만 보내며 실패를 알린다', async () => {
    let rejectCall!: (reason?: unknown) => void;
    mocks.apply.mockReturnValueOnce(new Promise((_, reject) => { rejectCall = reject; }));
    renderClient();
    const card = await screen.findByRole('listitem', { name: '가을 워크숍' });
    const control = within(card).getByRole('button', { name: '가을 워크숍 참가 신청' });
    act(() => {
      fireEvent.click(control);
      fireEvent.click(control);
    });
    await waitFor(() => expect(mocks.apply).toHaveBeenCalledTimes(1));
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    rejectCall(new Error('처리하지 못했습니다'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('처리하지 못했습니다', 'error'));
  });

  it('송년회 신청 취소 은 처리 중 잠기고(aria-busy) 두 번 눌러도 한 번만 보내며 실패를 알린다', async () => {
    let rejectCall!: (reason?: unknown) => void;
    mocks.cancel.mockReturnValueOnce(new Promise((_, reject) => { rejectCall = reject; }));
    renderClient();
    const card = await screen.findByRole('listitem', { name: '송년회' });
    const control = within(card).getByRole('button', { name: '송년회 신청 취소' });
    act(() => {
      fireEvent.click(control);
      fireEvent.click(control);
    });
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledTimes(1));
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    rejectCall(new Error('처리하지 못했습니다'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('처리하지 못했습니다', 'error'));
  });

  it('취소 확인창이 열린 동안 같은 틱 연타와 타 행사 신청을 차단하고 확인 취소 시 잠금을 해제한다', async () => {
    let resolveConfirm!: (value: boolean) => void;
    mocks.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveConfirm = resolve; }));
    renderClient();
    const cancelCard = await screen.findByRole('listitem', { name: '송년회' });
    const applyCard = screen.getByRole('listitem', { name: '가을 워크숍' });
    const cancelBtn = within(cancelCard).getByRole('button', { name: '송년회 신청 취소' });
    const applyBtn = within(applyCard).getByRole('button', { name: '가을 워크숍 참가 신청' });

    act(() => {
      fireEvent.click(cancelBtn);
      fireEvent.click(cancelBtn);
      fireEvent.click(applyBtn);
    });

    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(cancelBtn).toBeDisabled();
    expect(applyBtn).toBeDisabled();
    expect(mocks.apply).not.toHaveBeenCalled();

    await act(async () => { resolveConfirm(false); });
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(cancelBtn).toBeEnabled();
    expect(applyBtn).toBeEnabled();
  });

  it('범위 칩 재조회 중에도 조회 바와 미적용 검색어 초안을 유지하고 0건 시 복구 막대를 표시한다', async () => {
    const user = userEvent.setup();
    let resolvePending!: (val: { list: []; total: number }) => void;
    mocks.getOpenEvents
      .mockResolvedValueOnce({ list: [open], total: 1 })
      .mockReturnValueOnce(new Promise((resolve) => { resolvePending = resolve; }));
    const appClient = createAppQueryClient();
    appClient.setDefaultOptions({ queries: { ...appClient.getDefaultOptions().queries, retry: false } });
    render(<QueryClientProvider client={appClient}><EventParticipationClient /></QueryClientProvider>);
    await screen.findByRole('listitem', { name: '가을 워크숍' });

    const input = screen.getByLabelText('행사명 · 내용');
    await user.type(input, '신년');
    await user.click(screen.getByRole('button', { name: '내 신청' }));

    expect(screen.queryByRole('listitem', { name: '가을 워크숍' })).not.toBeInTheDocument();
    expect(screen.getByText('행사 목록을 불러오는 중입니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('행사명 · 내용')).toHaveValue('신년');
    expect(screen.getByRole('button', { name: '내 신청' })).toHaveFocus();
    expect(mocks.getOpenEvents).toHaveBeenLastCalledWith({ page: 1, size: 20, scope: 'MINE' });

    await act(async () => { resolvePending({ list: [], total: 0 }); });
    expect(await screen.findByText('선택한 조건에 맞는 행사가 없습니다.')).toBeInTheDocument();
    expect(screen.getByTestId('empty-recovery-bar')).toBeInTheDocument();
  });

  it('같은 검색어·범위의 쪽 이동 중에는 이전 쪽 카드와 페이지네이션 버튼 초점을 유지한다', async () => {
    const user = userEvent.setup();
    let resolvePage2!: (val: { list: Array<typeof open>; total: number }) => void;
    mocks.getOpenEvents
      .mockResolvedValueOnce({ list: [open], total: 21 })
      .mockReturnValueOnce(new Promise((resolve) => { resolvePage2 = resolve; }));
    const appClient = createAppQueryClient();
    appClient.setDefaultOptions({ queries: { ...appClient.getDefaultOptions().queries, retry: false } });
    render(<QueryClientProvider client={appClient}><EventParticipationClient /></QueryClientProvider>);
    await screen.findByRole('listitem', { name: '가을 워크숍' });

    const page2Btn = screen.getByRole('button', { name: '2' });
    await user.click(page2Btn);

    expect(screen.getByRole('listitem', { name: '가을 워크숍' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '2' })).toHaveFocus();
    expect(mocks.getOpenEvents).toHaveBeenLastCalledWith({ page: 2, size: 20 });

    await act(async () => {
      resolvePage2({ list: [{ ...open, evntSn: 51, evntNm: '둘째 쪽 행사' }], total: 21 });
    });
    expect(await screen.findByRole('listitem', { name: '둘째 쪽 행사' })).toBeInTheDocument();
  });

});
