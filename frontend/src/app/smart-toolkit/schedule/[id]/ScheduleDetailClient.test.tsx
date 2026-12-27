import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ScheduleDetailClient from './ScheduleDetailClient';

const mocks = vi.hoisted(() => ({
  push: vi.fn(), confirm: vi.fn(), toast: vi.fn(), get: vi.fn(), update: vi.fn(), remove: vi.fn(), removeFollowing: vi.fn(), permissions: [] as string[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, back: vi.fn() }),
  usePathname: () => '/smart-toolkit/schedule/1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: async () => [] } }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'me', permissions: mocks.permissions, authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptSchedule: mocks.get,
  updateDeptSchedule: mocks.update,
  deleteDeptSchedule: mocks.remove,
  deleteFollowingDeptSchedules: mocks.removeFollowing,
  createDeptSchedule: vi.fn(),
  respondDeptScheduleAttendance: vi.fn(),
}));

const SCHEDULE = {
  schdlSn: 7, version: 4, schdlSeCd: '2', schdlNm: '분기 회의', schdlBgngYmd: '20261224', schdlEndYmd: '20261224', editable: true, deletable: true,
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ScheduleDetailClient schdlSn={7} /></QueryClientProvider>);
}

describe('일정 상세 화면', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['SCHEDULE_READ', 'SCHEDULE_UPDATE', 'SCHEDULE_DELETE'];
    mocks.get.mockResolvedValue(SCHEDULE);
    mocks.update.mockResolvedValue(undefined);
    mocks.remove.mockResolvedValue(undefined);
    mocks.removeFollowing.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it.each([
    ['일정을 고칠 수 없는 사람', { editable: false, deletable: false }, ['SCHEDULE_READ', 'SCHEDULE_UPDATE', 'SCHEDULE_DELETE']],
    ['기능 권한이 회수된 사람', {}, ['SCHEDULE_READ']],
  ])('%s에게는 수정·삭제를 보이지 않는다', async (_label, changed, permissions) => {
    mocks.permissions = permissions;
    mocks.get.mockResolvedValue({ ...SCHEDULE, ...changed });
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: '분기 회의' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '일정 삭제' })).not.toBeInTheDocument();
  });

  it('수정은 그때 다시 읽은 버전으로 저장한다', async () => {
    renderPage();
    const edit = await screen.findByRole('button', { name: '수정' });
    mocks.get.mockResolvedValue({ ...SCHEDULE, version: 5 });
    fireEvent.click(edit);

    fireEvent.change(await screen.findByRole('textbox', { name: /일정명/ }), { target: { value: '고친 회의' } });
    fireEvent.click(screen.getByRole('button', { name: '일정 수정' }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(7, expect.objectContaining({ schdlNm: '고친 회의', version: 5 })));
  });

  it('지우면 지운 일정을 다시 읽지 않고 달력으로 간다', async () => {
    renderPage();
    const remove = await screen.findByRole('button', { name: '일정 삭제' });
    expect(mocks.get).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(remove); });

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/smart-toolkit/schedule'));
    expect(mocks.remove).toHaveBeenCalledWith(7, 4);
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it('반복 일정을 지울 때는 이후 회차를 다시 읽어 함께 지울지 고르게 한다', async () => {
    const following = [{ schdlSn: 8, version: 0, schdlBgngYmd: '20261231', sameContents: true }];
    mocks.get.mockResolvedValue({ ...SCHEDULE, repeated: true, following });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '일정 삭제' }));

    fireEvent.click(await screen.findByRole('radio', { name: '이후 일정 1건도 함께' }));
    expect(mocks.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '2건 삭제' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/smart-toolkit/schedule'));
    expect(mocks.removeFollowing).toHaveBeenCalledWith(7, 4, following);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('보고 있던 일정이 그 사이 옮겨졌으면 지우는 창을 열지 않고 바뀐 날짜를 보인다', async () => {
    const following = [{ schdlSn: 8, version: 0, schdlBgngYmd: '20261231', sameContents: true }];
    mocks.get.mockResolvedValue({ ...SCHEDULE, repeated: true, following });
    renderPage();
    const remove = await screen.findByRole('button', { name: '일정 삭제' });
    mocks.get.mockResolvedValue({ ...SCHEDULE, version: 5, schdlBgngYmd: '20270110', schdlEndYmd: '20270110', repeated: true, following });

    fireEvent.click(remove);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('그 사이 일정이 바뀌었습니다. 바뀐 내용을 확인한 뒤 다시 삭제해 주세요.', 'error'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText(/2027-01-10/)).toBeVisible();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('뒤에 남은 회차가 없는 반복 일정은 언제인지 적어 확인을 받는다', async () => {
    mocks.get.mockResolvedValue({ ...SCHEDULE, repeated: true, following: [] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '일정 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/2026-12-24 \(목\)/) })));
  });

  it('삭제가 실패하면 이유를 알리고 화면에 남으며, 처리하는 동안 다시 누를 수 없다', async () => {
    let rejectRemove!: (reason: unknown) => void;
    mocks.remove.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectRemove = reject; }));
    renderPage();
    const removeButton = await screen.findByRole('button', { name: '일정 삭제' });
    act(() => { fireEvent.click(removeButton); fireEvent.click(removeButton); });

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1));
    expect(removeButton).toBeDisabled();
    expect(removeButton).toHaveAttribute('aria-busy', 'true');
    rejectRemove(new Error('일정 삭제 서버 오류'));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('일정 삭제 서버 오류', 'error'));
    expect(removeButton).toBeEnabled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it.each([403, 503])('수정을 열다 볼 수 없게 된 것을 알면 뒤이은 읽기가 %s 여도 전에 읽은 일정명과 수정·삭제를 거둔다', async (next) => {
    const failure = (status: number) => Object.assign(new Error('x'), { isAxiosError: true, response: { status } });
    renderPage();
    const edit = await screen.findByRole('button', { name: '수정' });
    mocks.get.mockRejectedValueOnce(failure(403)).mockRejectedValue(failure(next));
    fireEvent.click(edit);

    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(3));
    // 마지막 읽기의 결과가 화면에 그려진 뒤에 본다.
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
    expect(mocks.toast).toHaveBeenCalledWith('이 일정을 볼 권한이 없습니다.', 'error');

    expect(await screen.findByRole('alert')).toHaveTextContent('이 일정을 볼 권한이 없습니다.');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('일정 상세');
    expect(screen.queryByText('분기 회의')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '일정 삭제' })).not.toBeInTheDocument();
  });

  it('볼 수 없는 일정은 이유를 말하고 목록으로 돌아갈 수 있다', async () => {
    mocks.get.mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 403 } }));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('이 일정을 볼 권한이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    expect(mocks.push).toHaveBeenCalledWith('/smart-toolkit/schedule');
  });
});
