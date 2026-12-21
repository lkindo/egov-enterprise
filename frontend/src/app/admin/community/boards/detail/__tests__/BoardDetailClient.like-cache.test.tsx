import { act, Suspense } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { boardPostKeys } from '@/queries/board-post-keys';

/**
 * 게시글 상세 — 추천한 글은 다시 열 때 서버에서 다시 읽는다.
 *
 * 글 내용은 글별 조회 캐시에서 온다. 캐시가 있는 글을 다시 열면(다른 글을 다녀오거나 상세를 떠났다 돌아오면) 서버가 새로 준 초기
 * 자료는 쓰이지 않는다. 화면의 추천 표시는 그 글 응답에만 붙으므로, 추천한 글의 캐시를 낡은 것으로 표시하지 않으면 다시 열 때 캐시
 * 유지 시간(60초) 동안 추천 전 응답이 남는다. 추천 결과를 캐시에 직접 쓰지는 않는다 — 다른 화면에서 늦게 끝난 추천이 그 뒤의 거두기를
 * 덮는다(board-like-cross-screen 시험). 추천 전에 시작한 상세 조회가 늦게 끝나도 결과를 되돌리지 않아야 한다. 실제 앱
 * 기본값(createAppQueryClient)으로 그리고, 서버가 돌려준 수는 낙관 수와 다르게 둬 출처를 가린다.
 */
const mocks = vi.hoisted(() => ({
  searchParams: new Map<string, string>(),
  likePost: vi.fn(),
  cancelLikePost: vi.fn(),
  getArticle: vi.fn(),
  user: { id: 'reader', esntlId: 'reader-id', role: 'USER', permissions: ['BOARD_LIKE'], authorizationVersion: 'v1' },
  master: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST', requiredEditPermissions: [] },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => ({ get: (key: string) => mocks.searchParams.get(key) ?? null }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: {
    likePost: mocks.likePost,
    cancelLikePost: mocks.cancelLikePost,
    markQuestionSolved: vi.fn(),
    getBoardMeta: async () => mocks.master,
  },
}));
vi.mock('@/app/actions/boardActions', () => ({ deleteBoardArticle: vi.fn() }));
vi.mock('@/extensions/generated-post-actions', () => ({ postActions: [] }));
vi.mock('@/services/business/knowledge/knowledgeService', () => ({ knowledgeService: { getArticle: mocks.getArticle } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: vi.fn(), downloadFile: vi.fn() } }));
vi.mock('@/components/features/comment/CommentSection', () => ({ default: () => <div data-testid="comments" /> }));
vi.mock('@/components/features/satisfaction/SatisfactionSection', () => ({ default: () => <div data-testid="satisfaction" /> }));

import { BoardDetailClient } from '../BoardDetailClient';

const articleOf = (pstSn: number, pstTtl: string, likeCnt: number, recommended = false) => (
  { pstSn, pstTtl, pstCn: '본문', userId: 'writer-id', likeCnt, recommended, inqCnt: 1 }
);
const dataFor = (pstSn: number, pstTtl: string, likeCnt: number, recommended = false) => Promise.resolve({
  article: articleOf(pstSn, pstTtl, likeCnt, recommended),
  masterInfo: mocks.master,
  initialComments: [],
  fetchError: null,
} as never);

const likeButton = () => screen.getByRole('button', { name: '게시글 추천' });

/** 조회 결과는 다음 틱에 화면에 알린다(조회 클라이언트의 알림 묶음) — 그 틱까지 보낸다. */
const flushNotifications = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

/**
 * 실제 앱 조회 클라이언트로 상세를 그린다. `open` 은 같은 화면에서 질의와 서버 초기 자료만 바꿔 다른 글을 연다. `leave` 는 상세를
 * 떠난다(조회 캐시는 남는다). 서버 초기 자료에는 늘 추천 전 값을 싣는다 — 캐시가 있으면 쓰이지 않으므로, 다시 연 글의 추천 결과는
 * 다시 읽은 응답에서만 올 수 있다.
 */
