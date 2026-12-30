import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { announceNotificationsChanged } from '@/lib/notifications/notification-sync';
import type * as ReportBoxServiceModule from '@/services/business/report/reportBoxService';
import ReportBoxClient from '../ReportBoxClient';

const mocks = vi.hoisted(() => ({ permissions: ['WORK_RPT_READ', 'WORK_RPT_UPDATE'], canOpenMemoReports: false, getReports: vi.fn(), open: vi.fn(), saveOpinion: vi.fn(), toast: vi.fn(), confirm: vi.fn(), search: '' }));
vi.mock('next/navigation', () => ({ usePathname: () => '/reports', useSearchParams: () => new URLSearchParams(mocks.search) }));
vi.mock('@/lib/auth/page-access', () => ({
  canOpenPage: (_user: unknown, href: string) => href === '/admin/operation/memo-reports' && mocks.canOpenMemoReports,
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }),
  useOptionalAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/report/reportBoxService', async (load) => ({
  ...await load<typeof ReportBoxServiceModule>(),
  reportBoxService: { getReports: mocks.getReports, open: mocks.open, saveOpinion: mocks.saveOpinion },
}));

// 번호는 종류 안에서만 하나라, 두 종류가 같은 번호를 쓰는 경우를 기본 자료로 둔다.
const WORK = { kind: 'WORK', reportSn: 5, title: '주간 업무', reportYmd: '20261224', personNm: '김작성', receiverCount: 2, read: false, answered: false };
const MEMO = { kind: 'MEMO', reportSn: 5, title: '장비 현황', reportYmd: '20261223', personNm: '이주임', receiverCount: 1, read: true, answered: true };
const DETAIL = { kind: 'WORK', reportSn: 5, title: '주간 업무', reportYmd: '20261224', content: '이번 주에 한 일', authorNm: '김작성', mine: false,
  receiverCount: 2, receivers: [{ userNm: '박팀장', me: true, readAt: '2026-12-24T10:00:00' }], answerable: true, readToken: 'a'.repeat(64) };

const show = (box: 'RECEIVED' | 'SENT', client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) => render(
  <QueryClientProvider client={client}><ReportBoxClient box={box} /></QueryClientProvider>,
);

