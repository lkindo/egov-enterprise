import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommentSection from '../CommentSection';
import * as commentActions from '@/app/actions/commentActions';
import type { CommentVO } from '@/types/business/comment';

/**
 * 첫 쪽 뒤의 댓글을 마지막으로 읽은 번호 뒤부터 이어 읽는다. 쪽 번호로 이으면 읽는 사이 다른 사람의 삭제·등록으로 행이
 * 당겨지거나 밀려 댓글이 빠지거나 겹친다 — 커서는 서버가 정하는 번호라 화면은 받은 행을 번호로 이어 붙이기만 한다.
 */
vi.mock('@/app/actions/commentActions');
const confirmHarness = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => confirmHarness.confirm }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'user01',
      name: '홍길동',
      role: 'ROLE_USER',
      permissions: ['COMMENT_CREATE', 'COMMENT_UPDATE', 'COMMENT_DELETE'],
      authorizationVersion: 'v1',
    },
  }),
}));
const toastMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
const { getComments } = vi.hoisted(() => ({ getComments: vi.fn() }));
vi.mock('@/services/business/comment/commentService', () => ({
  COMMENT_PAGE_SIZE: 100,
  commentService: { getComments },
}));

const PST_SN = 7;
const BBS_ID = 'BBS_001';

function comment(ansSn: number, overrides: Partial<CommentVO> = {}): CommentVO {
  return {
    ansSn,
    pstSn: PST_SN,
    bbsId: BBS_ID,
    wrterNm: `작성자${ansSn}`,
    editable: true,
    deletable: true,
    ansCn: `댓글 ${ansSn}`,
    crtDt: '2026-12-20T10:00:00',
    ...overrides,
  };
}

function page(list: CommentVO[], remainingAfterCursor: number) {
  return { list, total: remainingAfterCursor, page: 1, size: 100, totalPage: 1 };
}

function shownBodies(): string[] {
  return screen.getAllByText(/^댓글 \d+$/).map((node) => node.textContent ?? '');
}

const loadMore = () => screen.getByRole('button', { name: '댓글 더 불러오기' });

