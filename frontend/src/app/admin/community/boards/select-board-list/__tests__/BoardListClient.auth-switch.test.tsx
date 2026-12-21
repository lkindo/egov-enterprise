import React, { act, Suspense } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { AUTHORIZATION_CHANGED_EVENT } from '@/lib/auth/authorization-state';
import { initialDataPrincipalOf } from '@/lib/auth/initial-data-principal';
import { boardPostKeys } from '@/queries/board-post-keys';
import type { UserInfo } from '@/services/foundation/auth/authService';

/**
 * 게시판 목록 — 화면이 떠 있는 채 계정이나 권한이 바뀌면 서버 첫 목록을 다시 쓰지 않는다.
 *
 * 첫 목록은 서버가 처음 그린 계정·권한으로 계산했다(사용자별 추천 여부, 볼 수 있는 글). 다른 탭의 로그인이나 권한 변경 신호가 오면
 * AuthContext 가 조회 캐시를 비우는데, 화면은 마운트된 채 다시 그려지므로 그 첫 목록으로 캐시를 다시 만들면 다음 계정에게 이전 계정의
 * 목록이 신선한 값으로 남는다. 첫 목록이 계정 전환 뒤에 도착하거나 화면이 다시 마운트되면 세대로는 가릴 수 없어, 서버가 넘긴 주체와
 * 지금 사용자를 비교한다. 실제 AuthProvider·조회 훅·앱 조회 클라이언트로 본다.
 */
const mocks = vi.hoisted(() => ({
  getPosts: vi.fn(),
  getCurrentUser: vi.fn(),
  reload: vi.fn(),
  reopen: vi.fn(),
  sessionHandler: null as null | ((message: { type: 'signed-in' } | { type: 'signed-out' }) => void),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => (key === 'bbsId' ? 'BBS-1' : null), toString: () => 'bbsId=BBS-1' }),
  usePathname: () => '/admin/community/boards/select-board-list',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/services/foundation/auth/authService', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), getCurrentUser: mocks.getCurrentUser },
}));
// 다른 계정이 확정되면 AuthContext 가 문서를 다시 받으라고 한다. 이 시험은 다시 받기 전까지(또는 '나가기 확인'을 취소해 남은
//   화면에서) 화면이 스스로 이전 계정의 자료를 쓰지 않는지 본다.
vi.mock('@/lib/auth/page-reload', () => ({ reloadCurrentPage: mocks.reload, reopenForAnotherAccount: mocks.reopen }));
vi.mock('@/lib/auth/session-broadcast', () => ({
  announceSession: vi.fn(),
  listenSession: (handler: (message: { type: 'signed-in' } | { type: 'signed-out' }) => void) => {
    mocks.sessionHandler = handler;
    return () => { mocks.sessionHandler = null; };
  },
}));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { getPosts: mocks.getPosts, likePost: vi.fn() },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => <nav /> }));
vi.mock('../components/BoardListFilters', () => ({ BoardListFilters: () => <div /> }));
vi.mock('../components/BoardPagination', () => ({ BoardPagination: () => <div /> }));
vi.mock('../components/BoardTemplates', () => {
  const Template = ({ list }: { list: Array<{ pstSn: number; pstTtl: string; recommended?: boolean }> }) => (
    <ul>
      {list.map((post) => <li key={post.pstSn}>{post.pstTtl}{post.recommended ? ' · 추천함' : ''}</li>)}
    </ul>
  );
  return {
    HubTemplate: Template,
    GalleryTemplate: Template,
    QnaTemplate: Template,
    CalendarTemplate: Template,
    FaqTemplate: Template,
    WikiTemplate: Template,
    DefaultTemplate: Template,
    BoardSkeleton: () => <p role="status">목록을 불러오는 중</p>,
  };
});

import { AuthProvider } from '@/contexts/AuthContext';
import { BoardListClient } from '../BoardListClient';

const userOf = (id: string, authorizationVersion: string) => ({
  id, esntlId: `E-${id}`, name: id, role: 'USER', groups: [], permissions: ['BOARD_READ', 'BOARD_LIKE'], authorizationVersion,
}) as unknown as UserInfo;
const alice = userOf('alice', 'v1');

// 서버가 alice 로 그린 첫 목록 — alice 가 추천한 글과 alice 만 볼 수 있는 글이 있다.
const initialData = {
  list: [
    { pstSn: 1, pstTtl: '공지', recommended: true },
    { pstSn: 2, pstTtl: 'alice 의 비밀글' },
  ],
  total: 2,
  totalPage: 1,
  masterInfo: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST' },
  fetchError: null,
};
const pageOf = (list: Array<{ pstSn: number; pstTtl: string; recommended?: boolean }>) => ({ list, total: list.length, totalPage: 1 });
const listKey = boardPostKeys.list('BBS-1', {
  bbsId: 'BBS-1', page: 1, size: 10, searchWrd: '', searchCnd: '0', orderBy: 'date', startDate: undefined, endDate: undefined,
});

