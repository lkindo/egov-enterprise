import React, { act, Suspense } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { advanceAuthorizationRequestEpoch, assertCurrentAuthorizationRequest, getAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { boardPostKeys } from '@/queries/board-post-keys';

/**
 * 게시판 목록 추천이 실패했을 때의 되돌리기 — 누른 계정·게시판의 목록에만 되돌린다.
 *
 * 추천은 목록 캐시를 먼저 올리고(낙관 갱신) 실패하면 떠 둔 사본으로 되돌린다. 진행 중인 뮤테이션의 콜백은 다시 그린 화면의 옵션으로
 * 바뀌므로, 응답 전에 계정이 바뀌거나(AuthContext 가 인증 세대를 올리고 캐시를 비운다) `?bbsId=` 로 게시판을 옮기면 사본이 엉뚱한
 * 캐시에 들어간다. 이전 계정의 목록이 다음 계정의 캐시에 들어가면 다시 읽기가 끝날 때까지 다음 계정에게 보인다. 실제 조회 클라이언트와
 * 목록 조회 훅으로 그려 목록 키를 화면과 같게 둔다.
 */
const mocks = vi.hoisted(() => ({
  bbsId: 'BBS-1',
  likePost: vi.fn(),
  getPosts: vi.fn(),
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
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { likePost: mocks.likePost, getPosts: mocks.getPosts },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => <nav /> }));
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

type Post = { pstSn: number; pstTtl: string; userNm: string; inqCnt: number; likeCnt: number; recommended?: boolean };

const pageOf = (post: Post) => ({
  list: [post],
  total: 1,
  totalPage: 1,
  masterInfo: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST' },
  fetchError: null,
});
const firstBoardPost: Post = { pstSn: 71, pstTtl: '추천할 게시글', userNm: '작성자', inqCnt: 1, likeCnt: 4 };
const secondBoardPost: Post = { pstSn: 81, pstTtl: '다른 게시판 글', userNm: '작성자', inqCnt: 1, likeCnt: 0 };

/** 조회 결과는 다음 틱에 화면에 알린다(조회 클라이언트의 알림 묶음) — 그 틱까지 보낸다. */
const flushNotifications = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

/** 그 게시판 목록 캐시에 남은 자료 — 값이 없는 항목은 뺀다. */
const listDataOf = (client: ReturnType<typeof createAppQueryClient>, bbsId: string) => client
  .getQueriesData<{ list: Post[] }>({ queryKey: boardPostKeys.lists(bbsId) })
  .map(([, data]) => data)
  .filter((data) => data !== undefined);

function renderListScreen() {
  const client = createAppQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retry: false },
    mutations: { ...client.getDefaultOptions().mutations, retry: false },
  });
  const tree = (post: Post) => (
    <QueryClientProvider client={client}>
      <Suspense fallback={<div>loading</div>}>
        <BoardListClient initialData={pageOf(post) as never} params={{ bbsId: 'BBS-1' }} />
      </Suspense>
    </QueryClientProvider>
  );
  let view!: ReturnType<typeof render>;
  const open = async (post: Post) => {
    await act(async () => {
      if (view) view.rerender(tree(post));
      else view = render(tree(post));
    });
  };
  return { client, open, leave: () => view.unmount() };
}

/** 누르고 응답을 기다리는 추천 — 끝내는 쪽은 시험이 정한다. */
function pendingLike() {
  let reject!: (reason: unknown) => void;
  mocks.likePost.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  return { reject: (reason: unknown) => act(async () => { reject(reason); }) };
}

