import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { announceNotificationsChanged } from '@/lib/notifications/notification-sync';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type * as ReservationServiceModule from '@/services/business/reservation/reservationService';
import MyReservationsClient from '../mine/MyReservationsClient';
import ReservationTimetableClient from '../ReservationTimetableClient';

const mocks = vi.hoisted(() => ({ permissions: ['RSVT_READ'], today: '20261224', get: vi.fn(), getTimetable: vi.fn(), getMine: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }),
  useOptionalAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }),
}));
vi.mock('@/lib/date/today-ymd', () => ({ getTodayYmd: () => mocks.today }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/reservation/reservationService', async (load) => ({
  ...await load<typeof ReservationServiceModule>(),
  reservationService: { get: mocks.get, getTimetable: mocks.getTimetable, getMine: mocks.getMine },
}));

const ROOM = { rsrcSn: 1, rsrcSeCd: 'ROOM', rsrcNm: '대회의실', rsrcPstnNm: '본관 3층', actcNope: 20, usable: true, bookings: [
  { rsvtSn: 31, mine: true, rsvtNm: '주간 회의', rsvtBgngDt: '2026-12-24T09:00:00', rsvtEndDt: '2026-12-24T10:00:00' },
  { mine: false, rsvtBgngDt: '2026-12-24T11:00:00', rsvtEndDt: '2026-12-25T01:00:00' },
] };
const CAR = { rsrcSn: 2, rsrcSeCd: 'VHCL', rsrcNm: '업무용 차량', usable: false, bookings: [] };
const DETAIL = { rsvtSn: 31, version: 0, rsrcSn: 1, rsrcSeCd: 'ROOM', rsrcNm: '대회의실', rsvtNm: '주간 회의',
  rsvtBgngDt: '2026-12-24T09:00:00', rsvtEndDt: '2026-12-24T10:00:00', mine: true, started: false, changeable: true };

const show = (ui: ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
);
const row = (name: string) => screen.findByRole('listitem', { name });

