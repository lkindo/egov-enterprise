import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { failure, meeting, todo } from '@/components/business/meeting/__tests__/meeting-fixture';
import { announceNotificationsChanged } from '@/lib/notifications/notification-sync';
import { deptJobKeys } from '@/queries/dept-job-keys';
import type * as MeetingServiceModule from '@/services/business/meeting/meetingService';
import MeetingDetailClient from '../[id]/MeetingDetailClient';
import MeetingsClient from '../MeetingsClient';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[], push: vi.fn(), leave: vi.fn(), search: vi.fn(), getMyTodos: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), confirm: vi.fn(), reopen: vi.fn(),
  acknowledge: vi.fn(), completeTodo: vi.fn(), createDeptJob: vi.fn(), toast: vi.fn(), ask: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, back: vi.fn() }), usePathname: () => '/meetings', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/navigation/use-return-to-list', () => ({ useReturnToList: () => mocks.leave }));
vi.mock('@/app/components/patterns/page-breadcrumb-slot', () => ({ PageBreadcrumbSlot: () => null }));
vi.mock('@/app/components/ui/attachment-file-list', () => ({ AttachmentFileList: ({ atchFileSn }: { atchFileSn: number }) => <p>{`첨부 묶음 ${atchFileSn}`}</p> }));
vi.mock('@/components/business/meeting/MeetingEditor', () => ({
  MeetingEditor: ({ meeting: opened, latest }: { meeting: { version: number }; latest: { version: number } }) => <p>{`편집기 ${opened.version}/${latest.version}`}</p>,
}));
// 알림 기능이 빠진 구성에서도 같은 결과가 나오도록 전달 채널을 시험이 정한다.
const channels = vi.hoisted(() => ({ notification: true }));
vi.mock('@/extensions/generated-delivery-channels', () => ({
  get deliveryChannels() { return channels.notification ? [[{ id: 'notification', visibleWhen: { always: '시험' } }]] : []; },
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'member', esntlId: 'USR_1', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.ask }));
vi.mock('@/services/business/meeting/meetingService', async (load) => ({ ...await load<typeof MeetingServiceModule>(), meetingService: { ...mocks, remove: mocks.remove, createDeptJob: mocks.createDeptJob } }));

const ROW = { mtgSn: 7, mtgNm: '주간 회의', mtgYmd: '20261228', mtgBgngHm: '1000', mtgEndHm: '1100', mtgSttsCd: 'CFMTN', authorNm: '김서기', mine: false, attendees: 3, acknowledged: 1 };
const TODO = { ...todo(), mtgSn: 7, mtgNm: '주간 회의', cfmtnCycl: 2 };
const page = (list: object[]) => ({ list, total: list.length });
const show = (ui: ReactElement, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) => render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const CONFIRMED = { mtgSttsCd: 'CFMTN' as const, cfmtnCycl: 2, cfmtnDt: '2026-12-28T11:10:00' };

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
  window.sessionStorage.clear();
  channels.notification = true;
  mocks.permissions = ['MTG_READ', 'MTG_CREATE', 'MTG_UPDATE', 'MTG_DELETE'];
  mocks.search.mockResolvedValue(page([ROW]));
  mocks.getMyTodos.mockResolvedValue(page([TODO]));
  mocks.ask.mockResolvedValue(true);
});

