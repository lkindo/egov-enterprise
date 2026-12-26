import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useContext, type ReactElement } from 'react';
import { failure, record, request } from '@/components/business/workrequest/__tests__/work-request-fixture';
import { UnsavedChangesProvider } from '@/contexts/UnsavedChangesContext';
import { announceNotificationsChanged } from '@/lib/notifications/notification-sync';
import type * as WorkRequestServiceModule from '@/services/business/workrequest/workRequestService';
import WorkRequestDetailClient from '../[id]/WorkRequestDetailClient';
import RequestInboxClient from '../desk/RequestInboxClient';
import MyRequestsClient from '../MyRequestsClient';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[], push: vi.fn(), leave: vi.fn(), getDesks: vi.fn(), getMine: vi.fn(), getInbox: vi.fn(), get: vi.fn(), getRecords: vi.fn(),
  assign: vi.fn(), cancel: vi.fn(), create: vi.fn(), update: vi.fn(), transfer: vi.fn(), reject: vi.fn(), complete: vi.fn(), reopen: vi.fn(), toast: vi.fn(), confirm: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => useContext(AppRouterContext) ?? { push: mocks.push, back: vi.fn() }, usePathname: () => '/requests', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/navigation/use-return-to-list', () => ({ useReturnToList: () => mocks.leave }));
vi.mock('@/app/components/patterns/page-breadcrumb-slot', () => ({ PageBreadcrumbSlot: () => null }));
vi.mock('@/app/components/ui/attachment-file-list', () => ({ AttachmentFileList: ({ atchFileSn }: { atchFileSn: number }) => <p>{`첨부 묶음 ${atchFileSn}`}</p> }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/workrequest/workRequestService', async (load) => ({ ...await load<typeof WorkRequestServiceModule>(), workRequestService: { ...mocks, assign: mocks.assign, cancel: mocks.cancel } }));

const DESK = { dmndCnterSn: 1, dmndCnterNm: '전산 지원', accepting: true, inInbox: false };
const ROW = { taskDmndSn: 7, dmndCnterNm: '전산 지원', dmndTtl: '노트북이 켜지지 않습니다', dmndSttsCd: 'WAIT', requesterNm: '김요청', requesterDeptNm: '총무과', crtDt: '2026-12-25T09:30:00', hopeYmd: '20270105' };
const page = (list: object[]) => ({ list, total: list.length });
const show = (ui: ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
);

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
  window.sessionStorage.clear();
  mocks.permissions = ['TASK_DMND_READ', 'TASK_DMND_CREATE', 'TASK_DMND_UPDATE'];
  mocks.getDesks.mockResolvedValue([DESK]);
  mocks.getMine.mockResolvedValue(page([ROW]));
  mocks.getInbox.mockResolvedValue(page([ROW]));
  mocks.getRecords.mockResolvedValue(page([]));
});

