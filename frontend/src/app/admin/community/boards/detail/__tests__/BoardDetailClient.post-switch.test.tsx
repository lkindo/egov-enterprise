import { act, Suspense, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRouteHistory } from '@/lib/navigation/previous-route';

/**
 * 게시글 상세 — 같은 화면에서 다른 글로 옮길 때 글에 묶인 상태.
 *
 * 상세 주소는 `?bbsId=&pstSn=` 이라 머리글의 알림·검색으로 다른 글을 열면 화면이 다시 마운트되지 않고 질의만 바뀐다.
 * - 만족도 목록은 앱 전역 조회 기본값(직전 페이지 응답을 자리표시로 둔다)을 따르므로, 구획이 그대로 남으면 새 글의 응답이 올 때까지
 *   이전 글의 평가와 수정·삭제 단추가 새 글의 것처럼 보이고, 쓰던 평가 초안도 새 글에 남는다. 그래서 구획을 글마다 새로 마운트한다.
 *   가짜 구획은 처음 받은 글 번호를 상태로 쥔다 — 새로 마운트되지 않으면 이전 글 번호가 남는다.
 * - 부가 동작(스크랩 등)의 완료 표시는 글마다 기억한다 — 앞 글에서 완료했다고 새 글의 단추를 잠그지 않는다.
 *   가짜 기여의 쓰기 함수 이름은 호스트가 부르는 이름(submit)과 같게 둔다.
 * - 삭제 응답이 다른 글로 옮긴 뒤나 상세를 떠난 뒤에 오면 그 뒤의 화면을 움직이지 않는다. 알림에는 제목을 넣지 않는다(그사이
 *   계정이 바뀌었을 수 있다).
 */
