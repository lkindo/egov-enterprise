import { act, Suspense, useState } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 게시글 상세 — 같은 화면에서 다른 글로 옮길 때의 만족도 구획.
 *
 * 상세 주소는 `?bbsId=&pstSn=` 이라 머리글의 알림·검색으로 다른 글을 열면 화면이 다시 마운트되지 않고 질의만 바뀐다. 만족도 목록은
 * 앱 전역 조회 기본값(직전 페이지 응답을 자리표시로 둔다)을 따르므로, 구획이 그대로 남으면 새 글의 응답이 올 때까지 이전 글의 평가와
 * 수정·삭제 단추가 새 글의 것처럼 보이고, 쓰던 평가 초안도 새 글에 남는다. 그래서 구획을 글마다 새로 마운트한다.
 * 가짜 구획은 처음 받은 글 번호를 상태로 쥔다 — 새로 마운트되지 않으면 이전 글 번호가 남는다.
 */
const mocks = vi.hoisted(() => ({
  searchParams: new Map<string, string>(),
  user: { id: 'reader', esntlId: 'reader-id', role: 'USER', permissions: [], authorizationVersion: 'v1' } as Record<string, unknown>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => ({ get: (key: string) => mocks.searchParams.get(key) ?? null }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { likePost: vi.fn(), cancelLikePost: vi.fn(), markQuestionSolved: vi.fn() },
}));
vi.mock('@/app/actions/boardActions', () => ({ deleteBoardArticle: vi.fn() }));
vi.mock('@/extensions/generated-post-actions', () => ({ postActions: [] }));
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
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: ({ initialData }: { initialData?: unknown }) => ({ data: initialData, isError: false, refetch: vi.fn() }),
  useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { BoardDetailClient } from '../BoardDetailClient';

const dataFor = (pstSn: number, pstTtl: string) => Promise.resolve({
  article: { pstSn, pstTtl, pstCn: '본문', userId: 'writer-id', likeCnt: 0, inqCnt: 1 },
  masterInfo: { bbsTtl: '테스트 게시판', tmpltId: 'TMPLT_LIST', requiredEditPermissions: [] },
  initialComments: [],
  fetchError: null,
} as never);

describe('게시글 상세 — 다른 글로 옮길 때의 만족도 구획', () => {
  beforeEach(() => {
    mocks.searchParams.clear();
    mocks.searchParams.set('bbsId', 'BBS-1');
    mocks.searchParams.set('pstSn', '31');
  });

  it('같은 화면에서 다른 글로 옮기면 만족도 구획을 새 글로 새로 마운트한다', async () => {
    const first = dataFor(31, '첫 글');
    const tree = (dataPromise: Promise<never>) => (
      <Suspense fallback={<div>loading</div>}>
        <BoardDetailClient dataPromise={dataPromise} />
      </Suspense>
    );
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(tree(first));
      await first;
    });
    expect(await screen.findByTestId('satisfaction')).toHaveTextContent('평가 구획 31');

    const second = dataFor(32, '둘째 글');
    mocks.searchParams.set('pstSn', '32');
    await act(async () => {
      view.rerender(tree(second));
      await second;
    });

    expect(await screen.findByText('둘째 글')).toBeInTheDocument();
    expect(screen.getByTestId('satisfaction')).toHaveTextContent('평가 구획 32');
  });
});
