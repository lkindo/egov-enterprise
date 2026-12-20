import React, { act, Suspense } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { boardPostKeys } from '@/queries/board-post-keys';

/**
 * 게시판 목록에서 추천하면 그 글의 상세 캐시를 낡은 것으로 표시한다 — 상세를 열었던 글이면, 표시가 없을 때 다시 열면 캐시가 신선한
 * 동안 추천 전 상태가 보인다. 실제 TanStack 뮤테이션으로 본다: 진행 중인 뮤테이션의 콜백은 다시 그린 화면의 옵션으로 바뀌므로, 응답
 * 전에 같은 화면에서 `?bbsId=` 로 게시판을 옮겼을 때 누른 게시판이 아닌 옮긴 게시판의 키를 보지 않는지 가짜 뮤테이션으로는 가릴 수 없다.
 */
const mocks = vi.hoisted(() => ({
  bbsId: 'BBS-1',
  likeArticle: vi.fn(),
  toast: vi.fn(),
  user: { role: 'USER', permissions: ['BOARD_LIKE'], authorizationVersion: 'v1' } as Record<string, unknown>,
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => key === 'bbsId' ? mocks.bbsId : null, toString: () => `bbsId=${mocks.bbsId}` }),
  usePathname: () => '/admin/community/boards/select-board-list',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({ boardUserService: { likePost: mocks.likeArticle } }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => <nav /> }));
vi.mock('@/hooks/api/use-board-list', () => ({
  useBoardList: () => ({
    data: {
      list: [{ pstSn: 71, pstTtl: '추천할 게시글', userNm: '작성자', inqCnt: 1, likeCnt: 4 }],
      total: 1,
      totalPage: 1,
    },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock('../components/BoardListFilters', () => ({ BoardListFilters: () => <div /> }));
vi.mock('../components/BoardPagination', () => ({ BoardPagination: () => <div /> }));
vi.mock('../components/BoardTemplates', () => {
  const Template = ({ list, handleLike }: any) => (
    <button type="button" aria-label={`${list[0].pstTtl} 추천`} onClick={(event) => handleLike(event, list[0].pstSn)}>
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

import { BoardListClient } from '../BoardListClient';

const initialData = {
  list: [{ pstSn: 71, pstTtl: '추천할 게시글', userNm: '작성자', inqCnt: 1, likeCnt: 4 }],
  total: 1,
  totalPage: 1,
  masterInfo: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST' },
  fetchError: null,
};

const tree = (client: QueryClient) => (
  <QueryClientProvider client={client}>
    <Suspense fallback={<div>loading</div>}>
      <BoardListClient initialData={initialData as never} params={{ bbsId: 'BBS-1' }} />
    </Suspense>
  </QueryClientProvider>
);

describe('게시판 목록 추천 — 상세 캐시 낡음 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bbsId = 'BBS-1';
  });

  it('응답 전에 다른 게시판으로 옮겨도 누른 게시판의 상세 캐시만 낡은 것으로 표시하고, 추천 결과를 캐시에 쓰지는 않는다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const detailKey = boardPostKeys.detail('BBS-1', 71);
    const before = { pstSn: 71, pstTtl: '추천할 게시글', likeCnt: 4, recommended: false };
    client.setQueryData(detailKey, before);
    // 옮겨 간 게시판에 번호가 같은 글의 상세 캐시가 있어도 건드리지 않는다.
    const movedKey = boardPostKeys.detail('BBS-2', 71);
    client.setQueryData(movedKey, { pstSn: 71, pstTtl: '다른 게시판의 글', likeCnt: 0, recommended: false });
    let finishLike!: (count: number) => void;
    mocks.likeArticle.mockReturnValueOnce(new Promise((resolve) => { finishLike = resolve; }));
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(tree(client)); });

    fireEvent.click(await screen.findByRole('button', { name: '추천할 게시글 추천' }));
    await waitFor(() => expect(mocks.likeArticle).toHaveBeenCalledWith('BBS-1', 71));
    mocks.bbsId = 'BBS-2';
    await act(async () => { view.rerender(tree(client)); });
    await act(async () => { finishLike(5); });

    await waitFor(() => expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true));
    expect(client.getQueryData(detailKey)).toEqual(before);
    expect(client.getQueryState(movedKey)?.isInvalidated).toBe(false);
  });
});
