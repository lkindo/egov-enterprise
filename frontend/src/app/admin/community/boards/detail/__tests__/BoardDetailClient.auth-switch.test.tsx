import { act, Suspense } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { initialDataPrincipalOf } from '@/lib/auth/initial-data-principal';
import { boardPostKeys } from '@/queries/board-post-keys';
import type { UserInfo } from '@/services/foundation/auth/authService';

/**
 * 게시글 상세 — 화면이 떠 있는 채 계정이 바뀌면 서버 첫 결과를 다시 쓰지 않는다.
 *
 * 첫 글은 서버가 처음 그린 계정으로 읽었다(사용자별 추천 여부, 작성자·조회 대행 권한자에게만 오는 비밀글·지운 글). 다른 탭의 로그인으로
 * 계정이 바뀌면 AuthContext 가 조회 캐시를 비우는데, 화면은 마운트된 채 다시 그려지므로 그 첫 글로 캐시를 다시 만들면 다음 계정에게
 * 이전 계정이 읽은 글이 신선한 값으로 남는다. 계정이 바뀐 뒤에는 서버 첫 결과(글·권한 없음)를 쓰지 않고 지금 계정으로 다시 읽으며,
 * 읽는 동안·권한 없음·없는 글을 각각 말한다. 첫 결과가 계정 전환 뒤에 도착하거나 화면이 다시 마운트되면 세대로는 가릴 수 없어,
 * 서버가 넘긴 주체와 지금 사용자를 비교한다. 실제 AuthProvider·앱 조회 클라이언트로 본다.
 */
const mocks = vi.hoisted(() => ({
  getArticle: vi.fn(),
  getCurrentUser: vi.fn(),
  reload: vi.fn(),
  reopen: vi.fn(),
  sessionHandler: null as null | ((message: { type: 'signed-in' } | { type: 'signed-out' }) => void),
  master: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST', requiredEditPermissions: [] },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => ({ get: (key: string) => ({ bbsId: 'BBS-1', pstSn: '31' } as Record<string, string>)[key] ?? null }),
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
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { likePost: vi.fn(), cancelLikePost: vi.fn(), markQuestionSolved: vi.fn(), getBoardMeta: async () => mocks.master },
}));
vi.mock('@/app/actions/boardActions', () => ({ deleteBoardArticle: vi.fn() }));
vi.mock('@/extensions/generated-post-actions', () => ({ postActions: [] }));
vi.mock('@/services/business/knowledge/knowledgeService', () => ({ knowledgeService: { getArticle: mocks.getArticle } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: vi.fn(), downloadFile: vi.fn() } }));
vi.mock('@/components/features/comment/CommentSection', () => ({ default: () => <div data-testid="comments" /> }));
vi.mock('@/components/features/satisfaction/SatisfactionSection', () => ({ default: () => <div data-testid="satisfaction" /> }));

import { AuthProvider } from '@/contexts/AuthContext';
import { BoardDetailClient } from '../BoardDetailClient';

const userOf = (id: string) => ({
  id, esntlId: `E-${id}`, name: id, role: 'USER', groups: [], permissions: ['BOARD_READ', 'BOARD_LIKE'], authorizationVersion: 'v1',
}) as unknown as UserInfo;
const alice = userOf('alice');
const detailKey = boardPostKeys.detail('BBS-1', 31);

// 서버가 alice 로 그린 첫 글 — alice 가 쓰고 추천한 비밀글이다.
const ALICE_SECRET = { pstSn: 31, pstTtl: 'alice 의 비밀글', pstCn: '본문', userId: 'E-alice', likeCnt: 1, recommended: true, inqCnt: 1 };
const SHARED_POST = { pstSn: 31, pstTtl: '공개 글', pstCn: '본문', userId: 'E-writer', likeCnt: 1, recommended: false, inqCnt: 1 };
const FORBIDDEN_FOR_ALICE = '이 게시글을 볼 권한이 없습니다. 회원 전용 게시판이거나 작성자와 관리자만 볼 수 있는 글입니다.';
const httpError = (status: number) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } });

async function renderScreen(serverData: Record<string, unknown>, currentUser: UserInfo = alice) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const dataPromise = Promise.resolve({ masterInfo: mocks.master, initialComments: [], fetchError: null, ...serverData } as never);
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <AuthProvider initialUser={currentUser}>
          <Suspense fallback={<div>loading</div>}>
            <BoardDetailClient dataPromise={dataPromise} initialPrincipal={initialDataPrincipalOf(alice)} />
          </Suspense>
        </AuthProvider>
      </QueryClientProvider>,
    );
    await dataPromise;
  });
  await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());
  return client;
}