const mocks = vi.hoisted(() => {
  const submit = vi.fn();
  const probe = {
    id: 'probe',
    order: 10,
    label: '보관',
    doneLabel: '보관됨',
    name: '게시글 보관',
    busyName: '게시글 보관 중',
    doneName: '게시글 보관됨',
    icon: () => null,
    successMessage: '게시글을 보관했습니다.',
    failureMessage: '보관 중 오류가 발생했습니다.',
    oncePerVisit: true,
    submit,
    visibleWhen: { always: '시험용 가짜 기여' },
  };
  return {
    submit,
    registry: [[probe]] as unknown[][],
    back: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    confirm: vi.fn(),
    deleteArticle: vi.fn(),
    toast: vi.fn(),
    searchParams: new Map<string, string>(),
    // 글쓴이 본인이고 삭제 권한이 있다 — 삭제 단추가 보인다.
    user: { id: 'writer', esntlId: 'writer-id', role: 'USER', permissions: ['BOARD_DELETE'], authorizationVersion: 'v1' } as Record<string, unknown>,
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: mocks.back, push: mocks.push, replace: mocks.replace, refresh: vi.fn() }),
  useSearchParams: () => ({ get: (key: string) => mocks.searchParams.get(key) ?? null }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { likePost: vi.fn(), cancelLikePost: vi.fn(), markQuestionSolved: vi.fn() },
}));
vi.mock('@/app/actions/boardActions', () => ({ deleteBoardArticle: mocks.deleteArticle }));
vi.mock('@/extensions/generated-post-actions', () => ({
  get postActions() { return mocks.registry; },
}));
vi.mock('@/services/business/knowledge/knowledgeService', () => ({ knowledgeService: { getArticle: vi.fn() } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: vi.fn(), downloadFile: vi.fn() } }));
vi.mock('@/components/features/comment/CommentSection', () => ({ default: () => <div data-testid="comments" /> }));
vi.mock('@/components/features/satisfaction/SatisfactionSection', () => ({
  default: function SatisfactionProbe({ pstSn }: { pstSn: number }) {
    const [mountedFor] = useState(pstSn);
    return <div data-testid="satisfaction">{`평가 구획 ${mountedFor}`}</div>;
  },
}));
vi.mock('@tanstack/react-query', () => ({
  queryOptions: <T,>(options: T) => options,
  mutationOptions: <T,>(options: T) => options,
  useQueryClient: () => ({ invalidateQueries: vi.fn(), removeQueries: vi.fn() }),
  useQuery: ({ initialData }: { initialData?: unknown }) => ({ data: typeof initialData === 'function' ? initialData() : initialData, isError: false, refetch: vi.fn() }),
  useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { BoardDetailClient } from '../BoardDetailClient';

const dataFor = (pstSn: number, pstTtl: string) => Promise.resolve({
  article: { pstSn, pstTtl, pstCn: '본문', userId: 'writer-id', likeCnt: 0, inqCnt: 1 },
  masterInfo: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST', requiredEditPermissions: [] },
  initialComments: [],
  fetchError: null,
} as never);

/** 첫 글을 그리고, 같은 화면에서 질의와 서버 자료만 바꿔 다른 글을 여는 함수를 돌려준다(`unmount` 는 상세 화면을 떠난다). */
async function renderPost(pstSn: number, pstTtl: string) {
  const tree = (dataPromise: Promise<never>) => (
    <Suspense fallback={<div>loading</div>}>
      <BoardDetailClient dataPromise={dataPromise} />
    </Suspense>
  );
  const first = dataFor(pstSn, pstTtl);
  mocks.searchParams.set('pstSn', String(pstSn));
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(tree(first));
    await first;
  });
  const openPost = async (next: number, nextTitle: string) => {
    const data = dataFor(next, nextTitle);
    mocks.searchParams.set('pstSn', String(next));
    await act(async () => {
      view.rerender(tree(data));
      await data;
    });
    expect(await screen.findByText(nextTitle)).toBeInTheDocument();
  };
  return Object.assign(openPost, { unmount: () => view.unmount() });
}

describe('게시글 상세 — 다른 글로 옮길 때 글에 묶인 상태', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRouteHistory();
    mocks.submit.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
    mocks.deleteArticle.mockResolvedValue({ success: true });
    mocks.searchParams.clear();
    mocks.searchParams.set('bbsId', 'BBS-1');
  });

  it('같은 화면에서 다른 글로 옮기면 만족도 구획을 새 글로 새로 마운트한다', async () => {
    const openPost = await renderPost(31, '첫 글');
    expect(await screen.findByTestId('satisfaction')).toHaveTextContent('평가 구획 31');

    await openPost(32, '둘째 글');

    expect(screen.getByTestId('satisfaction')).toHaveTextContent('평가 구획 32');
  });

  it('부가 동작의 완료 표시는 글마다 기억한다 — 앞 글에서 완료했어도 새 글의 단추는 잠그지 않는다', async () => {
    const openPost = await renderPost(31, '첫 글');
    fireEvent.click(await screen.findByRole('button', { name: '게시글 보관' }));
    expect(await screen.findByRole('button', { name: '게시글 보관됨' })).toBeDisabled();
    expect(mocks.submit).toHaveBeenCalledWith(expect.objectContaining({ bbsId: 'BBS-1', pstSn: 31 }));

    await openPost(32, '둘째 글');
    expect(screen.getByRole('button', { name: '게시글 보관' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '게시글 보관됨' })).toBeNull();

    // 이번 방문에서 완료한 앞 글로 돌아오면 그 글은 여전히 완료로 잠겨 있다(서버는 같은 주소의 두 번째 저장을 거부한다).
    await openPost(31, '첫 글');
    expect(screen.getByRole('button', { name: '게시글 보관됨' })).toBeDisabled();
  });

  it('저장을 기다리는 동안 다른 글로 옮겨도 완료는 누른 글에만 남는다', async () => {
    let finishSave!: () => void;
    mocks.submit.mockReturnValueOnce(new Promise<void>((resolve) => { finishSave = resolve; }));
    const openPost = await renderPost(31, '첫 글');
    fireEvent.click(await screen.findByRole('button', { name: '게시글 보관' }));
    expect(await screen.findByRole('button', { name: '게시글 보관 중' })).toBeDisabled();

    await openPost(32, '둘째 글');
    await act(async () => { finishSave(); });
    expect(await screen.findByRole('button', { name: '게시글 보관' })).toBeEnabled();

    await openPost(31, '첫 글');
    expect(screen.getByRole('button', { name: '게시글 보관됨' })).toBeDisabled();
  });

  it('삭제를 마치면 그 글의 화면을 떠난다', async () => {
    await renderPost(31, '첫 글');
    fireEvent.click(await screen.findByRole('button', { name: '게시글 삭제' }));

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/admin/community/boards/select-board-list?bbsId=BBS-1'));
    expect(mocks.toast).toHaveBeenCalledWith('게시글이 삭제되었습니다.', 'success');
  });

  it('삭제 응답을 기다리는 동안 다른 글로 옮겼으면 그 글의 화면은 두고 삭제만 알린다', async () => {
    let finishDelete!: (value: { success: true }) => void;
    mocks.deleteArticle.mockReturnValueOnce(new Promise((resolve) => { finishDelete = resolve; }));
    const openPost = await renderPost(31, '첫 글');
    fireEvent.click(await screen.findByRole('button', { name: '게시글 삭제' }));
    await waitFor(() => expect(mocks.deleteArticle).toHaveBeenCalledOnce());
    const sent = mocks.deleteArticle.mock.calls[0]![1] as FormData;
    expect(sent.get('pstSn')).toBe('31');

    await openPost(32, '둘째 글');
    await act(async () => { finishDelete({ success: true }); });

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledOnce());
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.back).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '둘째 글' })).toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith('게시글이 삭제되었습니다.', 'success');
  });

  it('삭제 응답 전에 상세 화면을 떠났으면 늦게 온 성공이 그 뒤의 화면을 움직이지 않는다', async () => {
    let finishDelete!: (value: { success: true }) => void;
    mocks.deleteArticle.mockReturnValueOnce(new Promise((resolve) => { finishDelete = resolve; }));
    const post = await renderPost(31, '첫 글');
    fireEvent.click(await screen.findByRole('button', { name: '게시글 삭제' }));
    await waitFor(() => expect(mocks.deleteArticle).toHaveBeenCalledOnce());

    // 다른 메뉴로 나가 상세 화면이 사라진다.
    post.unmount();
    await act(async () => { finishDelete({ success: true }); });

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledOnce());
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.back).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('게시글이 삭제되었습니다.', 'success');
  });
});
