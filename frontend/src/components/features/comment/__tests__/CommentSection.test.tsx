vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import CommentSection from '../CommentSection';
import * as commentActions from '@/app/actions/commentActions';
import { commentService } from '@/services/business/comment/commentService';
import { CommentVO } from '@/types/business/comment';
import {
  commentCreateFormSchema,
  commentEditFormSchema,
} from '../comment-form-validation';

// Mock dependencies
vi.mock('@/app/actions/commentActions');
vi.mock('@/services/business/comment/commentService', () => ({ commentService: { getComments: vi.fn() } }));
// 네이티브 confirm 이 useConfirm 모달로 바뀌었다 — 모듈 mock 으로 응답을 준다.
const confirmHarness = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => confirmHarness.confirm }));
vi.mock('date-fns', () => ({
  format: vi.fn(() => '2024-03-10 12:00'),
}));

// 현재 기능권한과 서버의 editable/deletable 판정을 함께 적용한다.
const authMock = vi.hoisted(() => ({ user: { id: 'user01', name: '홍길동', role: 'ROLE_USER', permissions: ['COMMENT_CREATE', 'COMMENT_UPDATE', 'COMMENT_DELETE'], authorizationVersion: 'v1' } as { id: string; name: string; role: string; permissions: string[]; authorizationVersion: string } | null }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: authMock.user }),
}));

// Mock toast
const toastMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({
    toast: toastMock,
  }),
}));