describe('시간표', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.permissions = ['RSVT_READ'];
    mocks.today = '20261224';
    mocks.getTimetable.mockResolvedValue({ ymd: '20261224', rows: [ROOM, CAR] });
    mocks.get.mockResolvedValue(DETAIL);
  });

  it('내 예약은 열 수 있고, 볼 수 없는 예약은 그날 몫의 시간만 글자로 보인다', async () => {
    show(<ReservationTimetableClient todayYmd="20261224" />);
    const room = within(await row('대회의실'));

    expect(room.getByText('11:00~24:00').closest('li')).toHaveTextContent('11:00~24:00 예약됨');
    expect(room.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(room.getByRole('button', { name: '09:00~10:00 내 예약 · 주간 회의' }));
    expect(await screen.findByRole('dialog', { name: '회의실 예약' })).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledWith(31);
  });

  it('예약 담당자에게 실려 온 남의 예약은 누가 무엇에 쓰는지 보인다', async () => {
    mocks.getTimetable.mockResolvedValue({ ymd: '20261224', rows: [{ ...ROOM, bookings: [
      { rsvtSn: 40, mine: false, bkrNm: '박담당', deptNm: '총무과', rsvtNm: '면접', rsvtBgngDt: '2026-12-24T13:00:00', rsvtEndDt: '2026-12-24T14:00:00' },
    ] }] });
    show(<ReservationTimetableClient todayYmd="20261224" />);

    expect(await screen.findByRole('button', { name: '13:00~14:00 박담당 · 총무과 · 면접' })).toBeInTheDocument();
  });

  it('예약 단추는 등록 권한이 있을 때 예약을 받는 자원에만 있고, 고른 자원으로 창을 연다', async () => {
    const first = show(<ReservationTimetableClient todayYmd="20261224" />);
    await row('대회의실');
    expect(screen.queryByRole('button', { name: /예약$/ })).not.toBeInTheDocument();
    first.unmount();

    mocks.permissions = ['RSVT_READ', 'RSVT_CREATE'];
    show(<ReservationTimetableClient todayYmd="20261224" />);
    expect(within(await row('업무용 차량')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(await row('업무용 차량')).getByText('예약 안 받음')).toBeInTheDocument();
    fireEvent.click(within(await row('대회의실')).getByRole('button', { name: '대회의실 예약' }));
    expect(await within(await screen.findByRole('dialog', { name: '예약' })).findByLabelText(/^회의실·차량/)).toHaveValue('1');
  });

  it('자정이 지난 뒤의 예약과 오늘 단추는 새 날짜를 쓴다', async () => {
    mocks.permissions = ['RSVT_READ', 'RSVT_CREATE'];
    show(<ReservationTimetableClient todayYmd="20261224" />);
    await row('대회의실');
    mocks.today = '20261225';

    fireEvent.click(screen.getByRole('button', { name: '예약' }));
    expect(await within(await screen.findByRole('dialog', { name: '예약' })).findByLabelText(/^시작일/)).toHaveValue('2026-12-25');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.getByLabelText('조회할 날짜')).toHaveValue('2026-12-24');
    fireEvent.click(screen.getByRole('button', { name: '오늘' }));
    expect(screen.getByLabelText('조회할 날짜')).toHaveValue('2026-12-25');
  });

  it('날짜를 옮기면 그날을 읽고, 구분으로 좁힌다', async () => {
    show(<ReservationTimetableClient todayYmd="20261224" />);
    await row('대회의실');
    fireEvent.click(screen.getByRole('button', { name: '차량' }));
    expect(screen.queryByRole('listitem', { name: '대회의실' })).not.toBeInTheDocument();
    expect(await row('업무용 차량')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다음 날' }));
    await waitFor(() => expect(mocks.getTimetable).toHaveBeenLastCalledWith('20261225'));
    expect(screen.getByRole('heading', { name: '2026-12-25 (금)' })).toBeInTheDocument();
  });

  it('자원이 없으면 등록할 수 있는 사람에게만 관리 화면을 알려 준다', async () => {
    mocks.getTimetable.mockResolvedValue({ ymd: '20261224', rows: [] });
    const first = show(<ReservationTimetableClient todayYmd="20261224" />);
    expect(await screen.findByText(/아직 등록되지 않았습니다/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '예약 자원 관리' })).not.toBeInTheDocument();
    first.unmount();

    mocks.permissions = ['RSVT_READ', 'RSRC_READ'];
    show(<ReservationTimetableClient todayYmd="20261224" />);
    expect(await screen.findByRole('link', { name: '예약 자원 관리' })).toHaveAttribute('href', '/admin/operation/resources');
  });

  it('예약 내비게이션을 헤더 아래로 분리하고 구분 필터는 유지하되 날짜는 유지하지 않으며 0건 복구를 제공한다', async () => {
    mocks.getTimetable.mockResolvedValue({ ymd: '20261224', rows: [ROOM] });
    const view = show(<ReservationTimetableClient todayYmd="20261224" />);
    await row('대회의실');
    expect(within(screen.getByTestId('work-list-navigation')).getByRole('navigation', { name: '예약 화면' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '차량' }));
    expect(await screen.findByText('등록된 차량이 없습니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음 날' }));
    await waitFor(() => expect(mocks.getTimetable).toHaveBeenLastCalledWith('20261225'));

    view.unmount();
    show(<ReservationTimetableClient todayYmd="20261224" />);
    expect(await screen.findByText('등록된 차량이 없습니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('조회할 날짜')).toHaveValue('2026-12-24');

    fireEvent.click(screen.getByRole('button', { name: '전체 구분 보기' }));
    expect(await row('대회의실')).toBeInTheDocument();
  });
});