describe('CommentSection 이어 읽기', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('마지막으로 읽은 번호 뒤부터 이어 읽고, 남은 수와 전체 수를 맞추며, 새로 붙은 첫 댓글로 초점을 옮긴다', async () => {
    getComments
      .mockResolvedValueOnce(page([comment(3), comment(4)], 3))
      .mockResolvedValueOnce(page([comment(5)], 1));
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1), comment(2)]} totalComments={5} />);

    expect(screen.getByText('댓글 5개')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('아직 불러오지 않은 댓글이 3개 있습니다.');

    fireEvent.click(loadMore());

    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3', '댓글 4']));
    expect(getComments).toHaveBeenLastCalledWith({ pstSn: PST_SN, bbsId: BBS_ID, afterAnsSn: 2, size: 100 });
    expect(screen.getByRole('note')).toHaveTextContent('아직 불러오지 않은 댓글이 1개 있습니다.');
    expect(screen.getByText('댓글 5개')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('댓글 2개를 더 불러왔습니다.');
    await waitFor(() => expect(screen.getByText('댓글 3').closest('[data-comment-sn]')).toHaveFocus());

    fireEvent.click(loadMore());

    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3', '댓글 4', '댓글 5']));
    expect(getComments).toHaveBeenLastCalledWith({ pstSn: PST_SN, bbsId: BBS_ID, afterAnsSn: 4, size: 100 });
    expect(screen.queryByRole('button', { name: '댓글 더 불러오기' })).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByText('댓글 5개')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('댓글 5').closest('[data-comment-sn]')).toHaveFocus());
  });

  it('읽는 중에는 단추를 잠가 같은 커서를 두 번 읽지 않는다', async () => {
    let resolveRead!: (value: ReturnType<typeof page>) => void;
    getComments.mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve; }));
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1)]} totalComments={2} />);
    const button = loadMore();

    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(getComments).toHaveBeenCalledTimes(1));
    const busy = screen.getByRole('button', { name: /댓글 불러오는 중/ });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');

    await act(async () => resolveRead(page([comment(2)], 1)));

    expect(shownBodies()).toEqual(['댓글 1', '댓글 2']);
  });

  it('서버가 센 전체 수보다 남은 댓글이 적었으면 읽은 결과를 따른다 — 같은 단추가 빈 읽기를 되풀이하지 않는다', async () => {
    // 첫 쪽을 그린 뒤 다른 사람이 뒤쪽 댓글 둘을 지웠다. 그린 때의 전체 수(5)로 남은 수를 다시 세면 단추가 사라지지 않는다.
    getComments.mockResolvedValueOnce(page([comment(3)], 1));
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1), comment(2)]} totalComments={5} />);

    fireEvent.click(loadMore());

    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3']));
    expect(screen.queryByRole('button', { name: '댓글 더 불러오기' })).toBeNull();
    expect(screen.getByText('댓글 3개')).toBeInTheDocument();
  });

  it('첫 쪽이 새로 그려지며 이어 읽은 댓글을 당겨 와도 겹치지 않고, 그 뒤 새 전체 수로 남은 댓글을 다시 알린다', async () => {
    getComments.mockResolvedValueOnce(page([comment(3), comment(4)], 2));
    const { rerender } = render(
      <CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1), comment(2)]} totalComments={4} />,
    );
    fireEvent.click(loadMore());
    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3', '댓글 4']));
    expect(screen.queryByRole('button', { name: '댓글 더 불러오기' })).toBeNull();

    // 저장 뒤 서버가 첫 쪽을 새로 그렸다: 1 이 지워져 첫 쪽이 3 까지 당겨졌고, 그사이 다른 사람이 6 을 달았다.
    rerender(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(2), comment(3)]} totalComments={4} />);

    expect(shownBodies()).toEqual(['댓글 2', '댓글 3', '댓글 4']);
    expect(screen.getByRole('note')).toHaveTextContent('아직 불러오지 않은 댓글이 1개 있습니다.');
    expect(screen.getByText('댓글 4개')).toBeInTheDocument();

    getComments.mockResolvedValueOnce(page([comment(6)], 1));
    fireEvent.click(loadMore());

    await waitFor(() => expect(shownBodies()).toEqual(['댓글 2', '댓글 3', '댓글 4', '댓글 6']));
    expect(getComments).toHaveBeenLastCalledWith({ pstSn: PST_SN, bbsId: BBS_ID, afterAnsSn: 4, size: 100 });
  });

  it('첫 쪽에 서버의 댓글이 다 들어오면 이어 읽은 행을 쓰지 않는다 — 첫 쪽에 없는 행은 지워진 것이다', async () => {
    getComments.mockResolvedValueOnce(page([comment(3)], 1));
    const { rerender } = render(
      <CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1), comment(2)]} totalComments={3} />,
    );
    fireEvent.click(loadMore());
    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3']));

    rerender(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1), comment(2)]} totalComments={2} />);

    expect(shownBodies()).toEqual(['댓글 1', '댓글 2']);
    expect(screen.getByText('댓글 2개')).toBeInTheDocument();
  });

  it('다른 글로 옮기면 앞 글에서 이어 읽은 댓글을 섞지 않는다 — 상세 화면은 글을 옮겨도 이 영역을 다시 만들지 않는다', async () => {
    getComments.mockResolvedValueOnce(page([comment(7), comment(8)], 2));
    const { rerender } = render(
      <CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(5), comment(6)]} totalComments={4} />,
    );
    fireEvent.click(loadMore());
    await waitFor(() => expect(shownBodies()).toEqual(['댓글 5', '댓글 6', '댓글 7', '댓글 8']));

    // 번호는 모든 글이 함께 쓰므로 다음 글의 댓글 번호가 앞 글의 이어 읽은 번호보다 작을 수 있다.
    const nextPost = (ansSn: number) => comment(ansSn, { pstSn: PST_SN + 1 });
    rerender(<CommentSection pstSn={PST_SN + 1} bbsId={BBS_ID} initialComments={[nextPost(1), nextPost(2)]} totalComments={5} />);

    expect(shownBodies()).toEqual(['댓글 1', '댓글 2']);
    expect(screen.getByRole('note')).toHaveTextContent('아직 불러오지 않은 댓글이 3개 있습니다.');

    getComments.mockResolvedValueOnce(page([nextPost(3)], 3));
    fireEvent.click(loadMore());

    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3']));
    expect(getComments).toHaveBeenLastCalledWith({ pstSn: PST_SN + 1, bbsId: BBS_ID, afterAnsSn: 2, size: 100 });
  });

  it('이어 읽은 댓글을 지우거나 고치면 첫 쪽이 다시 그려지지 않아도 그 결과가 남는다', async () => {
    getComments.mockResolvedValueOnce(page([comment(3), comment(4)], 2));
    vi.mocked(commentActions.deleteComment).mockResolvedValue({ success: true, message: '삭제' });
    vi.mocked(commentActions.updateComment).mockResolvedValue({ success: true, message: '수정' });
    confirmHarness.confirm.mockResolvedValue(true);
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1), comment(2)]} totalComments={4} />);
    fireEvent.click(loadMore());
    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3', '댓글 4']));

    const third = screen.getByText('댓글 3').closest('[data-comment-sn]') as HTMLElement;
    fireEvent.click(within(third).getByTestId('comment-delete-button'));
    await waitFor(() => expect(commentActions.deleteComment).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 4']));

    const fourth = screen.getByText('댓글 4').closest('[data-comment-sn]') as HTMLElement;
    fireEvent.click(within(fourth).getByTestId('comment-edit-button'));
    fireEvent.change(screen.getByLabelText('댓글 수정 내용'), { target: { value: '고친 넷째' } });
    fireEvent.click(screen.getByTestId('edit-save-button'));

    await waitFor(() => expect(screen.getByText('고친 넷째')).toBeInTheDocument());
    expect(screen.queryByLabelText('댓글 수정 내용')).toBeNull();
    expect(shownBodies()).toEqual(['댓글 1', '댓글 2']);
  });

  it('목록 끝까지 보고 있었으면 등록 뒤 커서 뒤를 이어 읽어 등록한 댓글을 보인다', async () => {
    getComments
      .mockResolvedValueOnce(page([comment(3)], 1))
      .mockResolvedValueOnce(page([comment(4, { ansCn: '내가 단 댓글', wrterNm: '홍길동' })], 1));
    vi.mocked(commentActions.createComment).mockResolvedValue({ success: true, message: '등록' });
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1), comment(2)]} totalComments={3} />);
    fireEvent.click(loadMore());
    await waitFor(() => expect(shownBodies()).toEqual(['댓글 1', '댓글 2', '댓글 3']));

    fireEvent.change(screen.getByPlaceholderText('댓글을 입력하세요.'), { target: { value: '내가 단 댓글' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));

    await waitFor(() => expect(getComments).toHaveBeenLastCalledWith({ pstSn: PST_SN, bbsId: BBS_ID, afterAnsSn: 3, size: 100 }));
    await waitFor(() => expect(screen.getByText('내가 단 댓글').closest('[data-comment-sn]')).toHaveAttribute('data-comment-sn', '4'));
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('첫 쪽에 자리가 남은 글은 등록 뒤 따로 읽지 않는다 — 서버가 새로 그리는 첫 쪽에 들어온다', async () => {
    vi.mocked(commentActions.createComment).mockResolvedValue({ success: true, message: '등록' });
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1)]} totalComments={1} />);

    fireEvent.change(screen.getByPlaceholderText('댓글을 입력하세요.'), { target: { value: '두 번째' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));

    await waitFor(() => expect(commentActions.createComment).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: /댓글 등록/ })).not.toBeDisabled());
    expect(getComments).not.toHaveBeenCalled();
  });

  it('아직 읽지 않은 댓글이 있으면 등록한 댓글은 그 뒤에 붙으므로 위치를 알리고 따로 읽지 않는다', async () => {
    vi.mocked(commentActions.createComment).mockResolvedValue({ success: true, message: '등록' });
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1)]} totalComments={3} />);

    fireEvent.change(screen.getByPlaceholderText('댓글을 입력하세요.'), { target: { value: '중간에서 단 댓글' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('댓글을 등록했습니다. 아직 불러오지 않은 댓글 뒤, 목록 끝에 있습니다.', 'info'));
    expect(getComments).not.toHaveBeenCalled();
  });

  it('이어 읽기에 실패하면 알리고 단추를 그대로 둔다', async () => {
    getComments.mockRejectedValueOnce(new Error('네트워크'));
    render(<CommentSection pstSn={PST_SN} bbsId={BBS_ID} initialComments={[comment(1)]} totalComments={2} />);

    fireEvent.click(loadMore());

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('댓글을 더 불러오지 못했습니다. 다시 시도해 주세요.', 'error'));
    expect(loadMore()).not.toBeDisabled();
    expect(shownBodies()).toEqual(['댓글 1']);
  });
});