describe('회의록 목록', () => {
  it('상세로 가는 제목과 때·상태·확인한 수를 보이고, 모든 회의록 보기는 그 권한이 있을 때만 준다', async () => {
    const first = show(<MeetingsClient />);
    const row = (await screen.findByRole('link', { name: '주간 회의' })).closest('tr') as HTMLElement;
    expect(screen.getByRole('link', { name: '주간 회의' })).toHaveAttribute('href', '/meetings/7');
    for (const text of ['2026-12-28 10:00~11:00', '김서기', '확정', '1/3']) expect(within(row).getByText(text)).toBeInTheDocument();
    expect(mocks.search).toHaveBeenCalledWith({ everyone: false, status: 'ALL', page: 1, size: 20 });
    expect(screen.queryByRole('button', { name: '모든 회의록' })).not.toBeInTheDocument();
    first.unmount();

    mocks.permissions = [...mocks.permissions, 'MTG_READ_ALL'];
    show(<MeetingsClient />);
    fireEvent.click(await screen.findByRole('button', { name: '모든 회의록' }));
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith({ everyone: true, status: 'ALL', page: 1, size: 20 }));
  });

  it('권한을 잃은 뒤에는 기억한 모든 회의록 보기를 요청하지 않는다', async () => {
    mocks.permissions = ['MTG_READ', 'MTG_READ_ALL'];
    const first = show(<MeetingsClient />);
    fireEvent.click(await screen.findByRole('button', { name: '모든 회의록' }));
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ everyone: true })));
    first.unmount();
    mocks.search.mockClear();
    mocks.permissions = ['MTG_READ'];
    show(<MeetingsClient />);
    await screen.findByRole('link', { name: '주간 회의' });
    expect(mocks.search.mock.calls.every(([query]) => query.everyone === false)).toBe(true);
    expect(screen.queryByRole('button', { name: '회의록 쓰기' })).not.toBeInTheDocument();
  });

  it('내 할 일을 끝냈다고 적고, 부서 업무로 만든 할 일은 그 업무로 보낸다', async () => {
    const linked = { ...TODO, mtgTodoSn: 12, todoNm: '공지 올리기', job: { present: true, deptTaskSn: 5, deptTaskSttsCd: '1' } };
    mocks.getMyTodos.mockImplementation(({ state }: { state: string }) => Promise.resolve(page(state === 'JOB' ? [linked] : state === 'OPEN' ? [TODO] : [])));
    mocks.completeTodo.mockResolvedValue(undefined);
    show(<MeetingsClient />);
    fireEvent.click(await screen.findByRole('button', { name: '내 할 일' }));
    fireEvent.click(await screen.findByRole('button', { name: '견적 받기 끝냄' }));
    expect(mocks.getMyTodos).toHaveBeenCalledWith({ state: 'OPEN', page: 1, size: 20 });
    await waitFor(() => expect(mocks.completeTodo).toHaveBeenCalledWith(7, 11, 2, true));
    fireEvent.click(screen.getByRole('button', { name: '부서 업무로 만든 일' }));
    expect(await screen.findByRole('link', { name: /^부서 업무/ })).toHaveAttribute('href', '/smart-toolkit/dept-job/5');
    expect(screen.queryByRole('button', { name: /공지 올리기/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '끝낸 일' }));
    expect(await screen.findByText('끝낸 일이 없습니다.')).toBeInTheDocument();
  });

  it('이어서 고칠 수 없는 사람에게는 회의록 쓰기를 주지 않는다', async () => {
    mocks.permissions = ['MTG_READ', 'MTG_CREATE'];
    show(<MeetingsClient />);
    await screen.findByRole('link', { name: '주간 회의' });
    expect(screen.queryByRole('button', { name: '회의록 쓰기' })).not.toBeInTheDocument();
  });

});