describe('내 예약', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.getMine.mockImplementation(async ({ past }: { past: boolean }) => (past
      ? { list: [{ ...DETAIL, rsvtSn: 7, rsvtNm: '취소한 회의', changeable: false, rsvtRtrcnDt: '2026-12-01T10:00:00' }], total: 1 }
      : { list: [{ ...DETAIL, started: true }], total: 1 }));
    mocks.get.mockResolvedValue(DETAIL);
  });

  it('앞으로의 예약과 지난 예약을 나누어 읽고, 취소된 예약도 남아 있다', async () => {
    show(<MyReservationsClient />);
    expect(await screen.findByText('주간 회의')).toBeInTheDocument();
    expect(screen.getByText('사용 중')).toBeInTheDocument();
    expect(mocks.getMine).toHaveBeenLastCalledWith({ past: false, page: 1, size: 20 });

    fireEvent.click(screen.getByRole('button', { name: '지난 예약' }));
    expect(await screen.findByText('취소한 회의')).toBeInTheDocument();
    expect(screen.getByText('취소됨')).toBeInTheDocument();
    expect(mocks.getMine).toHaveBeenLastCalledWith({ past: true, page: 1, size: 20 });
  });

  it('지난 예약을 불러오는 동안 앞으로의 예약을 지난 것처럼 보이지 않는다', async () => {
    // 앱의 기본 설정은 앞 쪽의 목록을 남겨 둔다. 그 설정에서도 기간을 바꾸면 남기지 않아야 한다.
    render(<QueryClientProvider client={createAppQueryClient()}><MyReservationsClient /></QueryClientProvider>);
    await screen.findByText('주간 회의');
    mocks.getMine.mockReturnValue(new Promise(() => {}));

    fireEvent.click(screen.getByRole('button', { name: '지난 예약' }));

    await waitFor(() => expect(mocks.getMine).toHaveBeenLastCalledWith({ past: true, page: 1, size: 20 }));
    expect(screen.queryByText('주간 회의')).not.toBeInTheDocument();
  });

  it('보고 있는 동안 취소 알림이 오면 다시 읽는다', async () => {
    show(<MyReservationsClient />);
    await screen.findByText('주간 회의');
    const [reservation] = (await mocks.getMine.mock.results[0]?.value).list;
    mocks.getMine.mockResolvedValue({ list: [{ ...reservation, rsvtRtrcnDt: '2026-12-24T08:00:00' }], total: 1 });

    act(() => announceNotificationsChanged('header'));

    expect(await screen.findByText('취소됨')).toBeInTheDocument();
  });

  it('상세를 누르면 그 예약을 다시 읽어 연다', async () => {
    show(<MyReservationsClient />);
    fireEvent.click(await screen.findByRole('button', { name: /대회의실 .* 상세$/ }));
    expect(await screen.findByRole('dialog', { name: '회의실 예약' })).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledWith(31);
  });

  it('내 예약 전환을 navigation 슬롯에 두고 구분·취소 상태·키워드 필터와 0건 복구 막대를 제공한다', async () => {
    show(<MyReservationsClient />);
    await screen.findByText('주간 회의');
    expect(within(screen.getByTestId('work-list-navigation')).getByRole('navigation', { name: '예약 화면' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '차량' }));
    await waitFor(() => expect(mocks.getMine).toHaveBeenLastCalledWith(
      expect.objectContaining({ past: false, rsrcSeCd: 'VHCL', page: 1, size: 20 }),
    ));
    fireEvent.click(screen.getByRole('button', { name: '취소 예약' }));
    await waitFor(() => expect(mocks.getMine).toHaveBeenLastCalledWith(
      expect.objectContaining({ past: false, rsrcSeCd: 'VHCL', cancelled: true, page: 1, size: 20 }),
    ));

    mocks.getMine.mockResolvedValue({ list: [], total: 0 });
    fireEvent.change(screen.getByRole('textbox', { name: '자원·목적' }), { target: { value: '출장' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    expect(await screen.findByText('"출장" 및 선택한 조건에 맞는 예약이 없습니다.')).toBeInTheDocument();
    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '전체 구분에서 찾기' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '예약 상태 조건 해제' })).toBeInTheDocument();

    fireEvent.click(within(recovery).getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => expect(mocks.getMine).toHaveBeenLastCalledWith({ past: false, page: 1, size: 20 }));
  });

  it('지난 예약·2쪽·유효 예약 상태에서 나갔다 다시 들어오면 앞으로의 예약 1쪽부터 기본 조건으로 연다', async () => {
    mocks.getMine.mockImplementation(async () => ({
      list: [{ ...DETAIL, started: false }],
      total: 40,
    }));
    const view = show(<MyReservationsClient />);
    await screen.findByText('주간 회의');

    fireEvent.click(screen.getByRole('button', { name: '지난 예약' }));
    fireEvent.click(screen.getByRole('button', { name: '유효 예약' }));
    await waitFor(() => expect(mocks.getMine).toHaveBeenLastCalledWith({ past: true, cancelled: false, page: 1, size: 20 }));

    fireEvent.click(await screen.findByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(mocks.getMine).toHaveBeenLastCalledWith({ past: true, cancelled: false, page: 2, size: 20 }));

    view.unmount();
    mocks.getMine.mockClear();

    show(<MyReservationsClient />);
    await waitFor(() => expect(mocks.getMine).toHaveBeenCalledWith({ past: false, page: 1, size: 20 }));
  });
});
