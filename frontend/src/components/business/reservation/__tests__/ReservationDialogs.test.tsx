import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type * as ReservationServiceModule from '@/services/business/reservation/reservationService';
import type { Reservation } from '@/services/business/reservation/reservationService';
import { ReservationDetailDialog } from '../ReservationDetailDialog';
import { ReservationFormDialog } from '../ReservationFormDialog';

const mocks = vi.hoisted(() => ({
  permissions: ['RSVT_READ', 'RSVT_CREATE', 'RSVT_UPDATE'],
  get: vi.fn(), getTimetable: vi.fn(), create: vi.fn(), update: vi.fn(), cancel: vi.fn(), toast: vi.fn(), confirm: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/reservation/reservationService', async (load) => ({
  ...await load<typeof ReservationServiceModule>(),
  reservationService: { get: mocks.get, getTimetable: mocks.getTimetable, create: mocks.create, update: mocks.update, cancel: mocks.cancel },
}));

const PERIOD = { beginDate: '2026-12-24', beginTime: '09:00', endDate: '2026-12-24', endTime: '10:00' };
const MINE: Reservation = {
  rsvtSn: 31, version: 4, rsrcSn: 1, rsrcSeCd: 'ROOM', rsrcNm: '대회의실', rsrcPstnNm: '본관 3층', rsvtNm: '주간 회의',
  rsvtBgngDt: '2026-12-24T14:00:00', rsvtEndDt: '2026-12-24T15:00:00', bkrNm: '김예약', mine: true, started: false, changeable: true,
};
const ROWS = [
  { rsrcSn: 1, rsrcSeCd: 'ROOM', rsrcNm: '대회의실', usable: true, bookings: [
    { rsvtSn: 31, mine: true, rsvtNm: '주간 회의', rsvtBgngDt: '2026-12-24T14:00:00', rsvtEndDt: '2026-12-24T15:00:00' },
    { rsvtBgngDt: '2026-12-23T18:00:00', rsvtEndDt: '2026-12-24T08:30:00' },
  ] },
  { rsrcSn: 2, rsrcSeCd: 'VHCL', rsrcNm: '업무용 차량', usable: true, bookings: [] },
  { rsrcSn: 3, rsrcSeCd: 'ROOM', rsrcNm: '공사 중인 방', usable: false, bookings: [] },
];
const TAKEN = Object.assign(new Error('conflict'), { isAxiosError: true, response: { status: 409, data: { message: '그 시간에는 다른 예약이 있습니다.' } } });
const NAME_ERROR = { response: { data: { errors: [{ field: 'rsvtNm', message: '쓸 수 없는 목적입니다.' }] } } };

let client: QueryClient;
const show = (ui: ReactElement) => render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
const field = (name: RegExp) => screen.getByLabelText(name);