describe('게시판 목록 추천 — 실패 뒤 되돌리기의 경계', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bbsId = 'BBS-1';
    // 다시 읽기는 끝나지 않게 둔다 — 끝나면 되돌린 값 대신 서버 값을 보게 된다.
    mocks.getPosts.mockImplementation(() => new Promise(() => {}));
  });

  it('실패하면 누른 게시판의 목록을 추천 전으로 되돌리고 사유를 알린다', async () => {
    const { client, open } = renderListScreen();
    const like = pendingLike();
    await open(firstBoardPost);
    fireEvent.click(screen.getByRole('button', { name: '추천할 게시글 추천' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '추천할 게시글 추천' })).toHaveTextContent('추천 5'));

    await like.reject({ response: { status: 409, data: { message: '이미 추천한 게시글입니다.' } } });
    await flushNotifications();

    expect(screen.getByRole('button', { name: '추천할 게시글 추천' })).toHaveTextContent('추천 4');
    expect(listDataOf(client, 'BBS-1')).toEqual([expect.objectContaining({ list: [firstBoardPost] })]);
    expect(mocks.toast).toHaveBeenCalledWith('이미 추천한 게시글입니다.', 'error');
  });

  it('응답 전에 로그아웃하고 다른 계정으로 바뀌면, 이전 세대의 응답이 거부돼도 이전 계정의 목록을 새 캐시에 쓰지 않고 알리지도 않는다', async () => {
    const { client, open, leave } = renderListScreen();
    const like = pendingLike();
    await open(firstBoardPost);
    fireEvent.click(screen.getByRole('button', { name: '추천할 게시글 추천' }));
    await waitFor(() => expect(mocks.likePost).toHaveBeenCalledWith('BBS-1', 71));
    const clickedEpoch = getAuthorizationRequestEpoch();

    // 로그인 화면으로 떠난 뒤 계정이 바뀐다 — AuthContext.commitUser 와 같은 순서로 세대를 올리고, 진행 중인 조회를 멈추고, 캐시를 비운다.
    leave();
    act(() => {
      advanceAuthorizationRequestEpoch();
      void client.cancelQueries();
      client.clear();
    });

    // API 클라이언트는 이전 세대 요청의 응답을 이 오류로 거부한다.
    let rejection: unknown;
    try { assertCurrentAuthorizationRequest(clickedEpoch); } catch (error) { rejection = error; }
    expect(rejection).toMatchObject({ name: 'CanceledError' });
    await like.reject(rejection);
    await flushNotifications();

    expect(listDataOf(client, 'BBS-1')).toEqual([]);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('계정이 바뀐 뒤 새 계정의 목록이 같은 키에 이미 있으면, 이전 요청이 어떤 오류로 끝나도 그 목록을 덮지 않는다', async () => {
    const { client, open, leave } = renderListScreen();
    const like = pendingLike();
    await open(firstBoardPost);
    const listQueries = client.getQueryCache().findAll({ queryKey: boardPostKeys.lists('BBS-1') });
    expect(listQueries).toHaveLength(1);
    const listKey = listQueries[0]!.queryKey;
    fireEvent.click(screen.getByRole('button', { name: '추천할 게시글 추천' }));
    await waitFor(() => expect(mocks.likePost).toHaveBeenCalledWith('BBS-1', 71));

    leave();
    act(() => {
      advanceAuthorizationRequestEpoch();
      void client.cancelQueries();
      client.clear();
    });
    // 새 계정이 같은 게시판·조건의 목록을 이미 읽었다.
    const nextAccountPage = { list: [{ ...firstBoardPost, pstTtl: '새 계정이 본 글', likeCnt: 9, recommended: true }], total: 1, totalPage: 1 };
    client.setQueryData(listKey, nextAccountPage);

    // 오류 형태에 기대지 않는다 — 세대로 가린다.
    await like.reject({ response: { status: 409, data: { message: '이미 추천한 게시글입니다.' } } });
    await flushNotifications();

    expect(listDataOf(client, 'BBS-1')).toEqual([nextAccountPage]);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('응답 전에 다른 게시판으로 옮긴 뒤 실패하면, 옮긴 게시판의 목록을 덮지 않고 누른 게시판의 목록만 되돌린다', async () => {
    const { client, open } = renderListScreen();
    const like = pendingLike();
    await open(firstBoardPost);
    fireEvent.click(screen.getByRole('button', { name: '추천할 게시글 추천' }));
    await waitFor(() => expect(mocks.likePost).toHaveBeenCalledWith('BBS-1', 71));

    mocks.bbsId = 'BBS-2';
    await open(secondBoardPost);
    expect(screen.getByRole('button', { name: '다른 게시판 글 추천' })).toHaveTextContent('추천 0');

    await like.reject({ response: { status: 409, data: { message: '이미 추천한 게시글입니다.' } } });
    await flushNotifications();

    expect(screen.getByRole('button', { name: '다른 게시판 글 추천' })).toHaveTextContent('추천 0');
    expect(listDataOf(client, 'BBS-2')).toEqual([expect.objectContaining({ list: [secondBoardPost] })]);
    expect(listDataOf(client, 'BBS-1')).toEqual([expect.objectContaining({ list: [firstBoardPost] })]);
    // 누른 게시판의 목록만 다시 읽도록 표시한다 — 돌아가면 서버 값으로 맞춘다.
    expect(client.getQueryCache().findAll({ queryKey: boardPostKeys.lists('BBS-1') }).map((query) => query.state.isInvalidated)).toEqual([true]);
    expect(client.getQueryCache().findAll({ queryKey: boardPostKeys.lists('BBS-2') }).map((query) => query.state.isInvalidated)).toEqual([false]);
    expect(mocks.toast).toHaveBeenCalledWith('이미 추천한 게시글입니다.', 'error');
  });
});