function renderScreen(currentUser: UserInfo = alice) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider initialUser={currentUser}>
        <Suspense fallback={<div>loading</div>}>
          <BoardListClient initialData={initialData as never} initialPrincipal={initialDataPrincipalOf(alice)} params={{ bbsId: 'BBS-1' }} />
        </Suspense>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return client;
}

/** 캐시에 남은 목록의 글 제목. */
const cachedTitles = (client: ReturnType<typeof createAppQueryClient>) =>
  (client.getQueryData<{ list: Array<{ pstTtl: string }> }>(listKey)?.list ?? []).map((post) => post.pstTtl);

describe('게시판 목록 — 화면이 떠 있는 채 계정·권한이 바뀔 때', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue(alice);
    mocks.getPosts.mockImplementation(() => new Promise(() => {}));
  });

  it('같은 계정·권한의 일상 확인은 서버 첫 목록을 그대로 쓰고 다시 읽지 않는다', async () => {
    const client = renderScreen();
    expect(await screen.findByText('공지 · 추천함')).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    expect(screen.getByText('alice 의 비밀글')).toBeInTheDocument();
    expect(mocks.getPosts).not.toHaveBeenCalled();
    expect(cachedTitles(client)).toEqual(['공지', 'alice 의 비밀글']);
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it('다른 탭에서 다른 계정으로 로그인하면 이전 계정의 첫 목록을 캐시에 다시 넣지 않고 새 계정으로 다시 읽는다', async () => {
    const client = renderScreen();
    expect(await screen.findByText('공지 · 추천함')).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());

    const bob = userOf('bob', 'v7');
    mocks.getCurrentUser.mockResolvedValue(bob);
    let release!: () => void;
    const responded = new Promise<void>((resolve) => { release = resolve; });
    mocks.getPosts.mockImplementation(async () => {
      await responded;
      return pageOf([{ pstSn: 1, pstTtl: '공지', recommended: false }]);
    });
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    await waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1));
    // bob 의 응답 전에도 alice 의 목록을 캐시에 두거나 자리표시로 보이지 않는다.
    await waitFor(() => expect(mocks.getPosts).toHaveBeenCalled());
    expect(screen.getByText('목록을 불러오는 중')).toBeInTheDocument();
    expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument();
    expect(cachedTitles(client)).toEqual([]);

    await act(async () => { release(); });
    // 캐시를 비운 뒤 다시 채운 목록은 bob 의 응답이어야 한다 — alice 의 첫 목록이 들어가 있으면 안 된다.
    await waitFor(() => expect(cachedTitles(client)).toEqual(['공지']));
    expect(mocks.getPosts).toHaveBeenCalledWith('BBS-1', expect.objectContaining({ page: 1, size: 10 }));
    expect(await screen.findByText('공지')).toBeInTheDocument();
    expect(screen.queryByText('공지 · 추천함')).not.toBeInTheDocument();
    expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument();
  });

  it('권한 버전이 바뀌면 이전 권한의 첫 목록을 다시 쓰지 않고 바뀐 권한으로 다시 읽는다', async () => {
    const client = renderScreen();
    expect(await screen.findByText('공지 · 추천함')).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());

    mocks.getCurrentUser.mockResolvedValue(userOf('alice', 'v2'));
    mocks.getPosts.mockResolvedValue(pageOf([{ pstSn: 1, pstTtl: '공지', recommended: true }]));
    await act(async () => { window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT)); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    await waitFor(() => expect(cachedTitles(client)).toEqual(['공지']));
    expect(mocks.getPosts).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument());
    expect(screen.getByText('공지 · 추천함')).toBeInTheDocument();
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it('첫 목록을 계산한 계정이 지금 사용자와 다르면(계정 전환 뒤 도착·다시 마운트) 처음부터 쓰지 않는다', async () => {
    const bob = userOf('bob', 'v7');
    mocks.getCurrentUser.mockResolvedValue(bob);
    mocks.getPosts.mockResolvedValue(pageOf([{ pstSn: 1, pstTtl: '공지', recommended: false }]));
    const client = renderScreen(bob);

    expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument();
    expect(cachedTitles(client)).toEqual([]);
    await waitFor(() => expect(cachedTitles(client)).toEqual(['공지']));
    expect(mocks.getPosts).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('공지')).toBeInTheDocument();
    expect(screen.queryByText('공지 · 추천함')).not.toBeInTheDocument();
  });
});