describe('예약 창', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.permissions = ['RSVT_READ', 'RSVT_CREATE', 'RSVT_UPDATE'];
    mocks.getTimetable.mockResolvedValue({ ymd: '20261224', rows: ROWS });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  it('새 예약은 한 번만 보내고, 그 사이 다른 예약이 들어왔으면 입력을 남기고 시간표를 다시 읽는다', async () => {
    let reject!: (reason: unknown) => void;
    mocks.create.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
    const onClose = vi.fn();
    show(<ReservationFormDialog initial={{ rsrcSn: 1, period: PERIOD }} onClose={onClose} />);
    await screen.findByRole('option', { name: '[회의실] 대회의실' });
    fireEvent.change(field(/사용 목적/), { target: { value: '  예산 회의 ' } });
    const save = screen.getByRole('button', { name: '예약하기' });

    act(() => { fireEvent.click(save); fireEvent.click(save); });

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith({ rsrcSn: 1, rsvtNm: '예산 회의', rsvtBgngDt: '2026-12-24T09:00:00', rsvtEndDt: '2026-12-24T10:00:00' });
    expect(save).toBeDisabled();
    expect(field(/사용 목적/).closest('fieldset')).toBeDisabled();
    const reads = mocks.getTimetable.mock.calls.length;
    await act(async () => reject(TAKEN));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('그 시간에는 다른 예약이 있습니다.', 'error'));
    await waitFor(() => expect(mocks.getTimetable.mock.calls.length).toBeGreaterThan(reads));
    expect(field(/사용 목적/).closest('fieldset')).toBeEnabled();
    expect(field(/사용 목적/)).toHaveValue('  예산 회의 ');
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('비운 항목과 앞선 종료 시각은 보내지 않고 자리를 알려 준다', async () => {
    show(<ReservationFormDialog initial={{ period: { ...PERIOD, endTime: '08:00' } }} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '예약하기' }));

    expect(await screen.findAllByText('예약할 회의실이나 차량을 선택하세요.')).not.toHaveLength(0);
    expect(screen.getAllByText('사용 목적을 입력하세요.')).not.toHaveLength(0);
    await waitFor(() => expect(field(/회의실·차량/)).toHaveFocus());
    fireEvent.change(field(/회의실·차량/), { target: { value: '1' } });
    fireEvent.change(field(/사용 목적/), { target: { value: '회의' } });
    fireEvent.click(screen.getByRole('button', { name: '예약하기' }));
    expect(await screen.findAllByText('종료는 시작보다 늦어야 합니다. 자정을 넘기면 종료일을 다음 날로 바꾸세요.')).not.toHaveLength(0);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('서버가 항목을 지목하면 그 항목에 붙이고 입력을 남긴다', async () => {
    mocks.create.mockRejectedValue(NAME_ERROR);
    show(<ReservationFormDialog initial={{ rsrcSn: 1, period: PERIOD }} onClose={vi.fn()} />);
    await screen.findByRole('option', { name: '[회의실] 대회의실' });
    fireEvent.change(field(/사용 목적/), { target: { value: '회의' } });

    fireEvent.click(screen.getByRole('button', { name: '예약하기' }));

    expect(await screen.findAllByText('쓸 수 없는 목적입니다.')).not.toHaveLength(0);
    await waitFor(() => expect(field(/사용 목적/)).toHaveFocus());
    expect(field(/사용 목적/)).toHaveValue('회의');
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('고른 자원의 그날 예약된 시간을 알려 주되 고치고 있는 예약은 빼고, 예약을 받지 않는 자원은 고를 수 없다', async () => {
    show(<ReservationFormDialog reservation={MINE} onClose={vi.fn()} />);

    expect(await screen.findByText('시작일에 이미 예약된 시간: 00:00~08:30')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /공사 중인 방/ })).not.toBeInTheDocument();
    fireEvent.change(field(/회의실·차량/), { target: { value: '2' } });
    expect(await screen.findByText('시작일에 다른 예약이 없습니다.')).toBeInTheDocument();
  });

  it('쓰던 자원이 예약을 받지 않게 돼도 그 예약의 자원으로 남는다', async () => {
    show(<ReservationFormDialog reservation={{ ...MINE, rsrcSn: 3 }} onClose={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '[회의실] 공사 중인 방 (사용 안 함)' })).toBeInTheDocument();
    expect(field(/회의실·차량/)).toHaveValue('3');
  });

  it('이미 시작한 예약은 종료와 목적만 바꾸고 연 버전으로 보낸다', async () => {
    mocks.update.mockResolvedValue(undefined);
    const onClose = vi.fn();
    show(<ReservationFormDialog reservation={{ ...MINE, started: true }} onClose={onClose} />);
    await screen.findByRole('option', { name: '[회의실] 대회의실' });
    expect(field(/회의실·차량/)).toBeDisabled();
    expect(field(/시작일/)).toBeDisabled();
    expect(field(/시작 시각/)).toBeDisabled();
    expect(field(/종료일/)).toBeEnabled();
    fireEvent.change(field(/종료 시각/), { target: { value: '16:30' } });

    fireEvent.click(screen.getByRole('button', { name: '변경 저장' }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(31, {
      rsrcSn: 1, rsvtNm: '주간 회의', rsvtBgngDt: '2026-12-24T14:00:00', rsvtEndDt: '2026-12-24T16:30:00', version: 4,
    }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('고치는 동안 예약이 바뀌어 다시 읽혀도 처음 본 버전으로 보내 남의 변경을 덮지 않는다', async () => {
    mocks.get.mockResolvedValueOnce(MINE).mockResolvedValue({ ...MINE, version: 5, rsvtNm: '다른 창에서 고친 목적' });
    mocks.update.mockRejectedValue(TAKEN);
    show(<ReservationDetailDialog rsvtSn={31} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '변경' }));
    await screen.findByRole('option', { name: '[회의실] 대회의실' });
    // 다시 읽은 값은 다음 틱에 화면에 그려진다.
    await act(async () => { await client.invalidateQueries(); await new Promise((resolve) => { setTimeout(resolve, 20); }); });
    expect(mocks.get).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '변경 저장' }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(31, expect.objectContaining({ version: 4, rsvtNm: '주간 회의' })));
  });

  const openCancel = async (reservation: Reservation) => {
    mocks.get.mockResolvedValue(reservation);
    const onClose = vi.fn();
    show(<ReservationDetailDialog rsvtSn={31} onClose={onClose} />);
    fireEvent.click(await screen.findByRole('button', { name: '예약 취소' }));
    await screen.findByRole('dialog', { name: '예약 취소' });
    expect(mocks.cancel).not.toHaveBeenCalled();
    return onClose;
  };
  const confirmCancel = () => fireEvent.click(screen.getByRole('button', { name: '예약 취소' }));

  it('자기 예약은 사유 없이 취소하고 본 버전을 보낸다', async () => {
    mocks.cancel.mockResolvedValue(undefined);
    const onClose = await openCancel(MINE);
    expect(screen.queryByLabelText(/취소 사유/)).not.toBeInTheDocument();

    act(() => { confirmCancel(); confirmCancel(); });

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    expect(mocks.cancel).toHaveBeenCalledWith(31, 4, undefined);
  });

  it('ReservationCancelDialog: 남의 예약은 사유를 적어야 취소되고, 서버에 닿지 못하면 사유를 남긴다', async () => {
    mocks.cancel.mockRejectedValue(new Error('network'));
    const onClose = await openCancel({ ...MINE, mine: false });

    confirmCancel();
    expect(await screen.findAllByText('취소 사유를 입력하세요.')).not.toHaveLength(0);
    await waitFor(() => expect(field(/취소 사유/)).toHaveFocus());
    expect(mocks.cancel).not.toHaveBeenCalled();

    fireEvent.change(field(/취소 사유/), { target: { value: ' 시설 점검 ' } });
    confirmCancel();
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith(31, 4, '시설 점검'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(field(/취소 사유/)).toHaveValue(' 시설 점검 ');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('그 사이 바뀌어 취소가 거절되면 다시 읽은 상세로 돌아간다', async () => {
    mocks.cancel.mockRejectedValue(TAKEN);
    const onClose = await openCancel(MINE);
    mocks.get.mockResolvedValue({ ...MINE, version: 5, rsvtNm: '바뀐 회의' });

    confirmCancel();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('그 시간에는 다른 예약이 있습니다.', 'error'));
    expect(await screen.findByText('바뀐 회의')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '변경' })).toBeInTheDocument();
  });

  it.each([
    ['끝났거나 취소된 예약', { ...MINE, changeable: false }, ['RSVT_READ', 'RSVT_UPDATE']],
    ['바꿀 권한이 없는 사람', MINE, ['RSVT_READ']],
  ])('%s에는 변경과 취소가 없다', async (_, reservation, permissions) => {
    mocks.permissions = permissions;
    mocks.get.mockResolvedValue(reservation);
    show(<ReservationDetailDialog rsvtSn={31} onClose={vi.fn()} />);

    expect(await screen.findByRole('heading', { name: '대회의실' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '변경' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '예약 취소' })).not.toBeInTheDocument();
  });

  it('다시 읽었을 때 볼 수 없게 됐으면 앞서 읽은 내용과 단추를 남기지 않는다', async () => {
    client.setQueryData(['reservations', 'detail', 31], MINE);
    mocks.get.mockRejectedValue(Object.assign(new Error('gone'), { isAxiosError: true, response: { status: 404, data: {} } }));
    show(<ReservationDetailDialog rsvtSn={31} onClose={vi.fn()} />);

    expect(await screen.findByText('취소되었거나 볼 수 없는 예약입니다.')).toBeInTheDocument();
    expect(screen.queryByText('주간 회의')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '예약 취소' })).not.toBeInTheDocument();
  });

  it('고치는 중에 예약이 없어지면 창을 닫고 까닭을 알리되, 연결이 끊긴 것뿐이면 쓰던 내용을 남긴다', async () => {
    mocks.get.mockResolvedValue(MINE);
    show(<ReservationDetailDialog rsvtSn={31} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '변경' }));
    fireEvent.change(await screen.findByLabelText(/사용 목적/), { target: { value: '바꾼 회의' } });

    mocks.get.mockRejectedValue(Object.assign(new Error('down'), { isAxiosError: true, response: { status: 503, data: {} } }));
    // 조회 결과는 다음 틱에 그려진다. 기다리지 않으면 닫혔어도 아직 남아 있는 입력을 보고 지나간다.
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['reservations', 'detail', 31] });
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    });
    expect(field(/사용 목적/)).toHaveValue('바꾼 회의');

    mocks.get.mockRejectedValue(Object.assign(new Error('gone'), { isAxiosError: true, response: { status: 404, data: {} } }));
    await act(async () => { await client.invalidateQueries({ queryKey: ['reservations', 'detail', 31] }); });
    expect(await screen.findByText('취소되었거나 볼 수 없는 예약입니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '변경 저장' })).not.toBeInTheDocument();
  });

  it('날짜를 바꾼 뒤 시간표를 읽지 못해도 고른 자원이 그대로 보인다', async () => {
    show(<ReservationFormDialog initial={{ rsrcSn: 1, period: PERIOD }} onClose={vi.fn()} />);
    await screen.findByRole('option', { name: '[회의실] 대회의실' });
    mocks.getTimetable.mockRejectedValue(new Error('down'));

    fireEvent.change(field(/^시작일/), { target: { value: '2026-12-25' } });

    expect(await screen.findByText('이날의 예약을 불러오지 못했습니다. 저장할 때 겹치는지 다시 확인합니다.')).toBeInTheDocument();
    expect(field(/^회의실·차량/)).toHaveValue('1');
    expect(screen.getByRole('option', { name: '[회의실] 대회의실', selected: true })).toBeInTheDocument();
  });

  it('볼 수 없는 예약은 내용 없이 까닭만 알린다', async () => {
    mocks.get.mockRejectedValue(Object.assign(new Error('gone'), { isAxiosError: true, response: { status: 404, data: {} } }));
    show(<ReservationDetailDialog rsvtSn={31} onClose={vi.fn()} />);

    expect(await screen.findByText('취소되었거나 볼 수 없는 예약입니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '변경' })).not.toBeInTheDocument();
  });

  it('예약 창이 열린 뒤 저장 권한이 없어지면 직접 제출해도 요청을 보내지 않는다', async () => {
    const view = show(<ReservationFormDialog initial={{ rsrcSn: 1, period: PERIOD }} onClose={vi.fn()} />);
    await screen.findByRole('option', { name: '[회의실] 대회의실' });
    fireEvent.change(field(/사용 목적/), { target: { value: '권한 회수 시험' } });
    mocks.permissions = ['RSVT_READ'];
    view.rerender(<QueryClientProvider client={client}><ReservationFormDialog initial={{ rsrcSn: 1, period: PERIOD }} onClose={vi.fn()} /></QueryClientProvider>);

    const save = screen.getByRole('button', { name: '예약하기' });
    expect(save).toBeDisabled();
    fireEvent.submit(document.getElementById('reservation-form')!);
    await act(async () => { await Promise.resolve(); });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
