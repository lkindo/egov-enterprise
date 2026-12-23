import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 업무 목록의 상태 구분·마감 표시와 행의 완료·완료 취소. 표와 조회는 실물로 세우고 서버 호출만 대역으로 둔다. */
const mocks = vi.hoisted(() => ({
  getDeptJobList: vi.fn(),
  changeDeptJobStatus: vi.fn(),
  deleteDeptJob: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/smart-toolkit/dept-job',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({ deptJobUserService: mocks }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { permissions: ['DEPT_JOB_READ', 'DEPT_JOB_UPDATE'], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/extensions/generated-shell-links', () => ({ shellLinks: [] }));

import { DeptJobListSection } from '../DeptJobListSection';

const row = (overrides: Record<string, unknown> = {}) => ({
  deptTaskSn: 41, deptTaskNm: '예산 점검', prrtyRnk: '2', deptTaskSttsCd: 'TODO', ddlnYmd: '20261231', dueState: null,
  editable: true, deletable: true, version: 3, ...overrides,
});
const pageOf = (rows: unknown[], overrides: Record<string, unknown> = {}) => ({ list: rows, total: rows.length, page: 1, size: 10, totalPage: 1, ...overrides });
const lastQuery = () => mocks.getDeptJobList.mock.lastCall?.[0];
const setup = () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DeptJobListSection />
    </QueryClientProvider>,
  );
  return userEvent.setup();
};
const table = () => within(screen.getByRole('table', { name: '부서 업무 목록' }));

describe('업무 목록의 상태와 마감일', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.sessionStorage.clear();
    mocks.getDeptJobList.mockResolvedValue(pageOf([row()]));
    mocks.changeDeptJobStatus.mockResolvedValue(undefined);
  });

  it('미완료를 먼저 조회하고, 상태를 바꾸면 첫 쪽부터 그 상태로 다시 읽는다', async () => {
    const user = setup();
    await screen.findByText('예산 점검');
    expect(lastQuery()).toMatchObject({ scope: 'mine', status: 'open', page: 1 });

    const group = within(screen.getByRole('group', { name: '상태' }));
    expect(group.getByRole('button', { name: '미완료' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(group.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: 'done', page: 1 }));
    await user.click(group.getByRole('button', { name: '전체' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: 'all' }));
  });

  it('상태와 마감일을 글자로 보이고 지난 마감은 색 말고 문구로도 알린다', async () => {
    mocks.getDeptJobList.mockResolvedValue(pageOf([
      row({ deptTaskSttsCd: 'DOING', ddlnYmd: '20261201', dueState: 'OVERDUE' }),
      row({ deptTaskSn: 42, deptTaskNm: '마감 없는 업무', ddlnYmd: null }),
    ]));
    setup();
    await screen.findByText('예산 점검');
    const [, first, second] = table().getAllByRole('row');
    expect(within(first!).getByText('진행 중')).toBeInTheDocument();
    expect(within(first!).getByText('2026-12-01')).toBeInTheDocument();
    expect(within(first!).getByText('기한 지남')).toBeInTheDocument();
    expect(within(second!).getByText('할 일')).toBeInTheDocument();
    expect(within(second!).getByText('없음')).toBeInTheDocument();
    expect(within(second!).queryByText('기한 지남')).toBeNull();
  });

  it('완료는 읽은 버전으로 한 번만 보내고 되돌리는 곳을 알린 뒤 목록을 다시 읽는다', async () => {
    let finish!: () => void;
    mocks.changeDeptJobStatus.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    setup();
    const complete = await screen.findByRole('button', { name: '예산 점검 완료' });
    act(() => { complete.click(); complete.click(); });

    await waitFor(() => expect(complete).toHaveAttribute('aria-busy', 'true'));
    expect(mocks.changeDeptJobStatus).toHaveBeenCalledTimes(1);
    expect(mocks.changeDeptJobStatus).toHaveBeenCalledWith(41, 'DONE', 3);
    expect(screen.getByRole('button', { name: '예산 점검 삭제' })).toBeDisabled();

    mocks.getDeptJobList.mockResolvedValue(pageOf([]));
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByText('예산 점검')).toBeNull());
    expect(mocks.toast).toHaveBeenCalledWith("'예산 점검' 업무를 완료했습니다. 완료 목록에서 되돌릴 수 있습니다.", 'success');
  });

  it('완료한 업무는 목록에서 바로 진행 중으로 되돌린다', async () => {
    mocks.getDeptJobList.mockResolvedValue(pageOf([row({ deptTaskSttsCd: 'DONE' })]));
    const user = setup();
    await user.click(await screen.findByRole('button', { name: '예산 점검 완료 취소' }));
    await waitFor(() => expect(mocks.changeDeptJobStatus).toHaveBeenCalledWith(41, 'DOING', 3));
  });

  it('마지막 쪽의 마지막 업무를 완료하면 앞 쪽으로 옮긴다', async () => {
    window.sessionStorage.setItem('egov.list-session.v1:dept-job-list:dept-job', JSON.stringify({ jobPage: 2 }));
    mocks.getDeptJobList.mockResolvedValue(pageOf([row()], { total: 11, page: 2, totalPage: 2 }));
    const user = setup();
    await waitFor(() => expect(lastQuery()).toMatchObject({ page: 2 }));
    await user.click(await screen.findByRole('button', { name: '예산 점검 완료' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ page: 1 }));
  });

  it('다른 사람이 먼저 고쳤으면 서버 사유를 알리고 최신 버전으로 다시 읽는다', async () => {
    const conflict = '다른 사용자가 먼저 수정했습니다.';
    mocks.changeDeptJobStatus.mockRejectedValueOnce({ response: { status: 409, data: { message: conflict } } });
    const user = setup();
    const complete = await screen.findByRole('button', { name: '예산 점검 완료' });
    mocks.getDeptJobList.mockResolvedValue(pageOf([row({ version: 4 })]));
    await user.click(complete);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(conflict, 'error'));
    await waitFor(() => expect(screen.getByRole('button', { name: '예산 점검 완료' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: '예산 점검 완료' }));
    await waitFor(() => expect(mocks.changeDeptJobStatus).toHaveBeenLastCalledWith(41, 'DONE', 4));
  });

  it('고칠 수 없는 업무에는 완료 단추가 없다', async () => {
    mocks.getDeptJobList.mockResolvedValue(pageOf([row({ editable: false, deletable: false })]));
    setup();
    await screen.findByText('예산 점검');
    expect(screen.queryByRole('button', { name: /예산 점검 완료/ })).toBeNull();
    expect(screen.getByRole('button', { name: '예산 점검 상세 보기' })).toBeEnabled();
  });
});
