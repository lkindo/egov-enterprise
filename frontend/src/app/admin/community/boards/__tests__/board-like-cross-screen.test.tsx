import React, { act, Suspense } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { boardPostKeys } from '@/queries/board-post-keys';

/**
 * 게시판 목록과 상세가 같은 조회 캐시를 쓸 때의 추천 — 늦게 끝난 추천이 그 뒤에 다른 화면에서 한 일을 되돌리지 않는다.
 *
 * 목록에서 누른 추천의 응답이 늦는 동안 상세를 열면, 서버가 이미 반영한 추천 상태가 보이고 거기서 거둘 수 있다. 그 뒤에 목록 추천의
 * 응답이 오면 순서가 뒤바뀐 결과다. 추천 결과를 상세 캐시에 쓰면 거둔 상태를 추천함으로 덮으므로, 추천은 캐시를 낡은 것으로 표시만
 * 한다. 두 화면을 실제 앱 조회 클라이언트 하나로 그린다.
 */
const mocks = vi.hoisted(() => ({
  searchParams: new Map<string, string>(),
  likePost: vi.fn(),
  cancelLikePost: vi.fn(),
  getArticle: vi.fn(),
  toast: vi.fn(),
  user: { id: 'reader', esntlId: 'reader-id', role: 'USER', permissions: ['BOARD_LIKE'], authorizationVersion: 'v1' },
  master: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST', requiredEditPermissions: [] },
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => ({
    get: (key: string) => mocks.searchParams.get(key) ?? null,
    toString: () => new URLSearchParams([...mocks.searchParams]).toString(),
  }),
  usePathname: () => '/admin/community/boards/select-board-list',
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: {
    likePost: mocks.likePost,
    cancelLikePost: mocks.cancelLikePost,
    markQuestionSolved: vi.fn(),
    getBoardMeta: async () => mocks.master,
  },
}));
vi.mock('@/services/business/knowledge/knowledgeService', () => ({ knowledgeService: { getArticle: mocks.getArticle } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: vi.fn(), downloadFile: vi.fn() } }));
vi.mock('@/app/actions/boardActions', () => ({ deleteBoardArticle: vi.fn() }));
vi.mock('@/extensions/generated-post-actions', () => ({ postActions: [] }));
vi.mock('@/components/features/comment/CommentSection', () => ({ default: () => <div data-testid="comments" /> }));
vi.mock('@/components/features/satisfaction/SatisfactionSection', () => ({ default: () => <div data-testid="satisfaction" /> }));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => <nav /> }));
vi.mock('@/hooks/api/use-board-list', () => ({
  useBoardList: () => ({
    data: { list: [{ pstSn: 71, pstTtl: '추천할 게시글', userNm: '작성자', inqCnt: 1, likeCnt: 4 }], total: 1, totalPage: 1 },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/app/admin/community/boards/select-board-list/components/BoardListFilters', () => ({ BoardListFilters: () => <div /> }));
vi.mock('@/app/admin/community/boards/select-board-list/components/BoardPagination', () => ({ BoardPagination: () => <div /> }));
vi.mock('@/app/admin/community/boards/select-board-list/components/BoardTemplates', () => {
  const Template = ({ list, handleLike }: any) => (
    <button type="button" aria-label={`${list[0].pstTtl} 목록 추천`} onClick={(event) => handleLike(event, list[0].pstSn)}>
      추천 {list[0].likeCnt}
    </button>
  );
  return {
    HubTemplate: Template,
    GalleryTemplate: Template,
    QnaTemplate: Template,
    CalendarTemplate: Template,
    FaqTemplate: Template,
    WikiTemplate: Template,
    DefaultTemplate: Template,
    BoardSkeleton: () => <div />,
  };
});

import { BoardListClient } from '@/app/admin/community/boards/select-board-list/BoardListClient';
import { BoardDetailClient } from '@/app/admin/community/boards/detail/BoardDetailClient';

const listData = {
  list: [{ pstSn: 71, pstTtl: '추천할 게시글', userNm: '작성자', inqCnt: 1, likeCnt: 4 }],
  total: 1,
  totalPage: 1,
  masterInfo: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST' },
  fetchError: null,
};

const detailLikeButton = () => screen.getByRole('button', { name: '게시글 추천' });

/** 조회 결과는 다음 틱에 화면에 알린다(조회 클라이언트의 알림 묶음) — 그 틱까지 보낸다. */
const flushNotifications = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

describe('게시판 추천 — 목록과 상세 사이의 순서', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getArticle.mockImplementation(() => new Promise(() => {}));
    mocks.searchParams.clear();
    mocks.searchParams.set('bbsId', 'BBS-1');
  });

  it('목록 추천의 응답이 상세에서 거둔 뒤에 와도 상세는 거둔 상태로 남고, 상세 캐시는 다시 읽도록 표시만 한다', async () => {
    const client = createAppQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retry: false },
      mutations: { ...client.getDefaultOptions().mutations, retry: false },
    });
    let finishListLike!: (count: number) => void;
    mocks.likePost.mockReturnValueOnce(new Promise((resolve) => { finishListLike = resolve; }));

    // 목록에서 추천을 누르고, 응답이 오기 전에 그 글의 상세로 간다.
    let listView!: ReturnType<typeof render>;
    await act(async () => {
      listView = render(
        <QueryClientProvider client={client}>
          <Suspense fallback={<div>loading</div>}>
            <BoardListClient initialData={listData as never} params={{ bbsId: 'BBS-1' }} />
          </Suspense>
        </QueryClientProvider>,
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: '추천할 게시글 목록 추천' }));
    await waitFor(() => expect(mocks.likePost).toHaveBeenCalledWith('BBS-1', 71));
    listView.unmount();

    // 서버는 이미 추천을 반영했다 — 상세는 추천함·5 로 열린다.
    mocks.searchParams.set('pstSn', '71');
    const detailData = Promise.resolve({
      article: { pstSn: 71, pstTtl: '추천할 게시글', pstCn: '본문', userId: 'writer-id', likeCnt: 5, recommended: true, inqCnt: 1 },
      masterInfo: mocks.master,
      initialComments: [],
      fetchError: null,
    } as never);
    await act(async () => {
      render(
        <QueryClientProvider client={client}>
          <Suspense fallback={<div>loading</div>}>
            <BoardDetailClient dataPromise={detailData} />
          </Suspense>
        </QueryClientProvider>,
      );
      await detailData;
    });
    expect(await screen.findByRole('heading', { name: '추천할 게시글' })).toBeInTheDocument();
    expect(detailLikeButton()).toHaveAttribute('aria-pressed', 'true');

    mocks.cancelLikePost.mockResolvedValueOnce(4);
    fireEvent.click(detailLikeButton());
    await waitFor(() => expect(detailLikeButton()).toHaveAttribute('aria-pressed', 'false'));
    expect(detailLikeButton()).toHaveAccessibleDescription(/^추천 4(?: |$)/);
    expect(screen.getByText('4', { selector: '#board-detail-like-count > span' })).toBeVisible();

    // 목록 추천의 응답이 늦게 온다.
    await act(async () => { finishListLike(5); });
    await flushNotifications();
    expect(detailLikeButton()).toHaveAttribute('aria-pressed', 'false');
    expect(detailLikeButton()).toHaveAccessibleDescription(/^추천 4(?: |$)/);
    expect(screen.getByText('4', { selector: '#board-detail-like-count > span' })).toBeVisible();
    expect(client.getQueryState(boardPostKeys.detail('BBS-1', 71))?.isInvalidated).toBe(true);
  });
});