describe('내 요청', () => {
  it('상세로 가는 제목과 상태를 보이고, 접수함은 담당하는 창구가 있을 때만 보인다', async () => {
    const first = show(<MyRequestsClient />);
    expect(await screen.findByRole('link', { name: ROW.dmndTtl })).toHaveAttribute('href', '/requests/7');
    expect(screen.getByText('접수 대기')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '업무 요청 화면' })).not.toBeInTheDocument();
    first.unmount();

    mocks.getDesks.mockResolvedValue([{ ...DESK, inInbox: true }]);
    show(<MyRequestsClient />);
    expect(await screen.findByRole('link', { name: '접수함' })).toHaveAttribute('href', '/requests/desk');
  });

  it('상태로 거르면 첫 쪽부터 읽고, 다녀와도 고른 상태가 남는다', async () => {
    const first = show(<MyRequestsClient />);
    await screen.findByRole('link', { name: ROW.dmndTtl });
    fireEvent.click(screen.getByRole('button', { name: '끝남' }));
    await waitFor(() => expect(mocks.getMine).toHaveBeenLastCalledWith({ status: 'CLOSED', page: 1, size: 20 }));
    first.unmount();
    show(<MyRequestsClient />);
    expect(await screen.findByRole('button', { name: '끝남' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('요청을 받는 창구가 없으면 요청 단추 대신 안내하고, 창구를 볼 수 있는 관리자에게만 길을 준다', async () => {
    mocks.getDesks.mockResolvedValue([{ ...DESK, accepting: false, inInbox: true }]);
    const first = show(<MyRequestsClient />);
    expect(await screen.findByText('지금 요청을 받는 창구가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '요청하기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '요청 창구 관리' })).not.toBeInTheDocument();
    first.unmount();

    mocks.permissions = [...mocks.permissions, 'DMND_CNTER_READ'];
    show(<MyRequestsClient />);
    expect(await screen.findByRole('link', { name: '요청 창구 관리' })).toHaveAttribute('href', '/admin/operation/request-desks');
  });

  it('처리 알림이 오면 목록을 다시 읽는다', async () => {
    show(<MyRequestsClient />);
    await screen.findByRole('link', { name: ROW.dmndTtl });
    const reads = mocks.getMine.mock.calls.length;
    act(() => announceNotificationsChanged('header'));
    await waitFor(() => expect(mocks.getMine.mock.calls.length).toBeGreaterThan(reads));
  });
});

describe('접수함', () => {
  it('기본은 끝나지 않은 요청이고, 담당하는 창구가 여럿이면 창구로 거른다', async () => {
    mocks.getDesks.mockResolvedValue([{ ...DESK, inInbox: true }, { dmndCnterSn: 2, dmndCnterNm: '시설 관리', accepting: false, inInbox: true }, { dmndCnterSn: 3, dmndCnterNm: '남의 창구', accepting: true, inInbox: false }]);
    mocks.getInbox.mockResolvedValue(page([{ ...ROW, handling: true, handlerNm: '박담당', dmndSttsCd: 'DOING' }]));
    show(<RequestInboxClient />);
    const row = (await screen.findByRole('link', { name: ROW.dmndTtl })).closest('tr') as HTMLElement;
    expect(within(row).getByText('나')).toBeInTheDocument();
    expect(within(row).getByText('김요청 (총무과)')).toBeInTheDocument();
    expect(mocks.getInbox).toHaveBeenCalledWith({ status: 'OPEN', page: 1, size: 20 });
    expect(within(screen.getByRole('combobox', { name: '창구' })).queryByRole('option', { name: '남의 창구' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: '창구' }), { target: { value: '2' } });
    await waitFor(() => expect(mocks.getInbox).toHaveBeenLastCalledWith({ status: 'OPEN', page: 1, size: 20, dmndCnterSn: 2 }));
  });

  it('담당하는 창구가 없으면 그렇게 말한다', async () => {
    mocks.getInbox.mockResolvedValue(page([]));
    show(<RequestInboxClient />);
    expect(await screen.findByText('담당하는 창구가 없습니다.')).toBeInTheDocument();
  });
});

describe('요청 상세', () => {
  const buttons = () => within(screen.getByRole('group', { name: '요청 처리' })).getAllByRole('button').map((button) => button.textContent);

  const fill = async (dialog: string, fields: [RegExp, string][], action: string) => {
    const opened = await screen.findByRole('dialog', { name: dialog });
    for (const [name, value] of fields) fireEvent.change(await within(opened).findByLabelText(name), { target: { value } });
    fireEvent.click(within(opened).getByRole('button', { name: action }));
  };
  const transferable = () => {
    mocks.get.mockResolvedValue(request({ actions: ['TRANSFER', 'TALK'] }));
    mocks.getDesks.mockResolvedValue([DESK, { ...DESK, dmndCnterSn: 2, dmndCnterNm: '시설 관리' }]);
    mocks.transfer.mockResolvedValue(undefined);
  };
  const transfer = async () => {
    await screen.findByRole('option', { name: '시설 관리' });
    await fill('다른 창구로 넘기기', [[/^넘길 창구/, '2'], [/^넘기는 사유/, '시설 쪽 일입니다.']], '넘기기');
  };

  it('쓰던 말이 있으면 넘기기 전에 묻고, 넘긴 뒤에는 되묻지 않고 떠난다', async () => {
    transferable();
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValue(false);
    const router = { bfcacheId: 'test-page', push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() };
    show(<AppRouterContext.Provider value={router}><UnsavedChangesProvider><WorkRequestDetailClient taskDmndSn={7} /></UnsavedChangesProvider></AppRouterContext.Provider>);
    const open = await screen.findByRole('button', { name: '다른 창구로 넘기기' });
    fireEvent.change(screen.getByLabelText(/^남길 말/), { target: { value: '쓰던 말' } });
    fireEvent.click(open);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('쓰던 말') }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^남길 말/)).toHaveValue('쓰던 말');

    fireEvent.click(open);
    await transfer();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/requests/desk'));
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(mocks.confirm, '이미 넘긴 요청에 남아 있을 길을 주지 않는다').toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('group', { name: '요청 처리' })).not.toBeInTheDocument();
    expect(screen.queryByText('어제부터 그렇습니다.')).not.toBeInTheDocument();
  });

  it('넘긴 요청은 더 볼 수 없으므로 상세와 기록을 다시 읽지 않고 접수함으로 간다', async () => {
    transferable();
    show(<WorkRequestDetailClient taskDmndSn={7} />);
    fireEvent.click(await screen.findByRole('button', { name: '다른 창구로 넘기기' }));
    await transfer();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/requests/desk'));
    expect(mocks.confirm).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.getRecords).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['내가 맡기', mocks.assign, undefined],
    ['요청 취소', mocks.cancel, undefined],
    ['담당자 정하기', mocks.assign, () => fill('담당자 정하기', [[/^담당자/, 'H2']], '맡기기')],
    ['수정', mocks.update, () => fill('요청 수정', [], '수정 저장')],
    ['완료', mocks.complete, () => fill('요청 완료', [[/^처리한 내용/, '고쳤습니다.']], '완료')],
    ['반려', mocks.reject, () => fill('요청 반려', [[/^반려 사유/, '받지 않는 일입니다.']], '반려')],
    ['다시 열기', mocks.reopen, () => fill('요청 다시 열기', [[/^다시 여는 사유/, '또 그렇습니다.']], '다시 열기')],
  ] as const)('%s 가 기록의 첫 조회보다 먼저 끝나도 방금 한 일이 기록에서 빠지지 않는다', async (action, save, submit) => {
    let arrive!: (records: object) => void;
    mocks.getRecords.mockReset();
    mocks.getRecords.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }))
      .mockResolvedValue(page([record({ prcsCn: '방금 한 일' })]));
    mocks.get.mockResolvedValue(request({ actions: ['ASSIGN', 'CANCEL', 'EDIT', 'COMPLETE', 'REJECT', 'REOPEN'], candidates: [{ picId: 'H1', picNm: '박담당', me: true }, { picId: 'H2', picNm: '이담당', me: false }] }));
    mocks.confirm.mockResolvedValue(true);
    save.mockResolvedValue(undefined);
    show(<WorkRequestDetailClient taskDmndSn={7} />);
    fireEvent.click(await screen.findByRole('button', { name: action }));
    await submit?.();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'success'));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => arrive(page([])));
    expect(await screen.findByText('방금 한 일')).toBeInTheDocument();
  });

  it('화면의 쓰기 권한이 없으면 서버가 준 일도 단추로 보이지 않는다', async () => {
    mocks.permissions = ['TASK_DMND_READ'];
    mocks.get.mockResolvedValue(request({ actions: ['EDIT', 'CANCEL', 'TALK'] }));
    show(<WorkRequestDetailClient taskDmndSn={7} />);
    expect(await screen.findByRole('heading', { level: 1, name: '노트북이 켜지지 않습니다' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '요청 처리' })).not.toBeInTheDocument();
  });

  it('서버가 준 일만 단추로 보이고, 바로 맡을 수 있다', async () => {
    mocks.get.mockResolvedValue(request({ actions: ['ASSIGN', 'TRANSFER', 'REJECT', 'TALK'], candidates: [{ picId: 'H1', picNm: '박담당', me: true }, { picId: 'H2', picNm: '이담당', me: false }] }));
    let reject!: (reason: unknown) => void;
    mocks.assign.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    show(<WorkRequestDetailClient taskDmndSn={7} />);
    expect(await screen.findByRole('heading', { level: 1, name: '노트북이 켜지지 않습니다' })).toBeInTheDocument();
    expect(buttons()).toEqual(['내가 맡기', '담당자 정하기', '다른 창구로 넘기기', '반려']);
    const take = screen.getByRole('button', { name: '내가 맡기' });
    act(() => { fireEvent.click(take); fireEvent.click(take); });
    await waitFor(() => expect(mocks.assign).toHaveBeenCalledTimes(1));
    expect(mocks.assign).toHaveBeenCalledWith(7, 3, 'H1');
    expect(take).toBeDisabled();
    expect(take).toHaveAttribute('aria-busy', 'true');
    await act(async () => reject(failure(409, '다른 사용자가 먼저 수정했습니다.')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    expect(mocks.get.mock.calls.length).toBeGreaterThan(1);
    await waitFor(() => expect(take).toBeEnabled());
  });

  it('요청자에게는 고치기와 취소가 보이고, 취소는 확인받은 뒤 읽은 버전으로 보낸다', async () => {
    mocks.get.mockResolvedValue(request({ mine: true, actions: ['EDIT', 'CANCEL', 'TALK'] }));
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    let reject!: (reason: unknown) => void;
    mocks.cancel.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    show(<WorkRequestDetailClient taskDmndSn={7} />);
    const cancel = await screen.findByRole('button', { name: '요청 취소' });
    expect(buttons()).toEqual(['수정', '요청 취소']);
    fireEvent.click(cancel);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(cancel).toBeEnabled());
    expect(mocks.cancel).not.toHaveBeenCalled();
    act(() => { fireEvent.click(cancel); fireEvent.click(cancel); });
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith(7, 3));
    expect(cancel).toBeDisabled();
    expect(cancel).toHaveAttribute('aria-busy', 'true');
    await act(async () => reject(failure(409, '이미 담당자가 맡은 적이 있는 요청은 취소할 수 없습니다.')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('이미 담당자가 맡은 적이 있는 요청은 취소할 수 없습니다.', 'error'));
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
  });

  it('첨부를 열 수 없는 사람에게는 있다는 사실만 알리고, 단추가 없으면 묶음도 없다', async () => {
    mocks.get.mockResolvedValue(request({ attached: true, dmndSttsCd: 'DONE', rcptDt: '2026-12-25T10:00:00', cmptnDt: '2026-12-25T11:00:00' }));
    const first = show(<WorkRequestDetailClient taskDmndSn={7} />);
    expect(await screen.findByText('첨부는 요청한 사람과 창구 담당자만 열 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '요청 처리' })).not.toBeInTheDocument();
    expect(screen.getByText('담당자').nextElementSibling).toHaveTextContent('삭제된 사용자');
    first.unmount();
    mocks.get.mockResolvedValue(request({ attached: true, atchFileSn: 41 }));
    show(<WorkRequestDetailClient taskDmndSn={7} />);
    expect(await screen.findByText('첨부 묶음 41')).toBeInTheDocument();
    expect(screen.getByText('담당자').nextElementSibling).toHaveTextContent('아직 없음');
  });

  it('볼 수 없게 되면 읽어 둔 내용을 치우고, 일시적인 실패면 다시 시도하게 한다', async () => {
    mocks.get.mockResolvedValueOnce(request());
    const first = show(<WorkRequestDetailClient taskDmndSn={7} />);
    await screen.findByRole('heading', { level: 1, name: '노트북이 켜지지 않습니다' });
    mocks.get.mockRejectedValue(failure(404, '요청을 찾을 수 없습니다.'));
    act(() => announceNotificationsChanged('header'));
    expect(await screen.findByRole('heading', { name: '요청을 볼 수 없습니다.' })).toBeInTheDocument();
    expect(screen.queryByText('어제부터 그렇습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    expect(mocks.leave).toHaveBeenCalled();
    first.unmount();

    mocks.get.mockReset();
    mocks.get.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce(request());
    show(<WorkRequestDetailClient taskDmndSn={7} />);
    fireEvent.click(await screen.findByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByRole('heading', { level: 1, name: '노트북이 켜지지 않습니다' })).toBeInTheDocument();
  });
});
