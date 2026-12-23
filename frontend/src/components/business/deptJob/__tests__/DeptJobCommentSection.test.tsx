import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDeptJobComments: vi.fn(),
  createDeptJobComment: vi.fn(),
  deleteDeptJobComment: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: {
    getDeptJobComments: mocks.getDeptJobComments,
    createDeptJobComment: mocks.createDeptJobComment,
    deleteDeptJobComment: mocks.deleteDeptJobComment,
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));

import { DeptJobCommentSection } from '../DeptJobCommentSection';

const comment = (overrides: Record<string, unknown> = {}) => ({
  deptTaskCmntSn: 9, cmntCn: '자료를 보냈습니다.', userNm: '홍길동', crtDt: '2026-12-23T10:05:00', deletable: false, ...overrides,
});
const pageOf = (list: unknown[], total = list.length) => ({ list, total, page: 1, size: 20, totalPage: Math.ceil(total / 20) });
const setup = (commentable = true) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DeptJobCommentSection deptTaskSn={7} commentable={commentable} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
};

describe('업무 댓글', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.getDeptJobComments.mockResolvedValue(pageOf([comment()]));
    mocks.createDeptJobComment.mockResolvedValue(10);
    mocks.deleteDeptJobComment.mockResolvedValue(undefined);
  });

  it('쓴 사람·시각·내용을 보이고, 계정이 삭제된 사람은 삭제된 사용자로 적는다', async () => {
    mocks.getDeptJobComments.mockResolvedValue(pageOf([comment(), comment({ deptTaskCmntSn: 8, userNm: null, cmntCn: '먼저 쓴 글' })]));
    setup();
    const [first, second] = await screen.findAllByRole('listitem');
    expect(first).toHaveTextContent('홍길동2026-12-23 10:05');
    expect(first).toHaveTextContent('자료를 보냈습니다.');
    expect(second).toHaveTextContent('삭제된 사용자');
    expect(mocks.getDeptJobComments).toHaveBeenCalledWith(7, { page: 1, size: 20 });
  });

  it('쓸 수 없는 사람에게는 입력란이 없고 목록만 보인다', async () => {
    setup(false);
    expect(await screen.findByText('자료를 보냈습니다.')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: '댓글 등록' })).toBeNull();
  });

  it('등록은 앞뒤 공백을 걷어 한 번만 보내고, 끝나면 입력을 비우고 다시 읽는다', async () => {
    let finish!: (sn: number) => void;
    mocks.createDeptJobComment.mockReturnValueOnce(new Promise<number>((resolve) => { finish = resolve; }));
    const user = setup();
    await screen.findByText('자료를 보냈습니다.');
    const input = screen.getByRole('textbox', { name: /댓글 내용/ });
    await user.type(input, '  확인했습니다.  ');
    const submit = screen.getByRole('button', { name: '댓글 등록' });
    act(() => { submit.click(); submit.click(); });

    await waitFor(() => expect(mocks.createDeptJobComment).toHaveBeenCalledWith(7, '확인했습니다.'));
    await waitFor(() => expect(screen.getByRole('button', { name: '등록 중…' })).toBeDisabled());
    mocks.getDeptJobComments.mockResolvedValue(pageOf([comment({ deptTaskCmntSn: 10, cmntCn: '확인했습니다.', deletable: true }), comment()]));
    await act(async () => finish(10));

    expect(await screen.findByText('확인했습니다.')).toBeVisible();
    expect(mocks.createDeptJobComment).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue('');
  });

  it('공백만 있으면 보내지 않고 칸에서 알린다', async () => {
    const user = setup();
    await user.type(screen.getByRole('textbox', { name: /댓글 내용/ }), '   ');
    await user.click(screen.getByRole('button', { name: '댓글 등록' }));
    expect((await screen.findAllByText(/댓글 내용을 입력해 주세요/)).length).toBeGreaterThan(0);
    expect(mocks.createDeptJobComment).not.toHaveBeenCalled();
  });

  it('등록에 실패하면 쓴 내용을 남기고 사유를 알린다', async () => {
    mocks.createDeptJobComment.mockRejectedValueOnce({ response: { status: 404, data: { message: '업무를 찾을 수 없습니다.' } } });
    const user = setup();
    const input = screen.getByRole('textbox', { name: /댓글 내용/ });
    await user.type(input, '남겨야 할 글');
    await user.click(screen.getByRole('button', { name: '댓글 등록' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('업무를 찾을 수 없습니다.', 'error'));
    expect(input).toHaveValue('남겨야 할 글');
  });

  it('삭제 단추는 서버가 허용한 댓글에만 있고, 확인한 뒤 그 댓글만 지운다', async () => {
    mocks.getDeptJobComments.mockResolvedValue(pageOf([comment({ deptTaskCmntSn: 10, deletable: true }), comment()]));
    const user = setup();
    const [mine, others] = await screen.findAllByRole('listitem');
    expect(within(others!).queryByRole('button')).toBeNull();

    mocks.confirm.mockResolvedValueOnce(false);
    await user.click(within(mine!).getByRole('button', { name: '댓글 삭제' }));
    expect(mocks.deleteDeptJobComment).not.toHaveBeenCalled();

    await user.click(within(mine!).getByRole('button', { name: '댓글 삭제' }));
    await waitFor(() => expect(mocks.deleteDeptJobComment).toHaveBeenCalledWith(7, 10));
    await waitFor(() => expect(mocks.getDeptJobComments).toHaveBeenCalledTimes(2));
  });

  it('삭제는 겹쳐 눌러도 한 번만 보내고, 실패하면 댓글을 남긴 채 사유를 알린다', async () => {
    let rejectDelete!: (reason: unknown) => void;
    mocks.getDeptJobComments.mockResolvedValue(pageOf([comment({ deptTaskCmntSn: 10, deletable: true })]));
    mocks.deleteDeptJobComment.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectDelete = reject; }));
    setup();
    const remove = await screen.findByRole('button', { name: '댓글 삭제' });
    act(() => { remove.click(); remove.click(); });

    await waitFor(() => expect(mocks.deleteDeptJobComment).toHaveBeenCalledWith(7, 10));
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectDelete({ response: { status: 403, data: { message: '지울 권한이 없습니다.' } } }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('지울 권한이 없습니다.', 'error'));
    expect(mocks.deleteDeptJobComment).toHaveBeenCalledTimes(1);
    expect(screen.getByText('자료를 보냈습니다.')).toBeVisible();
    expect(remove).toBeEnabled();
  });

  it('마지막 쪽의 하나 남은 댓글을 지우면 앞 쪽으로 옮긴다', async () => {
    mocks.getDeptJobComments.mockImplementation(async (_sn: number, { page }: { page: number }) =>
      page === 2 ? pageOf([comment({ deptTaskCmntSn: 1, cmntCn: '가장 오래된 글', deletable: true })], 21) : pageOf([comment()], 21));
    const user = setup();
    await user.click(await screen.findByText('2'));
    await screen.findByText('가장 오래된 글');
    await user.click(screen.getByRole('button', { name: '댓글 삭제' }));
    await waitFor(() => expect(mocks.getDeptJobComments.mock.lastCall?.[1]).toEqual({ page: 1, size: 20 }));
    expect(mocks.deleteDeptJobComment).toHaveBeenCalledWith(7, 1);
  });

  it('조회에 실패하면 없음이 아니라 실패라고 말하고 다시 읽을 수 있다', async () => {
    mocks.getDeptJobComments.mockRejectedValueOnce(new Error('down'));
    const user = setup();
    await user.click(await screen.findByRole('button', { name: /다시 시도/ }));
    expect(await screen.findByText('자료를 보냈습니다.')).toBeVisible();
    expect(screen.queryByText('등록된 댓글이 없습니다.')).toBeNull();
  });
});