function renderDetailScreen() {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const tree = (dataPromise: Promise<never>) => (
    <QueryClientProvider client={client}>
      <Suspense fallback={<div>loading</div>}>
        <BoardDetailClient dataPromise={dataPromise} />
      </Suspense>
    </QueryClientProvider>
  );
  let view: ReturnType<typeof render> | undefined;
  const open = async (pstSn: number, pstTtl: string, likeCnt: number, recommended = false) => {
    const data = dataFor(pstSn, pstTtl, likeCnt, recommended);
    mocks.searchParams.set('pstSn', String(pstSn));
    await act(async () => {
      if (view) view.rerender(tree(data));
      else view = render(tree(data));
      await data;
    });
    expect(await screen.findByRole('heading', { name: pstTtl })).toBeInTheDocument();
  };
  const leave = () => {
    view?.unmount();
    view = undefined;
  };
  return { client, open, leave };
}

describe('게시글 상세 — 추천한 글의 다시 읽기', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 상세 다시 읽기는 기본적으로 끝나지 않게 둔다 — 서버가 돌려줄 값은 시험마다 정한다.
    mocks.getArticle.mockImplementation(() => new Promise(() => {}));
    mocks.searchParams.clear();
    mocks.searchParams.set('bbsId', 'BBS-1');
  });

  it('다른 글에서 추천하고 돌아오면 앞 글을 서버에서 다시 읽어 추천 결과를 보인다', async () => {
    const { open } = renderDetailScreen();
    mocks.likePost.mockResolvedValueOnce(7);
    await open(31, '첫 글', 2);
    fireEvent.click(likeButton());
    await waitFor(() => expect(likeButton()).toHaveAccessibleDescription(/^추천 7(?: |$)/));
    expect(document.getElementById('board-detail-like-count')).toBeVisible();
    expect(likeButton()).toHaveAttribute('aria-pressed', 'true');

    mocks.likePost.mockResolvedValueOnce(4);
    await open(32, '둘째 글', 0);
    expect(likeButton()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(likeButton());
    await waitFor(() => expect(likeButton()).toHaveAccessibleDescription(/^추천 4(?: |$)/));
    // 추천만으로는 다시 읽지 않는다 — 다시 여는 글만 읽는다.
    expect(mocks.getArticle).not.toHaveBeenCalled();

    mocks.getArticle.mockResolvedValueOnce(articleOf(31, '첫 글', 7, true));
    await open(31, '첫 글', 2);
    await waitFor(() => expect(likeButton()).toHaveAccessibleDescription(/^추천 7(?: |$)/));
    expect(likeButton()).toHaveAttribute('aria-pressed', 'true');
    expect(mocks.getArticle).toHaveBeenCalledOnce();
    expect(mocks.getArticle).toHaveBeenCalledWith('BBS-1', 31, { countView: false });
    expect(mocks.likePost).toHaveBeenNthCalledWith(1, 'BBS-1', 31);
    expect(mocks.likePost).toHaveBeenNthCalledWith(2, 'BBS-1', 32);
  });

  it('상세를 떠났다가 다시 열면 서버에서 다시 읽어 추천 결과를 보이고, 게시판 목록은 다시 읽도록 표시한다', async () => {
    const { client, open, leave } = renderDetailScreen();
    // 목록으로 돌아가면 추천 수·추천함을 다시 그려야 한다.
    const listKey = boardPostKeys.list('BBS-1', { page: 1 });
    client.setQueryData(listKey, { list: [articleOf(31, '첫 글', 2)], total: 1 });
    mocks.likePost.mockResolvedValueOnce(7);
    await open(31, '첫 글', 2);
    fireEvent.click(likeButton());
    await waitFor(() => expect(likeButton()).toHaveAccessibleDescription(/^추천 7(?: |$)/));
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);

    leave();
    mocks.getArticle.mockResolvedValueOnce(articleOf(31, '첫 글', 7, true));
    await open(31, '첫 글', 2);
    await waitFor(() => expect(likeButton()).toHaveAccessibleDescription(/^추천 7(?: |$)/));
    expect(likeButton()).toHaveAttribute('aria-pressed', 'true');
    expect(mocks.getArticle).toHaveBeenCalledWith('BBS-1', 31, { countView: false });
  });

  it('추천을 거둔 글도 다시 열면 서버에서 다시 읽는다', async () => {
    const { open, leave } = renderDetailScreen();
    mocks.cancelLikePost.mockResolvedValueOnce(4);
    await open(31, '첫 글', 5, true);
    expect(likeButton()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(likeButton());
    await waitFor(() => expect(likeButton()).toHaveAttribute('aria-pressed', 'false'));
    expect(likeButton()).toHaveAccessibleDescription(/^추천 4(?: |$)/);

    // 서버 초기 자료는 거두기 전 값(추천함·5)이다 — 캐시가 있으면 쓰이지 않는다.
    leave();
    mocks.getArticle.mockResolvedValueOnce(articleOf(31, '첫 글', 4, false));
    await open(31, '첫 글', 5, true);
    await waitFor(() => expect(likeButton()).toHaveAttribute('aria-pressed', 'false'));
    expect(likeButton()).toHaveAccessibleDescription(/^추천 4(?: |$)/);
    expect(mocks.cancelLikePost).toHaveBeenCalledWith('BBS-1', 31);
  });

  it('추천 응답을 기다리는 동안 다른 글로 옮겨도 결과는 누른 글에만 남는다', async () => {
    const { open } = renderDetailScreen();
    let finishLike!: (count: number) => void;
    mocks.likePost.mockReturnValueOnce(new Promise((resolve) => { finishLike = resolve; }));
    await open(31, '첫 글', 2);
    fireEvent.click(likeButton());
    await open(32, '둘째 글', 0);

    await act(async () => { finishLike(7); });
    await flushNotifications();
    expect(likeButton()).toHaveAttribute('aria-pressed', 'false');
    expect(likeButton()).toHaveAccessibleDescription(/^추천 0(?: |$)/);

    mocks.getArticle.mockResolvedValueOnce(articleOf(31, '첫 글', 7, true));
    await open(31, '첫 글', 2);
    await waitFor(() => expect(mocks.getArticle).toHaveBeenCalledWith('BBS-1', 31, { countView: false }));
    await waitFor(() => expect(likeButton()).toHaveAccessibleDescription(/^추천 7(?: |$)/));
    expect(likeButton()).toHaveAttribute('aria-pressed', 'true');
    // 옮겨 간 글은 추천하지 않았으니 다시 읽지 않는다.
    expect(mocks.getArticle).not.toHaveBeenCalledWith('BBS-1', 32, expect.anything());
  });

  it('추천 전에 시작한 상세 조회가 늦게 끝나도 추천 결과를 되돌리지 않고, 추천 뒤에 다시 읽은 값으로 맞춘다', async () => {
    const { client, open } = renderDetailScreen();
    const detailKey = boardPostKeys.detail('BBS-1', 31);
    await open(31, '첫 글', 2);
    let finishEarlier!: (value: unknown) => void;
    let finishLater!: (value: unknown) => void;
    mocks.getArticle
      .mockImplementationOnce(() => new Promise((resolve) => { finishEarlier = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishLater = resolve; }));
    await act(async () => { void client.invalidateQueries({ queryKey: detailKey }); });
    await waitFor(() => expect(mocks.getArticle).toHaveBeenCalledOnce());

    mocks.likePost.mockResolvedValueOnce(7);
    fireEvent.click(likeButton());
    await waitFor(() => expect(likeButton()).toHaveAccessibleDescription(/^추천 7(?: |$)/));
    expect(mocks.getArticle).toHaveBeenCalledTimes(2);

    // 앞선 조회는 추천을 반영하기 전에 서버가 읽은 응답이다.
    await act(async () => { finishEarlier(articleOf(31, '첫 글', 2)); });
    await flushNotifications();
    expect(likeButton()).toHaveAttribute('aria-pressed', 'true');
    expect(likeButton()).toHaveAccessibleDescription(/^추천 7(?: |$)/);

    await act(async () => { finishLater(articleOf(31, '첫 글', 8, true)); });
    await flushNotifications();
    expect(likeButton()).toHaveAttribute('aria-pressed', 'true');
    expect(likeButton()).toHaveAccessibleDescription(/^추천 8(?: |$)/);
  });
});