describe('회의록 상세', () => {
  it('비어 있는 내 회의록은 바로 편집기로 열고, 적은 회의록은 읽는 화면으로 연다', async () => {
    mocks.get.mockResolvedValue(meeting({ attendees: [], agendas: [], todos: [], actions: ['EDIT', 'DELETE', 'CONFIRM'] }));
    const first = show(<MeetingDetailClient mtgSn={7} />);
    expect(await screen.findByText('편집기 3/3')).toBeInTheDocument();
    // 다른 화면에서 안건을 더해 확정했다. 쓰던 편집기는 연 때의 회의록을 붙들고 그대로 있다.
    mocks.get.mockResolvedValue(meeting({ ...CONFIRMED, version: 5, actions: ['REOPEN'] }));
    act(() => announceNotificationsChanged('header'));
    expect(await screen.findByText('편집기 3/5')).toBeInTheDocument();
    first.unmount();

    mocks.get.mockResolvedValue(meeting({ agendas: [] }));
    show(<MeetingDetailClient mtgSn={7} />);
    expect(await screen.findByRole('button', { name: '고치기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '확정' }), '안건이 없으면 확정할 수 없다').toBeDisabled();
    expect(screen.getByRole('button', { name: '확정' })).toHaveAccessibleDescription('참석자와 안건을 하나 이상 적으면 확정할 수 있습니다.');
  });

  it('확정은 무엇이 일어나는지 묻고 한 번만 보내며, 거절되면 이유를 말하고 다시 읽는다', async () => {
    mocks.get.mockResolvedValue(meeting());
    let reject!: (reason: unknown) => void;
    mocks.confirm.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    show(<MeetingDetailClient mtgSn={7} />);
    const confirm = await screen.findByRole('button', { name: '확정' });
    act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(7, 3));
    expect(mocks.ask).toHaveBeenCalledTimes(1);
    expect(mocks.ask).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('회의록을 볼 수 있는 참석자에게 알리고') }));
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    for (const name of ['고치기', '삭제']) expect(screen.getByRole('button', { name }), '확정하는 동안에는 다른 저장을 시작하지 않는다').toBeDisabled();
    await act(async () => reject(failure(409, { message: '이미 확정한 회의록입니다.' })));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('이미 확정한 회의록입니다.', 'error'));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.get.mock.calls.length).toBeGreaterThan(1);
    await waitFor(() => expect(confirm).toBeEnabled());

    channels.notification = false;
    mocks.confirm.mockResolvedValueOnce(undefined);
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.ask).toHaveBeenLastCalledWith(expect.objectContaining({ message: '내용과 첨부를 고정합니다. 고치려면 사유를 적어 다시 열어야 합니다.' })));
  });

  it('참석자는 화면이 본 확정 차수로 확인을 남기고, 받을 수 없는 동작은 보이지 않는다', async () => {
    mocks.get.mockResolvedValue(meeting({ ...CONFIRMED, actions: ['ACKNOWLEDGE'] }));
    mocks.acknowledge.mockResolvedValue(undefined);
    show(<MeetingDetailClient mtgSn={7} />);
    fireEvent.click(await screen.findByRole('button', { name: '읽고 확인함' }));
    await waitFor(() => expect(mocks.acknowledge).toHaveBeenCalledWith(7, 2));
    for (const name of ['고치기', '확정', '다시 열기', '삭제', /업무로 만들기/]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.getByText(/확인 전/)).toBeInTheDocument();
  });

  it('할 일은 누구에게 보이는지 알리고 부서 업무로 한 번만 만들며, 만들었거나 끝냈거나 맡은 사람이 없는 할 일에는 단추가 없다', async () => {
    mocks.get.mockResolvedValue(meeting({ ...CONFIRMED, actions: ['REOPEN', 'MAKE_JOB'], todos: [
      todo(), todo({ mtgTodoSn: 12, todoNm: '공지 올리기', job: { present: true } }), todo({ mtgTodoSn: 13, todoNm: '자리 배치', cmptnDt: '2026-12-28T12:00:00' }),
      todo({ mtgTodoSn: 14, todoNm: '간식 준비', job: { present: false } }), todo({ mtgTodoSn: 15, todoNm: '명단 정리', picId: undefined, picNm: undefined }),
    ] }));
    let reject!: (reason: unknown) => void;
    mocks.createDeptJob.mockReturnValueOnce(new Promise<number>((_, refuse) => { reject = refuse; }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    show(<MeetingDetailClient mtgSn={7} />, queryClient);
    const make = await screen.findByRole('button', { name: '견적 받기 업무로 만들기' });
    act(() => { fireEvent.click(make); fireEvent.click(make); });
    await waitFor(() => expect(mocks.createDeptJob).toHaveBeenCalledWith(7, 11, 2));
    expect(mocks.ask).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('회의에 오지 않은 관리자도 볼 수 있고') }));
    expect(make).toBeDisabled();
    expect(make).toHaveAttribute('aria-busy', 'true');
    await act(async () => reject(failure(409, { message: '담당자가 부서 업무를 쓸 수 없는 사람입니다.' })));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('담당자가 부서 업무를 쓸 수 없는 사람입니다.', 'error'));
    expect(mocks.createDeptJob).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: deptJobKeys.jobsRoot });
    expect(screen.getAllByRole('button', { name: /업무로 만들기/ }).map((button) => button.textContent)).toEqual(['견적 받기 업무로 만들기', '간식 준비 업무로 만들기']);
    expect(screen.getByText(/부서 업무로 진행/)).toBeInTheDocument();
    expect(screen.getByText(/업무가 지워졌습니다/)).toBeInTheDocument();

    mocks.createDeptJob.mockResolvedValueOnce(99);
    fireEvent.click(screen.getByRole('button', { name: '간식 준비 업무로 만들기' }));
    await waitFor(() => expect(mocks.createDeptJob).toHaveBeenCalledWith(7, 14, 2));
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: deptJobKeys.jobsRoot }));
  });

  it('첨부는 번호를 받은 사람에게만 열어 주고, 나머지에게는 있다는 것만 말한다', async () => {
    mocks.get.mockResolvedValue(meeting({ atchFileSn: 40, attached: true, actions: [] }));
    const first = show(<MeetingDetailClient mtgSn={7} />);
    expect(await screen.findByText('첨부 묶음 40')).toBeInTheDocument();
    first.unmount();
    mocks.get.mockResolvedValue(meeting({ attached: true, actions: [] }));
    show(<MeetingDetailClient mtgSn={7} />);
    expect(await screen.findByText('첨부는 쓴 사람과 참석자만 열 수 있습니다.')).toBeInTheDocument();
  });

  it('삭제는 확인받은 뒤 한 번만 보내고, 거절되면 그대로 두고 지우면 다시 읽지 않고 목록으로 간다', async () => {
    mocks.get.mockResolvedValue(meeting());
    mocks.ask.mockResolvedValueOnce(false);
    let reject!: (reason: unknown) => void;
    mocks.remove.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    show(<MeetingDetailClient mtgSn={7} />);
    const remove = await screen.findByRole('button', { name: '삭제' });
    fireEvent.click(remove);
    await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(remove).toBeEnabled());
    expect(mocks.remove).not.toHaveBeenCalled();
    act(() => { fireEvent.click(remove); fireEvent.click(remove); });
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith(7, 3));
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    await act(async () => reject(failure(500)));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('회의록을 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'error'));
    expect(mocks.leave).not.toHaveBeenCalled();
    await waitFor(() => expect(remove).toBeEnabled());

    mocks.remove.mockResolvedValueOnce(undefined);
    const reads = mocks.get.mock.calls.length;
    fireEvent.click(remove);
    await waitFor(() => expect(mocks.leave).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(mocks.get).toHaveBeenCalledTimes(reads);
  });

  it('볼 수 없게 된 회의록은 앞서 읽은 내용을 치우고, 잠시 읽지 못한 것이면 남겨 둔다', async () => {
    mocks.get.mockResolvedValueOnce(meeting({ actions: [] })).mockRejectedValueOnce(failure(503)).mockRejectedValueOnce(failure(404)).mockRejectedValue(failure(503));
    show(<MeetingDetailClient mtgSn={7} />);
    await screen.findByText('원안대로 정한다.');
    act(() => announceNotificationsChanged('header'));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('원안대로 정한다.')).toBeInTheDocument();
    act(() => announceNotificationsChanged('header'));
    expect(await screen.findByRole('heading', { name: '회의록을 볼 수 없습니다.' })).toBeInTheDocument();
    expect(screen.queryByText('원안대로 정한다.')).not.toBeInTheDocument();
    act(() => announceNotificationsChanged('header'));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(4));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText('원안대로 정한다.'), '거절된 뒤 잠시 읽지 못해도 앞서 읽은 내용이 되살아나지 않는다').not.toBeInTheDocument();
    press('목록으로');
    expect(mocks.leave).toHaveBeenCalledTimes(1);
  });
});
