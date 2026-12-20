import { act, Suspense } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 지운 글(useYn 'N')은 조회 대행 권한자에게만 온다. 서버는 수정·삭제·해결 표시·추천을 '없는 글'로 거부하고 댓글·만족도도 읽지
 * 않으며 되살리는 경로가 없다 — 화면은 쓰기 단추·부가 동작·두 구획을 감추고 읽기 전용임을 말한다. 쌓인 추천 수는 그대로 보인다.
 * (준비물은 게시판 설정 전달 시험과 같고, 부가 동작 하나를 기여받은 구성으로 둔다.)
 */
const mocks = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  user: {
    id: 'writer', esntlId: 'owner-id', role: 'USER',
    permissions: ['BOARD_UPDATE', 'BOARD_DELETE', 'BOARD_LIKE'], authorizationVersion: 'v1',
  },
  searchParams: new Map<string, string>(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => ({ get: (key: string) => mocks.searchParams.get(key) ?? null }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { likePost: vi.fn(), cancelLikePost: vi.fn(), markQuestionSolved: vi.fn() },
}));
vi.mock('@/app/actions/boardActions', () => ({ deleteBoardArticle: vi.fn() }));
vi.mock('@/services/business/knowledge/knowledgeService', () => ({ knowledgeService: { getArticle: vi.fn() } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: vi.fn() } }));
vi.mock('@/extensions/slots', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/extensions/slots')>()),
  visibleEntries: () => [{
    id: 'scrap', label: '스크랩', name: '게시글 스크랩', busyName: '스크랩하는 중', doneName: '스크랩함', doneLabel: '스크랩함',
    icon: () => null, submit: vi.fn(), successMessage: '', failureMessage: '',
  }],
}));
vi.mock('@/components/features/comment/CommentSection', () => ({ default: () => <div data-testid="comments" /> }));
vi.mock('@/components/features/satisfaction/SatisfactionSection', () => ({ default: () => <div data-testid="satisfaction" /> }));
vi.mock('@tanstack/react-query', () => ({
  queryOptions: <T,>(options: T) => options,
  mutationOptions: <T,>(options: T) => options,
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useQuery: ({ initialData }: { initialData?: unknown }) => ({ data: typeof initialData === 'function' ? initialData() : initialData, isError: false, refetch: vi.fn() }),
  useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { BoardDetailClient } from '../BoardDetailClient';

async function renderDetail(article: Record<string, unknown>) {
  const dataPromise = Promise.resolve({
    article: { pstSn: 31, pstTtl: '글', pstCn: '본문', userId: 'owner-id', likeCnt: 3, inqCnt: 1, ...article },
    masterInfo: { bbsTtl: 'Q&A', tmpltId: 'TMPLT_QNA', ansYn: 'Y', stsfdgYn: 'Y', inUse: true, requiredEditPermissions: [] },
    initialComments: [],
    fetchError: null,
  } as never);
  await act(async () => {
    render(
      <Suspense fallback={<div>loading</div>}>
        <BoardDetailClient dataPromise={dataPromise} />
      </Suspense>,
    );
    await dataPromise;
  });
}

describe('BoardDetailClient 지운 글(운영자 열람)', () => {
  beforeEach(() => {
    mocks.searchParams = new Map([['bbsId', 'BBS_01'], ['pstSn', '31']]);
  });

  it('지운 글은 쓰기 단추·부가 동작·댓글·만족도를 감추고 읽기 전용임을 알리며 추천 수는 보인다', async () => {
    await renderDetail({ useYn: 'N', qnaSttsCd: 'RECEIVED' });

    expect(screen.getByRole('note')).toHaveTextContent('삭제된 게시글입니다. 운영자에게만 보이며, 고치거나 추천·댓글·만족도 평가를 남길 수 없습니다.');
    expect(screen.queryByRole('button', { name: '게시글 수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '게시글 삭제' })).toBeNull();
    expect(screen.queryByRole('button', { name: '해결됨으로 표시' })).toBeNull();
    expect(screen.queryByRole('button', { name: '게시글 추천' })).toBeNull();
    expect(screen.queryByRole('button', { name: '게시글 스크랩' })).toBeNull();
    expect(screen.queryByTestId('comments')).toBeNull();
    expect(screen.queryByTestId('satisfaction')).toBeNull();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('지우지 않은 글은 같은 사용자에게 쓰기 단추·부가 동작·두 구획을 그대로 보인다', async () => {
    await renderDetail({ useYn: 'Y', qnaSttsCd: 'RECEIVED' });

    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('button', { name: '게시글 수정' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '게시글 삭제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '해결됨으로 표시' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '게시글 추천' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '게시글 스크랩' })).toBeInTheDocument();
    expect(screen.getByTestId('comments')).toBeInTheDocument();
    expect(screen.getByTestId('satisfaction')).toBeInTheDocument();
  });
});