/** 다른 탭에서 bob 으로 로그인했다는 신호를 받는다. */
async function signInAsBobElsewhere() {
  mocks.getCurrentUser.mockResolvedValue(userOf('bob'));
  await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
  await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1));
}

describe('게시글 상세 — 화면이 떠 있는 채 계정이 바뀔 때', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue(alice);
    mocks.getArticle.mockImplementation(() => new Promise(() => {}));
  });

  it('같은 계정의 일상 확인은 서버가 그린 첫 글을 그대로 쓴다', async () => {
    const client = await renderScreen({ article: ALICE_SECRET });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    expect(screen.getByRole('heading', { name: 'alice 의 비밀글' })).toBeInTheDocument();
    expect(mocks.getArticle).not.toHaveBeenCalled();
    expect(client.getQueryData(detailKey)).toEqual(ALICE_SECRET);
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it('다른 계정으로 바뀌면 이전 계정의 첫 글을 캐시에 다시 넣지 않고, 다시 읽는 동안 그렇다고 말한 뒤 새 계정의 글을 보인다', async () => {
    let release: (value: typeof SHARED_POST) => void = () => {};
    mocks.getArticle.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const client = await renderScreen({ article: ALICE_SECRET });
    expect(screen.getByRole('heading', { name: 'alice 의 비밀글' })).toBeInTheDocument();

    await signInAsBobElsewhere();

    await waitFor(() => expect(client.getQueryData(detailKey)).toBeUndefined());
    expect(mocks.getArticle).toHaveBeenCalledWith('BBS-1', 31, { countView: false });
    expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('게시글을 불러오는 중입니다');
    expect(screen.queryByText(/게시글을 찾을 수 없습니다/)).not.toBeInTheDocument();

    await act(async () => { release(SHARED_POST); });
    expect(await screen.findByRole('heading', { name: '공개 글' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '게시글 추천' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('새 계정이 볼 수 없는 글이면 이전 계정의 글 대신 볼 수 없는 글이라고 말한다', async () => {
    mocks.getArticle.mockRejectedValue(httpError(403));
    const client = await renderScreen({ article: ALICE_SECRET });

    await signInAsBobElsewhere();

    expect(await screen.findByRole('heading', { name: '볼 수 없는 게시글입니다' })).toBeInTheDocument();
    expect(screen.getByText(FORBIDDEN_FOR_ALICE)).toBeInTheDocument();
    expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument();
    expect(client.getQueryData(detailKey)).toBeUndefined();
  });

  it('새 계정에게 없는 글이면 없는 글이라고 말한다', async () => {
    mocks.getArticle.mockRejectedValue(httpError(404));
    await renderScreen({ article: ALICE_SECRET });

    await signInAsBobElsewhere();

    expect(await screen.findByText(/게시글을 찾을 수 없습니다/)).toBeInTheDocument();
    expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument();
  });

  it('이전 계정이 볼 수 없던 글도 계정이 바뀌면 새 계정으로 다시 읽는다', async () => {
    mocks.getArticle.mockResolvedValue(SHARED_POST);
    await renderScreen({ article: null, fetchError: FORBIDDEN_FOR_ALICE, forbidden: true });
    expect(screen.getByRole('heading', { name: '볼 수 없는 게시글입니다' })).toBeInTheDocument();
    expect(mocks.getArticle).not.toHaveBeenCalled();

    await signInAsBobElsewhere();

    expect(await screen.findByRole('heading', { name: '공개 글' })).toBeInTheDocument();
    expect(mocks.getArticle).toHaveBeenCalledWith('BBS-1', 31, { countView: false });
  });

  it('첫 결과를 계산한 계정이 지금 사용자와 다르면(계정 전환 뒤 도착·다시 마운트) 처음부터 쓰지 않는다', async () => {
    const bob = userOf('bob');
    mocks.getCurrentUser.mockResolvedValue(bob);
    mocks.getArticle.mockRejectedValue(httpError(403));
    const client = await renderScreen({ article: ALICE_SECRET }, bob);

    expect(await screen.findByRole('heading', { name: '볼 수 없는 게시글입니다' })).toBeInTheDocument();
    expect(screen.queryByText('alice 의 비밀글')).not.toBeInTheDocument();
    expect(client.getQueryData(detailKey)).toBeUndefined();
    expect(mocks.getArticle).toHaveBeenCalledWith('BBS-1', 31, { countView: false });
  });
});