describe('CommentSection Component', () => {
  const mockPstSn = 1;
  const mockBbsId = 'BBS_001';
  const mockComments: [CommentVO] = [
    {
      ansSn: 101,
      pstSn: mockPstSn,
      bbsId: mockBbsId,
      wrterNm: 'User One',
      editable: true,
      deletable: true,
      ansCn: 'First Comment',
      crtDt: '2024-03-10T12:00:00Z',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('generated CommentDto와 entity의 ID·본문 길이/필수 경계를 보존한다', () => {
    const create = { pstSn: 1, bbsId: 'BBS_001', ansCn: '가'.repeat(4000) };
    const edit = { pstSn: 1, bbsId: 'BBS_001', editCn: '가'.repeat(4000) };

    expect(commentCreateFormSchema.safeParse(create).success).toBe(true);
    expect(commentCreateFormSchema.safeParse({ ...create, ansCn: '' }).success).toBe(false);
    expect(commentCreateFormSchema.safeParse({ ...create, ansCn: '가'.repeat(4001) }).success).toBe(false);
    expect(commentCreateFormSchema.safeParse({ ...create, bbsId: 'A'.repeat(21) }).success).toBe(false);
    expect(commentCreateFormSchema.safeParse({ ...create, pstSn: 0 }).success).toBe(false);
    expect(commentCreateFormSchema.safeParse({ ...create, pstSn: 1.5 }).success).toBe(false);
    expect(commentEditFormSchema.safeParse(edit).success).toBe(true);
    expect(commentEditFormSchema.safeParse({ ...edit, editCn: '가'.repeat(4001) }).success).toBe(false);
  });

  it('renders comments correctly', async () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);

    expect(screen.getByText('First Comment')).toBeInTheDocument();
    expect(screen.getByText('User One')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '댓글' })).toBeInTheDocument();
  });

  it('인증 상태를 받기 전에는 등록 권한 거부를 표시하지 않는다', () => {
    const previous = authMock.user;
    authMock.user = null;
    try {
      const { rerender } = render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
      expect(screen.getByText('First Comment')).toBeInTheDocument();
      expect(screen.queryByLabelText('새 댓글 작성')).not.toBeInTheDocument();
      expect(screen.queryByText('댓글을 등록할 권한이 없습니다.')).not.toBeInTheDocument();

      authMock.user = previous;
      rerender(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
      expect(screen.getByLabelText('새 댓글 작성')).toBeInTheDocument();
    } finally {
      authMock.user = previous;
    }
  });

  it('등록 권한 없이도 읽기와 서버가 허용한 수정·삭제를 계속 사용할 수 있다', () => {
    const previous = authMock.user;
    authMock.user = { id: 'user01', name: '홍길동', role: 'ROLE_USER', permissions: ['COMMENT_READ', 'COMMENT_UPDATE', 'COMMENT_DELETE'], authorizationVersion: 'v1' };
    try {
      const { rerender } = render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
      expect(screen.getByText('First Comment')).toBeInTheDocument();
      expect(screen.getByTestId('comment-edit-button')).toBeInTheDocument();
      expect(screen.getByTestId('comment-delete-button')).toBeInTheDocument();
      expect(screen.queryByLabelText('새 댓글 작성')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /댓글 등록/ })).not.toBeInTheDocument();
      expect(screen.getByRole('note')).toHaveTextContent('댓글을 등록할 권한이 없습니다.');

      rerender(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} />);
      expect(screen.getByText('아직 등록된 댓글이 없습니다.')).toBeInTheDocument();
      expect(screen.queryByText(/첫 댓글을 남겨 주세요/)).not.toBeInTheDocument();
    } finally {
      authMock.user = previous;
    }
  });

  it('[DIP B5 F9] 댓글을 받지 않는 게시판은 입력란 대신 사유를 보이고, 이미 달린 댓글은 그대로 보인다', () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} acceptsNewComments={false} />);

    expect(screen.getByText('First Comment')).toBeInTheDocument();
    expect(screen.getByRole('note').textContent).toContain('새 댓글을 받지 않습니다');
    expect(screen.queryByLabelText('새 댓글 작성')).toBeNull();
    expect(screen.queryByRole('button', { name: /댓글 등록/ })).toBeNull();
  });

  it('[2026-10-23 ADR-0040 결정 1] 사용 안 함 게시판은 입력란과 수정·삭제 단추를 감추고 사유를 보이며, 댓글은 그대로 보인다', () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} boardInUse={false} />);

    expect(screen.getByText('First Comment')).toBeInTheDocument();
    expect(screen.getByRole('note').textContent).toContain('사용 안 함 게시판이라 댓글을 쓰거나 고칠 수 없습니다');
    expect(screen.queryByLabelText('새 댓글 작성')).toBeNull();
    expect(screen.queryByRole('button', { name: '댓글 수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '댓글 삭제' })).toBeNull();
  });

  it('서버가 센 전체 수로 말하고, 불러오지 못한 댓글이 있으면 그 사실을 알린다 (DIP C7)', () => {
    // 상세는 첫 100개만 받는다 — 종전에는 불러온 행 수를 세어 150개짜리 글도 '댓글 1개' 라 말했다.
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} totalComments={150} />);
    expect(screen.getByText('댓글 150개')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('149개');
    expect(screen.getByRole('button', { name: '댓글 더 보기' })).toBeEnabled();
  });

  const next = { ...mockComments[0], ansSn: 105, ansCn: '다음 댓글' };
  const page = (list: CommentVO[]) => ({ list, size: 100, page: 1, total: list.length, totalPage: 1 });

  it('편집하던 첫 쪽 댓글이 사라지면 추가 댓글을 다시 읽을 수 있다', async () => {
    const later = { ...next, editable: false, deletable: false };
    vi.mocked(commentService.getComments)
      .mockResolvedValueOnce(page([later]))
      .mockResolvedValueOnce(page([{ ...later, ansCn: '새 본문' }]));
    const view = (ansSn: number) => <CommentSection pstSn={1} bbsId={mockBbsId}
      initialComments={[{ ...mockComments[0], ansSn }]} totalComments={2} />;
    const { rerender } = render(view(101));
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('다음 댓글');
    fireEvent.click(screen.getByTestId('comment-edit-button'));
    const refresh = screen.getByRole('button', { name: '추가 댓글 다시 읽기' });
    expect(refresh).toBeDisabled();
    rerender(view(102));
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    expect(await screen.findByText('새 본문')).toBeInTheDocument();
  });

  it('추가 댓글 재조회는 실패하면 기존 목록을 보존하고 성공하면 늦게 저장된 행과 변경·삭제를 반영한다', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ ...next, ansSn: 105 + i, ansCn: `기존 ${i}` }));
    const read = vi.mocked(commentService.getComments)
      .mockResolvedValueOnce(page(rows))
      .mockResolvedValueOnce(page([{ ...next, ansSn: 205 }]))
      .mockResolvedValueOnce(page(rows))
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(page([{ ...next, ansSn: 103, ansCn: '늦게 저장' }, { ...next, ansCn: '최신 본문' }]));
    render(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={mockComments} totalComments={102} />);
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('기존 99');
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('다음 댓글');
    fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '작성 중' } });
    const refresh = screen.getByRole('button', { name: '추가 댓글 다시 읽기' });
    fireEvent.click(refresh);
    await screen.findByRole('alert');
    expect(screen.getByText('다음 댓글')).toBeInTheDocument();
    fireEvent.click(refresh);
    await screen.findByText('최신 본문');
    expect(read.mock.calls.map(([query]) => query.afterAnsSn)).toEqual([101, 204, 101, 204, 101]);
    expect(screen.queryByText('다음 댓글')).toBeNull();
    expect(screen.getByText('늦게 저장')).toBeInTheDocument();
    expect(screen.getByText('댓글 3개')).toBeInTheDocument();
    expect(screen.getByLabelText('새 댓글 작성')).toHaveValue('작성 중');
  });

  it('댓글 100개 글에서 새 댓글을 등록하면 중복 노출 없이 즉시 표시되고 이어서 수정·삭제할 수 있다', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i + 1, ansCn: `기존 ${i + 1}`,
    }));
    let resolveCreate!: (value: { success: boolean; message: string; ansSn?: number }) => void;
    vi.mocked(commentActions.createComment).mockReturnValueOnce(new Promise(resolve => { resolveCreate = resolve; }));
    vi.mocked(commentActions.updateComment).mockResolvedValueOnce({ success: true, message: '성공' });
    vi.mocked(commentActions.deleteComment).mockResolvedValueOnce({ success: true, message: '성공' });
    confirmHarness.confirm.mockResolvedValueOnce(true);

    const { container, rerender } = render(
      <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={100} />
    );
    let maxConcurrent = 0;
    const sampleCount = () => {
      const count = screen.queryAllByText('101번째 새 댓글').length;
      if (count > maxConcurrent) maxConcurrent = count;
    };
    const observer = new MutationObserver(sampleCount);
    observer.observe(container, { childList: true, subtree: true, characterData: true });
    try {
      fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '101번째 새 댓글' } });
      fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));
      expect(await screen.findByText('101번째 새 댓글')).toBeInTheDocument();
      sampleCount();
      await act(async () => resolveCreate({ success: true, message: '성공', ansSn: 101 }));
      sampleCount();
      expect(maxConcurrent).toBe(1);
    } finally {
      observer.disconnect();
    }
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={101} />);
    expect(screen.getAllByText('101번째 새 댓글')).toHaveLength(1);
    expect(screen.getByText('댓글 101개')).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('comment-edit-button'));
    fireEvent.change(screen.getByLabelText('댓글 수정 내용'), { target: { value: '101번째 수정 댓글' } });
    fireEvent.click(screen.getByTestId('edit-save-button'));
    // jsdom의 controlled textarea가 textContent로도 매칭되므로 편집 폼이 닫힌 뒤 본문(<p>)을 검증한다.
    await waitFor(() => expect(screen.queryByLabelText('댓글 수정 내용')).toBeNull());
    expect(screen.getByText('101번째 수정 댓글')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('comment-delete-button'));
    await waitFor(() => expect(screen.queryByText('101번째 수정 댓글')).toBeNull());
  });

  it('끝까지 펼친 120개 글에서 내 댓글 등록 후 꼬리 댓글을 지우면 타인 새 댓글이 들어올 때 댓글 더 보기가 다시 뜬다', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i + 1, ansCn: `앞 ${i + 1}`,
    }));
    const tail = Array.from({ length: 20 }, (_, i) => ({
      ...next, editable: false, deletable: i === 19, ansSn: 101 + i, ansCn: `뒤 ${101 + i}`,
    }));
    vi.mocked(commentService.getComments).mockResolvedValueOnce(page(tail));
    vi.mocked(commentActions.createComment).mockResolvedValueOnce({ success: true, message: '성공', ansSn: 121 });
    vi.mocked(commentActions.deleteComment).mockResolvedValueOnce({ success: true, message: '성공' });
    confirmHarness.confirm.mockResolvedValueOnce(true);

    const { rerender } = render(
      <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={120} />
    );
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('뒤 120');
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();

    fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '내 댓글 121' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));
    // 낙관적 행이 확정 행으로 교체된 뒤(#120+#121 삭제 버튼 2개) 다음 단계를 검증한다.
    await waitFor(() => expect(screen.getAllByTestId('comment-delete-button')).toHaveLength(2));
    expect(screen.getByText('내 댓글 121')).toBeInTheDocument();
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={121} />);
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();

    // #120 삭제 버튼(121번째 행도 deletable이지만 #120은 첫 번째 삭제 버튼)
    const deleteButtons = screen.getAllByTestId('comment-delete-button');
    expect(deleteButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(deleteButtons[0]!);
    await waitFor(() => expect(screen.queryByText('뒤 120')).toBeNull());
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={120} />);
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();

    // 타인이 #122를 등록해 총수가 121로 늘면 다시 더 보기가 열려야 한다.
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={121} />);
    expect(screen.getByRole('button', { name: '댓글 더 보기' })).toBeEnabled();
  });

  it('타인 삭제가 섞여 총수가 유지된 채 내 등록이 서버에 반영되면(순서 A) 후속 타인 등록 시 댓글 더 보기가 다시 뜬다', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i + 1, ansCn: `앞 ${i + 1}`,
    }));
    const tail = Array.from({ length: 20 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: 101 + i, ansCn: `뒤 ${101 + i}`,
    }));
    vi.mocked(commentService.getComments).mockResolvedValueOnce(page(tail));
    vi.mocked(commentActions.createComment).mockResolvedValueOnce({ success: true, message: '성공', ansSn: 121 });

    const { rerender } = render(
      <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={120} />
    );
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('뒤 120');

    fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '내 댓글 121' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));
    await waitFor(() => expect(screen.getByTestId('comment-edit-button')).toBeInTheDocument());

    // 타인이 #50을 지우고 내 #121이 서버에 반영되어 첫 쪽이 바뀌고 총수는 120으로 유지된다.
    const nextFirstPage = [...firstPage.slice(0, 49), ...firstPage.slice(50), tail[0]!];
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={nextFirstPage} totalComments={120} />);
    // 이어 타인이 #122를 등록해 총수가 121로 늘면 미수신 행이 있으므로 댓글 더 보기가 열려야 한다.
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={nextFirstPage} totalComments={121} />);
    expect(screen.getByRole('button', { name: '댓글 더 보기' })).toBeEnabled();
    expect(screen.getByText('댓글 121개')).toBeInTheDocument();
  });

  it('타인 삭제로 총수가 줄어도 새 댓글이 함께 추가되어 표시 행보다 총수가 크면(순서 B) 댓글 더 보기가 열린다', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i + 1, ansCn: `앞 ${i + 1}`,
    }));
    const tail = Array.from({ length: 20 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: 101 + i, ansCn: `뒤 ${101 + i}`,
    }));
    vi.mocked(commentService.getComments).mockResolvedValueOnce(page(tail));

    const { rerender } = render(
      <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={120} />
    );
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('뒤 120');

    // 타인이 #50·#51을 지우고 #121을 등록해 첫 쪽이 갱신되고 총수는 119(표시 행 118개)가 된다.
    const nextFirstPage = [...firstPage.slice(0, 49), ...firstPage.slice(51), tail[0]!, tail[1]!];
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={nextFirstPage} totalComments={119} />);
    expect(screen.getByRole('button', { name: '댓글 더 보기' })).toBeEnabled();
    expect(screen.getByText('댓글 119개')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('나머지 1개');
  });

  it('타인 삭제로 전체가 첫 쪽 안에 다시 들어오면 방금 등록했다 삭제된 내 댓글도 화면에서 정리된다', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i + 1, ansCn: `앞 ${i + 1}`,
    }));
    vi.mocked(commentActions.createComment).mockResolvedValueOnce({ success: true, message: '성공', ansSn: 101 });

    const { rerender } = render(
      <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={100} />
    );
    fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '지워질 내 댓글' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));
    await waitFor(() => expect(screen.getByTestId('comment-edit-button')).toBeInTheDocument());
    expect(screen.getByText('지워질 내 댓글')).toBeInTheDocument();

    // 타인이 #1과 #101을 지워 첫 쪽이 99개 전체 목록으로 갱신된다.
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage.slice(1)} totalComments={99} />);
    expect(screen.queryByText('지워질 내 댓글')).toBeNull();
    expect(screen.getByText('댓글 99개')).toBeInTheDocument();
  });

  it('댓글 250개 글에서 새 댓글을 등록해도 이어 읽기 커서를 건너뛰지 않고 끝쪽 로드 시 중복 없이 합쳐진다', async () => {
    const allRows = Array.from({ length: 251 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i + 1, ansCn: `항목 ${i + 1}`,
    }));
    vi.mocked(commentActions.createComment).mockResolvedValueOnce({ success: true, message: '성공', ansSn: 251 });
    const read = vi.mocked(commentService.getComments)
      .mockResolvedValueOnce(page(allRows.slice(100, 200)))
      .mockResolvedValueOnce(page(allRows.slice(200, 251)));

    const { rerender } = render(
      <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={allRows.slice(0, 100)} totalComments={250} />
    );
    fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '항목 251' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));

    // 낙관적 행 교체 중 노드 언마운트를 피하기 위해 확정 행의 수정 버튼이 나타난 뒤 본문을 검증한다.
    await waitFor(() => expect(screen.getByTestId('comment-edit-button')).toBeInTheDocument());
    expect(screen.getByText('항목 251')).toBeInTheDocument();
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={allRows.slice(0, 100)} totalComments={251} />);
    expect(screen.getByRole('note')).toHaveTextContent('댓글 101개를 표시했습니다. 나머지 150개는 아래에서 더 볼 수 있습니다.');

    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('항목 200');
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('항목 250');

    expect(read.mock.calls.map(([query]) => query.afterAnsSn)).toEqual([100, 200]);
    expect(screen.getAllByText('항목 251')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();
  });

  it('끝까지 펼친 120개 댓글에서 꼬리 댓글을 지워도 허위 댓글 더 보기가 뜨지 않고 타인 댓글이 늘면 다시 뜬다', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i + 1, ansCn: `앞 ${i + 1}`,
    }));
    const tail = Array.from({ length: 20 }, (_, i) => ({
      ...next, editable: false, deletable: i === 19, ansSn: 101 + i, ansCn: `뒤 ${101 + i}`,
    }));
    vi.mocked(commentService.getComments).mockResolvedValueOnce(page(tail));
    vi.mocked(commentActions.deleteComment).mockResolvedValueOnce({ success: true, message: '성공' });
    confirmHarness.confirm.mockResolvedValueOnce(true);

    const { rerender } = render(
      <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={120} />
    );
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('뒤 120');
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();

    fireEvent.click(screen.getByTestId('comment-delete-button'));
    await waitFor(() => expect(screen.queryByText('뒤 120')).toBeNull());

    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={119} />);
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();

    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={firstPage} totalComments={120} />);
    expect(screen.getByRole('button', { name: '댓글 더 보기' })).toBeEnabled();
  });

  it('댓글 100개가 99개로 줄어도 작성 중인 초안은 보존한다', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ ...next, ansSn: i + 1, editable: false, deletable: false }));
    const view = (list: CommentVO[]) => <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={list} totalComments={list.length} />;
    const { rerender } = render(view(rows));
    fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '보관할 초안' } });
    rerender(view(rows.slice(1)));
    expect(screen.getByLabelText('새 댓글 작성')).toHaveValue('보관할 초안');
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();
  });

  it('중간 번호가 비어도 두 번 이어 읽어 201번째 댓글까지 한 번씩 표시한다', async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({
      ...next, editable: false, deletable: false, ansSn: i * 2 + 1, ansCn: `본문 ${i + 1}`,
    }));
    const read = vi.mocked(commentService.getComments)
      .mockResolvedValueOnce(page(rows.slice(100, 200)))
      .mockResolvedValueOnce(page(rows.slice(200)));
    render(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={rows.slice(0, 100)} totalComments={201} />);
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('본문 200');
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('본문 201');
    expect(read.mock.calls.map(([query]) => query.afterAnsSn)).toEqual([199, 399]);
    expect(screen.getAllByText(/^본문 \d+$/).map(node => node.textContent)).toEqual(rows.map(row => row.ansCn));
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();
  });

  it('마지막 쪽을 읽은 뒤 서버가 더 많은 댓글이나 빈 목록을 주면 새 상태를 따른다', async () => {
    vi.mocked(commentService.getComments).mockResolvedValueOnce(page([next]));
    const props = { pstSn: 1, bbsId: mockBbsId, initialComments: mockComments };
    const { rerender } = render(<CommentSection {...props} totalComments={2} />);
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('다음 댓글');
    rerender(<CommentSection {...props} totalComments={3} />);
    expect(screen.getByRole('button', { name: '댓글 더 보기' })).toBeEnabled();
    rerender(<CommentSection {...props} initialComments={[]} totalComments={0} />);
    expect(screen.queryByText('다음 댓글')).toBeNull();
    expect(screen.getByText('댓글 0개')).toBeInTheDocument();
  });

  it('마지막 번호 뒤를 한 번만 읽고, 첫 쪽이 바뀌면 중복 없이 서버의 최신 본문을 보인다', async () => {
    const read = vi.mocked(commentService.getComments).mockResolvedValueOnce(page([next]));
    const { rerender } = render(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={mockComments} totalComments={2} />);
    const more = screen.getByRole('button', { name: '댓글 더 보기' });
    fireEvent.click(more);
    fireEvent.click(more);
    expect(await screen.findByText('다음 댓글')).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ bbsId: mockBbsId, pstSn: 1, afterAnsSn: 101, size: 100 });
    expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull();
    rerender(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={[{ ...next, ansCn: '최신 본문' }]} totalComments={1} />);
    expect(screen.queryByText('다음 댓글')).toBeNull();
    expect(screen.getByText('최신 본문')).toBeInTheDocument();
    expect(screen.getByText('댓글 1개')).toBeInTheDocument();
  });

  it('건수와 달리 한 쪽을 채웠으면 더 읽을 수 있고, 실패·재시도·빈 응답에도 앞쪽을 보존한다', async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ ...next, ansSn: 200 + i, ansCn: `행 ${i}` }));
    const read = vi.mocked(commentService.getComments).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(page([]));
    render(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={full} totalComments={100} />);
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('댓글');
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '댓글 더 보기' })).toBeNull());
    expect(read).toHaveBeenLastCalledWith({ bbsId: mockBbsId, pstSn: 1, afterAnsSn: 299, size: 100 });
    expect(screen.getByText('행 99')).toBeInTheDocument();
  });

  it('뒤에서 읽은 댓글을 고치고 지울 때 첫 쪽이 다시 와도 수정 전 행을 되살리지 않는다', async () => {
    vi.mocked(commentService.getComments).mockResolvedValueOnce(page([next]));
    vi.mocked(commentActions.updateComment).mockResolvedValueOnce({ success: true, message: '성공' });
    vi.mocked(commentActions.deleteComment).mockResolvedValueOnce({ success: true, message: '성공' });
    confirmHarness.confirm.mockResolvedValueOnce(true);
    const other = { ...mockComments[0], editable: false, deletable: false };
    const first = () => <CommentSection pstSn={1} bbsId={mockBbsId} initialComments={[other]} totalComments={2} />;
    const { rerender } = render(first());
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('다음 댓글');
    fireEvent.click(screen.getByTestId('comment-edit-button'));
    fireEvent.change(screen.getByLabelText('댓글 수정 내용'), { target: { value: '수정한 본문' } });
    fireEvent.click(screen.getByTestId('edit-save-button'));
    await screen.findByText('수정한 본문');
    rerender(first());
    expect(screen.getByText('수정한 본문')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('comment-delete-button'));
    await waitFor(() => expect(screen.queryByText('수정한 본문')).toBeNull());
    rerender(first());
    expect(screen.getByText('댓글 1개')).toBeInTheDocument();
    expect(screen.getByText(other.ansCn)).toBeInTheDocument();
    expect(screen.queryByTestId('comment-delete-button')).toBeNull();
  });

  it('같은 글의 첫 쪽 경계가 바뀌면 이전 경계에서 시작한 재조회 응답은 버린다', async () => {
    let finish!: (result: ReturnType<typeof page>) => void;
    vi.mocked(commentService.getComments)
      .mockResolvedValueOnce(page([next]))
      .mockReturnValueOnce(new Promise(done => { finish = done; }));
    const view = (ansSn: number) => <CommentSection pstSn={1} bbsId={mockBbsId}
      initialComments={[{ ...mockComments[0], ansSn }]} totalComments={2} />;
    const { rerender } = render(view(101));
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    await screen.findByText('다음 댓글');
    fireEvent.click(screen.getByRole('button', { name: '추가 댓글 다시 읽기' }));
    rerender(view(102));
    await act(async () => finish(page([{ ...next, ansCn: '이전 응답' }])));
    expect(screen.queryByText('이전 응답')).toBeNull();
    expect(screen.getByText('다음 댓글')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '추가 댓글 다시 읽기' })).toBeEnabled();
  });

  it('다른 게시글로 이동한 뒤 늦게 도착한 댓글은 섞이지 않는다', async () => {
    let resolve!: (result: ReturnType<typeof page>) => void;
    vi.mocked(commentService.getComments).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const { rerender } = render(<CommentSection pstSn={1} bbsId={mockBbsId} initialComments={mockComments} totalComments={2} />);
    fireEvent.click(screen.getByRole('button', { name: '댓글 더 보기' }));
    expect(screen.getByRole('button', { name: '댓글 등록' })).toBeDisabled();
    rerender(<CommentSection pstSn={2} bbsId={mockBbsId} initialComments={[]} />);
    await act(async () => resolve(page([next])));
    expect(screen.queryByText('다음 댓글')).toBeNull();
    expect(screen.getByText('댓글 0개')).toBeInTheDocument();
  });

  it('모든 댓글을 불러왔으면 알림을 두지 않는다', () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} totalComments={1} />);
    expect(screen.getByText('댓글 1개')).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('새 댓글은 등록순 목록의 맨 뒤에 붙는다 (DIP C7)', async () => {
    let resolveCreate!: (value: { success: boolean; message: string }) => void;
    vi.mocked(commentActions.createComment).mockReturnValue(new Promise((resolve) => { resolveCreate = resolve; }));
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);

    fireEvent.change(screen.getByPlaceholderText('댓글을 입력하세요.'), { target: { value: '나중 댓글' } });
    fireEvent.click(screen.getByText(/댓글 등록/));

    const later = await screen.findByText('나중 댓글');
    const first = screen.getByText('First Comment');
    expect(first.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => resolveCreate({ success: true, message: '성공' }));
  });

  it('handles empty comment list', async () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} />);

    expect(screen.getByText('아직 등록된 댓글이 없습니다. 아래에서 첫 댓글을 남겨 주세요.')).toBeInTheDocument();
  });

  it('submits a new comment', async () => {
    vi.mocked(commentActions.createComment).mockResolvedValue({ success: true, message: '성공' });

    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} />);

    const textarea = screen.getByPlaceholderText('댓글을 입력하세요.');
    const submitButton = screen.getByText(/댓글 등록/);

    fireEvent.change(textarea, { target: { value: 'New Test Comment' } });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(commentActions.createComment).toHaveBeenCalled();
      expect(textarea).toHaveValue('');
    });
  });

  it('등록 본문 길이 오류는 write 없이 인라인 연결하고 입력으로 이동한다', async () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} />);
    const textarea = screen.getByLabelText('새 댓글 작성');
    fireEvent.change(textarea, { target: { value: '가'.repeat(4001) } });

    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));

    expect(commentActions.createComment).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 4000자');
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(textarea).toHaveFocus());
  });

  it('등록 서버 필드 오류를 인라인으로 연결하고 원문을 보존한다', async () => {
    vi.mocked(commentActions.createComment).mockResolvedValue({
      success: false,
      message: '검증 실패',
      fieldErrors: { ansCn: '댓글에 사용할 수 없는 표현이 있습니다.' },
    });
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} />);
    const textarea = screen.getByLabelText('새 댓글 작성');
    fireEvent.change(textarea, { target: { value: '보존할 댓글 원문' } });

    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));

    expect(await screen.findByText('댓글에 사용할 수 없는 표현이 있습니다.')).toBeVisible();
    expect(textarea).toHaveValue('보존할 댓글 원문');
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(textarea).toHaveFocus());
  });

  it('등록 pending 시작 전 동기 잠금으로 같은 submit을 한 번만 보낸다', async () => {
    let resolveCreate!: (result: { success: boolean; message: string }) => void;
    vi.mocked(commentActions.createComment).mockReturnValueOnce(new Promise((resolve) => {
      resolveCreate = resolve;
    }));
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} />);
    fireEvent.change(screen.getByLabelText('새 댓글 작성'), { target: { value: '중복 방지 댓글' } });
    const submit = screen.getByRole('button', { name: /댓글 등록/ });
    const form = submit.closest('form');

    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(commentActions.createComment).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit).toBeDisabled());
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toHaveTextContent('댓글 등록 중…');

    await act(async () => resolveCreate({ success: true, message: '성공' }));
    await waitFor(() => expect(submit).not.toBeDisabled());
    expect(submit).toHaveAttribute('aria-busy', 'false');
  });

  it('handles comment update', async () => {
    vi.mocked(commentActions.updateComment).mockResolvedValue({ success: true, message: '성공' });

    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);

    expect(screen.getByText('First Comment')).toBeInTheDocument();

    const editButton = screen.getByTestId('comment-edit-button');
    fireEvent.click(editButton);

    const editArea = screen.getByDisplayValue('First Comment');
    fireEvent.change(editArea, { target: { value: 'Updated Comment Content' } });

    const saveButton = screen.getByTestId('edit-save-button');
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(commentActions.updateComment).toHaveBeenCalled();
    });
  });

  it('수정 본문 길이 오류는 write 없이 인라인 연결하고 편집 입력으로 이동한다', async () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
    fireEvent.click(screen.getByTestId('comment-edit-button'));
    const editArea = screen.getByLabelText('댓글 수정 내용');
    fireEvent.change(editArea, { target: { value: '가'.repeat(4001) } });

    fireEvent.click(screen.getByTestId('edit-save-button'));

    expect(commentActions.updateComment).not.toHaveBeenCalled();
    expect(editArea).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 4000자');
    await waitFor(() => expect(editArea).toHaveFocus());
  });

  it('수정 서버 필드 오류를 인라인으로 연결하고 편집 원문을 보존한다', async () => {
    vi.mocked(commentActions.updateComment).mockResolvedValue({
      success: false,
      message: '검증 실패',
      fieldErrors: { ansCn: '수정 댓글 형식을 확인해 주세요.' },
    });
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
    fireEvent.click(screen.getByTestId('comment-edit-button'));
    const editArea = screen.getByLabelText('댓글 수정 내용');
    fireEvent.change(editArea, { target: { value: '보존할 수정 댓글' } });

    fireEvent.click(screen.getByTestId('edit-save-button'));

    expect(await screen.findByText('수정 댓글 형식을 확인해 주세요.')).toBeVisible();
    expect(screen.getByLabelText('댓글 수정 내용')).toHaveValue('보존할 수정 댓글');
    expect(screen.getByLabelText('댓글 수정 내용')).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(screen.getByLabelText('댓글 수정 내용')).toHaveFocus());
  });

  it('수정을 동기 잠금하고 pending 제어를 알리며 실패 시 편집 원문을 보존한다', async () => {
    let rejectUpdate!: (reason?: unknown) => void;
    vi.mocked(commentActions.updateComment).mockReturnValueOnce(new Promise((_, reject) => {
      rejectUpdate = reject;
    }));
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
    fireEvent.click(screen.getByTestId('comment-edit-button'));
    fireEvent.change(screen.getByLabelText('댓글 수정 내용'), { target: { value: '중복 방지 수정' } });
    const save = screen.getByTestId('edit-save-button');

    act(() => {
      fireEvent.click(save);
      fireEvent.click(save);
    });

    await waitFor(() => expect(commentActions.updateComment).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('edit-save-button')).toBe(save);
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    expect(save).toHaveAccessibleName('댓글 수정 저장 중');

    act(() => rejectUpdate(new Error('댓글 수정 서버 오류')));

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith('댓글 수정 중 오류가 발생했습니다.', 'error');
    });
    const restoredEditArea = screen.getByLabelText('댓글 수정 내용');
    expect(restoredEditArea).toBeVisible();
    expect(restoredEditArea).toHaveValue('중복 방지 수정');
    expect(save).not.toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'false');
    expect(save).toHaveAccessibleName('댓글 수정 저장');
  });

  it('삭제 pending 중 재요청을 막고 실패하면 댓글 행과 제어를 복구한다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    vi.mocked(commentActions.deleteComment).mockReturnValueOnce(new Promise((_, reject) => {
      rejectDelete = reject;
    }));
    confirmHarness.confirm.mockResolvedValue(true);
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
    const remove = screen.getByTestId('comment-delete-button');

    act(() => {
      fireEvent.click(remove);
      fireEvent.click(remove);
    });

    await waitFor(() => expect(commentActions.deleteComment).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('comment-delete-button')).toBe(remove);
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(remove).toHaveAccessibleName('댓글 삭제 중');
    expect(screen.getByText('First Comment')).toBeInTheDocument();

    rejectDelete(new Error('댓글 삭제 서버 오류'));

    await waitFor(() => expect(screen.getByTestId('comment-delete-button')).not.toBeDisabled());
    expect(screen.getByText('First Comment')).toBeInTheDocument();
  });

  it('handles comment deletion', async () => {
    vi.mocked(commentActions.deleteComment).mockResolvedValue({ success: true, message: '성공' });
    
    confirmHarness.confirm.mockResolvedValue(true);

    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);

    expect(screen.getByText('First Comment')).toBeInTheDocument();

    const deleteButton = screen.getByTestId('comment-delete-button');
    fireEvent.click(deleteButton);

    expect(confirmHarness.confirm).toHaveBeenCalled();
    await waitFor(() => {
      expect(commentActions.deleteComment).toHaveBeenCalled();
    });
  });

  it('등록 실패 시 지워졌던 댓글 원문을 입력창에 복구한다', async () => {
    vi.mocked(commentActions.createComment).mockResolvedValue({ success: false, message: '등록 실패' });
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} />);

    const textarea = screen.getByLabelText('새 댓글 작성');
    fireEvent.change(textarea, { target: { value: '사라지면 안 되는 댓글' } });
    fireEvent.click(screen.getByRole('button', { name: /댓글 등록/ }));

    await waitFor(() => expect(commentActions.createComment).toHaveBeenCalled());
    await waitFor(() => expect(textarea).toHaveValue('사라지면 안 되는 댓글'));
  });

  it('수정 실패 시 편집 폼과 사용자가 고친 원문을 다시 연다', async () => {
    vi.mocked(commentActions.updateComment).mockResolvedValue({ success: false, message: '수정 실패' });
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);

    fireEvent.click(screen.getByTestId('comment-edit-button'));
    fireEvent.change(screen.getByLabelText('댓글 수정 내용'), { target: { value: '보존할 수정 원문' } });
    fireEvent.click(screen.getByTestId('edit-save-button'));

    await waitFor(() => expect(commentActions.updateComment).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText('댓글 수정 내용')).toHaveValue('보존할 수정 원문'));
  });

  /**
   * [2026-08-12 신설] 서버 미확정(낙관적) 행에는 수정·삭제 affordance 가 없어야 한다.
   *
   * 이 계약이 깨지면 E2E(`03-board-community` 댓글 생명주기)가 **180초 타임아웃**으로 죽는다.
   * 실제로 죽었고, 원인은 이랬다: 낙관적 행에는 서버 채번 ID 가 없어 편집 상태가 그 행에 묶이는데,
   * `revalidatePath` 로 확정 행이 도착하면 `editingId` 가 새 `ansSn` 과 어긋나 **편집 폼이 조용히
   * 접힌다.** 사용자에게는 "입력하던 내용이 경고 없이 사라지는" 결함이고, Playwright 에게는
   * "사라진 저장 버튼을 무한정 기다리는" 현상이다.
   *
   * E2E 는 이 결함을 느리고 간헐적으로만 드러내므로, 같은 불변식을 여기서 **결정적으로** 고정한다.
   * (서버 액션 프라미스를 일부러 미해결 상태로 두어 낙관적 렌더를 붙잡는다.)
   */
  it('낙관적(서버 미확정) 댓글에는 수정·삭제 버튼을 노출하지 않는다', () => {
    // 낙관적 행의 모양 그대로 — `isOptimistic` 이 서 있고 `ansSn` 은 서버 채번이 아닌 임시값이다.
    const optimisticRow = {
      ...mockComments[0],
      ansSn: 0.123456,
      ansCn: 'Pending Comment',
      isOptimistic: true,
    } as CommentViewForTest;

    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[optimisticRow]} />);

    // 본문은 보이되(사용자는 자기 글이 올라간 것을 즉시 본다),
    expect(screen.getByText('Pending Comment')).toBeInTheDocument();
    // 수정·삭제는 노출되지 않아야 한다.
    expect(screen.queryByTestId('comment-edit-button')).toBeNull();
    expect(screen.queryByTestId('comment-delete-button')).toBeNull();
  });

  it('확정된 내 댓글에는 수정·삭제 버튼이 그대로 있다 (가드 과잉 회귀 방어)', () => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);

    expect(screen.queryByTestId('comment-edit-button')).not.toBeNull();
    expect(screen.queryByTestId('comment-delete-button')).not.toBeNull();
  });

  it('남의 댓글에는 수정·삭제 버튼을 노출하지 않는다', () => {
    // 종전에는 판정 자체가 없어 버튼이 떴고, 사용자는 확인창을 통과한 뒤에야 서버 403 을 만났다.
    const othersComment: CommentVO = { ...mockComments[0]!, editable: false, deletable: false };

    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[othersComment]} />);

    expect(screen.getByText('First Comment')).toBeInTheDocument();
    expect(screen.queryByTestId('comment-edit-button')).toBeNull();
    expect(screen.queryByTestId('comment-delete-button')).toBeNull();
  });

  it('기본 동작 권한과 소유자 예외 권한을 함께 가진 사용자는 다른 댓글을 관리한다', () => {
    // HTTP 동작 권한과 서비스의 소유자 예외 권한을 모두 반영한다.
    const previous = authMock.user;
    authMock.user = { id: 'admin01', name: '관리자', role: 'ROLE_ADMIN', permissions: ['COMMENT_UPDATE', 'COMMENT_DELETE', 'COMMENT_UPDATE_ALL', 'COMMENT_DELETE_ALL'], authorizationVersion: 'v1' };
    try {
      const othersComment: CommentVO = { ...mockComments[0]!, editable: true, deletable: true };

      render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[othersComment]} />);

      expect(screen.queryByTestId('comment-edit-button')).not.toBeNull();
      expect(screen.queryByTestId('comment-delete-button')).not.toBeNull();
    } finally {
      authMock.user = previous;
    }
  });
  it('소유자 예외만 있고 기본 수정·삭제 권한이 없으면 버튼을 제공하지 않는다', () => {
    const previous = authMock.user;
    authMock.user = { id: 'admin01', name: '관리자', role: 'ROLE_ADMIN', permissions: ['COMMENT_UPDATE_ALL', 'COMMENT_DELETE_ALL'], authorizationVersion: 'v1' };
    try {
      render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={mockComments} />);
      expect(screen.queryByTestId('comment-edit-button')).toBeNull();
      expect(screen.queryByTestId('comment-delete-button')).toBeNull();
    } finally { authMock.user = previous; }
  });

  it.each([
    ['forbidden', 'note', '댓글을 볼 권한이 없습니다.'],
    ['error', 'alert', '댓글을 불러오지 못했습니다. 새로고침 후 다시 확인해 주세요.'],
  ] as const)('댓글을 읽지 못했으면(%s) 댓글이 없다고 하지 않고 사유를 보이며 등록 폼을 내지 않는다', (unavailable, role, message) => {
    render(<CommentSection pstSn={mockPstSn} bbsId={mockBbsId} initialComments={[]} unavailable={unavailable} />);

    expect(screen.getByRole(role)).toHaveTextContent(message);
    expect(screen.queryByText(/아직 등록된 댓글이 없습니다/)).not.toBeInTheDocument();
    expect(screen.queryByText('댓글 0개')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '새 댓글 작성' })).not.toBeInTheDocument();
  });
});

type CommentViewForTest = CommentVO & { isOptimistic: boolean };