describe('보고함', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.permissions = ['WORK_RPT_READ', 'WORK_RPT_UPDATE'];
    mocks.canOpenMemoReports = false;
    mocks.search = '';
    mocks.getReports.mockResolvedValue({ list: [WORK, MEMO], total: 2 });
    mocks.open.mockResolvedValue(DETAIL);
  });

  it('두 종류의 보고를 한 목록에 보이고 읽지 않은 것과 의견을 남긴 것을 가른다', async () => {
    show('RECEIVED');
    const work = (await screen.findByText('주간 업무')).closest('tr')!;
    const memo = screen.getByText('장비 현황').closest('tr')!;

    expect(within(work).getByText('업무 보고')).toBeInTheDocument();
    expect(within(work).getByText('안 읽음')).toBeInTheDocument();
    expect(within(memo).getByText('메모 보고')).toBeInTheDocument();
    expect(within(memo).getByText('지시 남김')).toBeInTheDocument();
    expect(mocks.getReports).toHaveBeenCalledWith({ box: 'RECEIVED', unread: false, searchKeyword: undefined, page: 1, size: 20 });
  });

  it('번호가 같은 두 종류 가운데 고른 종류의 보고를 연다', async () => {
    show('RECEIVED');
    fireEvent.click(await screen.findByRole('button', { name: '메모 보고 장비 현황 열기' }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1));
    expect(mocks.open.mock.calls[0]![0]).toMatchObject({ kind: 'MEMO', reportSn: 5 });
  });

  it('통합 검색이 준 주소로 들어오면 목록에 없는 보고도 바로 열고, 주소를 지워 새로고침에 다시 열리지 않게 한다', async () => {
    const replaceState = vi.spyOn(window.history, 'replaceState');
    mocks.search = 'report=MEMO-77';
    show('RECEIVED');

    await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1));
    expect(mocks.open.mock.calls[0]![0]).toEqual({ kind: 'MEMO', reportSn: 77 });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/reports');
    replaceState.mockRestore();
  });

  it('창을 열어 둔 채 다른 보고의 주소로 바뀌면 쓰던 의견을 지키려고 창을 바꾸지 않는다', async () => {
    mocks.search = 'report=WORK-5';
    mocks.open.mockResolvedValue({ ...DETAIL, attachments: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = show('RECEIVED', client);
    fireEvent.change(await screen.findByRole('textbox', { name: /의견/ }), { target: { value: '쓰던 의견' } });

    mocks.search = 'report=MEMO-77';
    view.rerender(<QueryClientProvider client={client}><ReportBoxClient box="RECEIVED" /></QueryClientProvider>);

    expect(screen.getByRole('textbox', { name: /의견/ })).toHaveValue('쓰던 의견');
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  it('주소의 보고 값이 형식에 맞지 않으면 아무 보고도 열지 않는다', async () => {
    mocks.search = 'report=MEMO-0';
    show('RECEIVED');
    await screen.findByText('주간 업무');
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it('안 읽은 것만 고르면 첫 쪽부터 다시 읽는다', async () => {
    show('RECEIVED');
    await screen.findByText('주간 업무');
    const toggle = screen.getByRole('checkbox', { name: '안 읽은 것만' });
    expect(toggle).toHaveTextContent('안 읽은 것만');
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(expect.objectContaining({ unread: true, page: 1 })));
  });

  it('보낸 보고에는 받는 사람과 모두 읽었는지를 보이고 안 읽은 것 고르기는 없다', async () => {
    mocks.getReports.mockResolvedValue({ list: [{ ...WORK, personNm: '박팀장', read: true }], total: 1 });
    show('SENT');
    expect(await screen.findByText('박팀장 외 1명')).toBeInTheDocument();
    expect(screen.getByText('모두 읽음')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '안 읽은 것만' })).not.toBeInTheDocument();
  });

  it('받은 사람의 계정이 모두 지워진 보고를 모두 읽었다고 하지 않는다', async () => {
    mocks.getReports.mockResolvedValue({ list: [{ ...WORK, personNm: undefined, receiverCount: 0, read: false }], total: 1 });
    show('SENT');
    expect(await screen.findByText('받는 사람 없음')).toBeInTheDocument();
  });

  it('보고를 읽고 닫으면 종류에 따라 메모 보고 또는 업무 보고 화면이 들고 있던 같은 보고 캐시도 낡은 것으로 돌린다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const memoHeld = [['memo-reports', 'received'], ['memo-report-detail', 'member', 5]];
    const workHeld = [['work-reports', '', '0', 'all', 1, 10]];
    for (const key of memoHeld) client.setQueryData(key, { drctnMttr: null });
    for (const key of workHeld) client.setQueryData(key, { list: [], total: 0 });
    const closeOpened = async (name: string) => {
      fireEvent.click(await screen.findByRole('button', { name }));
      fireEvent.click(within(await screen.findByRole('dialog')).getAllByRole('button', { name: '닫기' }).at(-1)!);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    };
    show('RECEIVED', client);

    await closeOpened('업무 보고 주간 업무 열기');
    expect(memoHeld.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([false, false]);
    expect(workHeld.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true]);
    await closeOpened('메모 보고 장비 현황 열기');
    expect(memoHeld.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true]);
  });

  it('1만 건을 넘으면 서버가 주는 데까지만 쪽을 내고 제목으로 찾으라고 한다', async () => {
    mocks.getReports.mockResolvedValue({ list: [WORK], total: 10_001 });
    show('RECEIVED');
    expect(await screen.findByText(/최근 1만 건까지만 넘겨 볼 수 있습니다/)).toBeInTheDocument();
    expect(screen.getByText(/\/\s*500/)).toBeInTheDocument();
  });

  it('창을 닫으면 읽음 표시를 맞추려고 목록을 다시 읽는다', async () => {
    show('RECEIVED');
    fireEvent.click(await screen.findByRole('button', { name: '업무 보고 주간 업무 열기' }));
    const dialog = await screen.findByRole('dialog', { name: '주간 업무' });
    mocks.getReports.mockResolvedValue({ list: [{ ...WORK, read: true }, MEMO], total: 2 });
    fireEvent.click(within(dialog).getAllByRole('button', { name: '닫기' }).at(-1)!);
    expect(await screen.findByText('읽음')).toBeInTheDocument();
  });

  it('보고 있는 동안 보고 도착 알림이 오면 다시 읽는다', async () => {
    show('RECEIVED');
    await screen.findByText('주간 업무');
    mocks.getReports.mockResolvedValue({ list: [{ ...WORK, reportSn: 6, title: '새로 온 보고' }, WORK, MEMO], total: 3 });
    act(() => { announceNotificationsChanged('header'); });
    expect(await screen.findByText('새로 온 보고')).toBeInTheDocument();
  });

  it('보고함 전환은 navigation 슬롯에 배치하고 MEMO_RPT_READ 가 없으면 종류 필터를 숨긴다', async () => {
    show('RECEIVED');
    await screen.findByText('주간 업무');
    const navSlot = screen.getByTestId('work-list-navigation');
    expect(within(navSlot).getByRole('navigation', { name: '보고함' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '보고 종류' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: '의견 여부' })).toBeInTheDocument();
  });

  it('MEMO_RPT_READ 보유 시 종류·의견·지시·안 읽음 필터와 0건 복구 막대를 제공하고 초기화가 모든 조건을 비운다', async () => {
    mocks.canOpenMemoReports = true;
    show('RECEIVED');
    await screen.findByText('주간 업무');
    expect(screen.getByRole('group', { name: '보고 종류' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '메모 보고' }));
    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ box: 'RECEIVED', kind: 'MEMO', page: 1 }),
    ));
    fireEvent.click(screen.getByRole('button', { name: '의견·지시 있음' }));
    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ box: 'RECEIVED', kind: 'MEMO', answered: true, page: 1 }),
    ));
    fireEvent.click(screen.getByRole('checkbox', { name: '안 읽은 것만' }));

    mocks.getReports.mockResolvedValue({ list: [], total: 0 });
    fireEvent.change(screen.getByRole('textbox', { name: '제목' }), { target: { value: '없는제목' } });
    expect(await screen.findByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    expect(await screen.findByText('"없는제목" 및 선택한 조건에 맞는 보고가 없습니다.')).toBeInTheDocument();
    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '안 읽은 것만 해제' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '전체 종류에서 찾기' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '의견·지시 조건 해제' })).toBeInTheDocument();

    // Esc(IME 비조합)로 전체 초기화
    fireEvent.keyDown(screen.getByRole('textbox', { name: '제목' }), { key: 'Escape' });
    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(
      { box: 'RECEIVED', unread: false, searchKeyword: undefined, page: 1, size: 20 },
    ));
    expect(screen.getByRole('checkbox', { name: '안 읽은 것만' })).not.toBeChecked();
  });
});
