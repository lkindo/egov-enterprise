import { act, Suspense } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * [2026-09-27 DIP B5 F9] 게시글 화면이 게시판 설정(댓글·만족도)을 두 섹션에 그대로 넘기는가.
 * 설정을 모르면(메타 없음) 입력을 보이고 판정은 서버가 한다. 섹션 스텁은 받은 값을 data 속성으로 드러낸다.
 * (준비물은 Q&A 해결 표시 테스트와 같다.)
 */
const mocks = vi.hoisted(() => ({
  markQuestionSolved: vi.fn(),
  invalidateQueries: vi.fn(),
  toast: vi.fn(),
  // 추천 단추는 추천 권한(BOARD_LIKE)으로 보인다(ADR-0040 결정 6) — 설정 전달을 보려고 그 권한을 준다.
  user: { id: 'writer', esntlId: 'owner-id', role: 'USER', permissions: ['BOARD_UPDATE', 'BOARD_DELETE', 'BOARD_LIKE'], authorizationVersion: 'v1' },
  searchParams: new Map<string, string>(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => ({ get: (key: string) => mocks.searchParams.get(key) ?? null }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { likePost: vi.fn(), markQuestionSolved: mocks.markQuestionSolved },
}));
vi.mock('@/app/actions/boardActions', () => ({ deleteBoardArticle: vi.fn() }));
vi.mock('@/services/business/knowledge/knowledgeService', () => ({ knowledgeService: { getArticle: vi.fn() } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: vi.fn() } }));
vi.mock('@/components/features/comment/CommentSection', () => ({
  default: ({ acceptsNewComments, boardInUse }: { acceptsNewComments?: boolean; boardInUse?: boolean }) => (
    <div data-testid="comments" data-accepts={String(acceptsNewComments)} data-board-in-use={String(boardInUse)} />
  ),
}));
vi.mock('@/components/features/satisfaction/SatisfactionSection', () => ({
  default: ({ acceptsNewRatings }: { acceptsNewRatings?: boolean }) => <div data-testid="satisfaction" data-accepts={String(acceptsNewRatings)} />,
}));
vi.mock('@tanstack/react-query', () => ({
  queryOptions: <T,>(options: T) => options,
  mutationOptions: <T,>(options: T) => options,
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useQuery: ({ initialData }: { initialData?: unknown }) => ({ data: typeof initialData === 'function' ? initialData() : initialData, isError: false, refetch: vi.fn() }),
  useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { BoardDetailClient } from '../BoardDetailClient';

function detail(masterInfo: Record<string, unknown> | null, article: Record<string, unknown> = {}) {
  return {
    article: { pstSn: 31, pstTtl: '글', pstCn: '본문', userId: 'owner-id', likeCnt: 0, inqCnt: 1, ...article },
    masterInfo,
    initialComments: [],
    fetchError: null,
  };
}

async function renderDetail(data: ReturnType<typeof detail>) {
  const dataPromise = Promise.resolve(data as never);
  await act(async () => {
    render(
      <Suspense fallback={<div>loading</div>}>
        <BoardDetailClient dataPromise={dataPromise} />
      </Suspense>,
    );
    await dataPromise;
  });
}

describe('BoardDetailClient 게시판 설정 전달 (DIP B5 F9)', () => {
  beforeEach(() => {
    mocks.searchParams = new Map([['bbsId', 'BBS_01'], ['pstSn', '31']]);
  });

  it('댓글·만족도를 끈 게시판은 두 섹션에 새 입력을 받지 않는다고 넘긴다', async () => {
    await renderDetail(detail({ bbsTtl: '공지', tmpltId: 'TMPLT_LIST', ansYn: 'N', stsfdgYn: 'N' }));

    expect(screen.getByTestId('comments').getAttribute('data-accepts')).toBe('false');
    expect(screen.getByTestId('satisfaction').getAttribute('data-accepts')).toBe('false');
  });

  it('켠 게시판은 입력을 받는다고 넘긴다', async () => {
    await renderDetail(detail({ bbsTtl: '공지', tmpltId: 'TMPLT_LIST', ansYn: 'Y', stsfdgYn: 'Y', inUse: true }));
    expect(screen.getByTestId('comments').getAttribute('data-accepts')).toBe('true');
    expect(screen.getByTestId('comments').getAttribute('data-board-in-use')).toBe('true');
    expect(screen.getByTestId('satisfaction').getAttribute('data-accepts')).toBe('true');
    expect(screen.getByRole('button', { name: '게시글 추천' })).toBeInTheDocument();
    expect(screen.queryByText(/사용 안 함 게시판입니다/)).toBeNull();
  });

  // [2026-10-23 ADR-0040 결정 1] 운영자가 사용 안 함 게시판의 글을 열면 서버가 추천·댓글·새 평가를 모두 거부한다 — 입력을 감추고 알린다.
  it('사용 안 함 게시판의 글은 추천·새 평가를 감추고 댓글 섹션에 닫혔다고 넘기며 사유를 알린다', async () => {
    await renderDetail(detail({ bbsTtl: '옛 게시판', tmpltId: 'TMPLT_LIST', ansYn: 'Y', stsfdgYn: 'Y', inUse: false }));

    expect(screen.getByTestId('comments').getAttribute('data-board-in-use')).toBe('false');
    expect(screen.getByTestId('satisfaction').getAttribute('data-accepts')).toBe('false');
    expect(screen.queryByRole('button', { name: /게시글 추천/ })).toBeNull();
    expect(screen.getByText('사용 안 함 게시판입니다. 이용자에게 닫혀 있고, 운영자는 글을 정리할 수 있습니다.')).toBeInTheDocument();
  });

  it('메타를 모르면 열린 것으로 두고 판정은 서버가 한다', async () => {
    await renderDetail(detail(null));
    expect(screen.getByTestId('comments').getAttribute('data-board-in-use')).toBe('true');
    expect(screen.getByRole('button', { name: '게시글 추천' })).toBeInTheDocument();
  });

  // [2026-10-23 ADR-0040 결정 5] 상세 머리의 상단 고정 표지는 서버 판정(pinned)만 따른다 — 고정 종료일을 오늘과 비교하지 않는다.
  it('서버가 고정 중이라고 한 글에만 상단 고정 표지를 종료일과 함께 붙인다', async () => {
    await renderDetail(detail({ bbsTtl: '공지', tmpltId: 'TMPLT_LIST' }, { pinned: true, upendFixEndYmd: '20261130', postingStatus: 'POSTING' }));
    expect(screen.getByText('상단 고정')).toHaveAttribute('title', '2026-11-30까지 게시판 목록 맨 위에 고정한 글입니다.');
  });

  it('서버가 고정 중이 아니라고 하면 종료일 값이 있어도 상단 고정 표지가 없다', async () => {
    await renderDetail(detail({ bbsTtl: '공지', tmpltId: 'TMPLT_LIST' }, { pinned: false, upendFixEndYmd: '20991231', postingStatus: 'POSTING' }));
    expect(screen.queryByText('상단 고정')).toBeNull();
  });
});
