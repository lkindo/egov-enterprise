import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 상세의 상태 변경과 마감·완료 표시, 댓글 영역. 조회는 실물 QueryClient 로 돌리고 서버 호출만 대역으로 둔다. */
const mocks = vi.hoisted(() => ({
  getDeptJob: vi.fn(),
  getDeptJobComments: vi.fn(),
  changeDeptJobStatus: vi.fn(),
  deleteDeptJob: vi.fn(),
  confirm: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => '/smart-toolkit/dept-job/1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: async () => [] } }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { permissions: ['DEPT_JOB_UPDATE'], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/contexts/UnsavedChangesContext', () => ({ useUnsavedChanges: () => {} }));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), error: mocks.toastError, success: mocks.toastSuccess }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({ deptJobUserService: mocks }));

import DeptJobDetailClient from './DeptJobDetailClient';

const job = (overrides: Record<string, unknown> = {}) => ({
  deptTaskSn: 7, deptTaskNm: '예산 점검', prrtyRnk: '2', deptTaskSttsCd: 'TODO', ddlnYmd: '20261231', dueState: 'TOMORROW',
  editable: true, deletable: true, reassignable: true, commentable: true, version: 4, ...overrides,
});
const setup = async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DeptJobDetailClient deptTaskSn={7} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: '예산 점검' });
  return userEvent.setup();
};
const statusButtons = () => within(screen.getByRole('group', { name: '상태 바꾸기' }));

describe('업무 상세의 상태', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getDeptJob.mockResolvedValue(job());
    mocks.getDeptJobComments.mockResolvedValue({ list: [], total: 0, page: 1, size: 20, totalPage: 0 });
    mocks.changeDeptJobStatus.mockResolvedValue(undefined);
  });

  it('지금 상태를 눌린 단추로 보이고 마감일과 기한을 함께 적는다', async () => {
    await setup();
    expect(statusButtons().getByRole('button', { name: '할 일' })).toHaveAttribute('aria-pressed', 'true');
    expect(statusButtons().getByRole('button', { name: '완료' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('2026-12-31')).toBeInTheDocument();
    expect(screen.getByText('내일 마감')).toBeInTheDocument();
    expect(screen.queryByText('완료일시')).toBeNull();
  });

  it('상태는 읽은 버전으로 한 번만 바꾸고, 바뀐 상태와 완료일시를 다시 읽어 보인다', async () => {
    let finish!: () => void;
    mocks.changeDeptJobStatus.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    await setup();
    const done = statusButtons().getByRole('button', { name: '완료' });
    act(() => { done.click(); done.click(); });
    await waitFor(() => expect(done).toBeDisabled());
    expect(mocks.changeDeptJobStatus).toHaveBeenCalledTimes(1);
    expect(mocks.changeDeptJobStatus).toHaveBeenCalledWith(7, 'DONE', 4);
    expect(screen.getByRole('button', { name: '업무 삭제' })).toBeDisabled();

    mocks.getDeptJob.mockResolvedValue(job({ deptTaskSttsCd: 'DONE', cmptnDt: '2026-12-23T14:30:00', dueState: null, version: 5 }));
    await act(async () => finish());
    await waitFor(() => expect(statusButtons().getByRole('button', { name: '완료' })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByText('2026-12-23 14:30')).toBeInTheDocument();
    expect(mocks.toastSuccess).toHaveBeenCalledWith("업무를 '완료' 상태로 바꿨습니다.");
  });

  it('지금 상태를 다시 눌러도 요청하지 않는다', async () => {
    const user = await setup();
    await user.click(statusButtons().getByRole('button', { name: '할 일' }));
    expect(mocks.changeDeptJobStatus).not.toHaveBeenCalled();
  });

  it('409면 사유를 알리고 최신 버전을 읽어 다음 시도에 쓴다', async () => {
    const conflict = '다른 사용자가 먼저 수정했습니다.';
    mocks.changeDeptJobStatus.mockRejectedValueOnce({ response: { status: 409, data: { message: conflict } } });
    const user = await setup();
    mocks.getDeptJob.mockResolvedValue(job({ version: 5 }));
    await user.click(statusButtons().getByRole('button', { name: '진행 중' }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(conflict));
    await waitFor(() => expect(statusButtons().getByRole('button', { name: '진행 중' })).toBeEnabled());
    await user.click(statusButtons().getByRole('button', { name: '진행 중' }));
    await waitFor(() => expect(mocks.changeDeptJobStatus).toHaveBeenLastCalledWith(7, 'DOING', 5));
  });

  it('업무를 맡긴 등록자에게는 상태 표지만 보이고 바꾸는 단추는 없다', async () => {
    mocks.getDeptJob.mockResolvedValue(job({ editable: false, deletable: false, deptTaskSttsCd: 'DOING' }));
    await setup();
    expect(screen.getByText('진행 중')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '상태 바꾸기' })).toBeNull();
    expect(screen.getByRole('textbox', { name: /댓글 내용/ })).toBeInTheDocument();
  });

  it('삭제 확인은 댓글도 함께 지워진다고 알린다', async () => {
    mocks.confirm.mockResolvedValue(false);
    const user = await setup();
    await user.click(screen.getByRole('button', { name: '업무 삭제' }));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('댓글도 함께 지워지며') }));
    expect(mocks.deleteDeptJob).not.toHaveBeenCalled();
  });
});
