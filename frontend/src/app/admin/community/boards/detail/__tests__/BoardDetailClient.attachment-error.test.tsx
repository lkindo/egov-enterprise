import { act, Suspense } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/*
  첨부파일 목록은 게시글 상세의 보조 조회다. 앱 QueryClient 는 데이터 없는 첫 조회의 5xx 를 오류 경계로 올리는데, 이 조회의 실패는
  첨부파일 구역의 경고와 '다시 시도'가 알린다 — 본문은 서버가 이미 그렸으므로 상세 전체를 오류 화면으로 바꾸지 않는다.
  다른 상세 시험은 react-query 를 모의해 이 경로를 볼 수 없어 실제 QueryClient 로 따로 본다.
*/
const mocks = vi.hoisted(() => ({
  getFileList: vi.fn(),
  searchParams: new Map<string, string>(),
  user: { id: 'writer', esntlId: 'owner-id', role: 'USER', permissions: ['BOARD_UPDATE', 'BOARD_DELETE'], authorizationVersion: 'v1' },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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
vi.mock('@/services/foundation/file/FileService', () => ({
  fileService: { getFileList: mocks.getFileList, downloadFile: vi.fn() },
}));
vi.mock('@/components/features/comment/CommentSection', () => ({ default: () => <div data-testid="comments" /> }));
vi.mock('@/components/features/satisfaction/SatisfactionSection', () => ({ default: () => <div data-testid="satisfaction" /> }));

import { BoardDetailClient } from '../BoardDetailClient';

const BBS_ID = 'BBSMSTR_AAAAAAAAAAAA';

async function renderDetail() {
  const dataPromise = Promise.resolve({
    article: { pstSn: 31, pstTtl: '첨부가 있는 글', pstCn: '본문', userId: 'owner-id', likeCnt: 0, inqCnt: 1, atchFileSn: 7 },
    masterInfo: { bbsTtl: '공지사항', tmpltId: 'TMPLT_LIST', requiredEditPermissions: [] },
    initialComments: [],
    fetchError: null,
  } as never);
  await act(async () => {
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <Suspense fallback={<div>loading</div>}>
          <BoardDetailClient dataPromise={dataPromise} />
        </Suspense>
      </QueryClientProvider>,
    );
    await dataPromise;
  });
}

describe('BoardDetailClient 첨부파일 목록 조회 실패', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams.clear();
    mocks.searchParams.set('bbsId', BBS_ID);
    mocks.searchParams.set('pstSn', '31');
  });

  it('🚨 첫 조회가 5xx 로 실패해도 상세를 오류 경계로 바꾸지 않고 첨부파일 구역에서 알린다', async () => {
    mocks.getFileList.mockRejectedValue(Object.assign(new Error('HTTP 503'), { response: { status: 503 } }));
    await renderDetail();

    const alert = await screen.findByRole('alert', undefined, { timeout: 5000 });
    expect(alert).toHaveTextContent('첨부파일 목록을 불러오지 못했습니다.');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '본문' })).toBeInTheDocument();
    // 5xx 는 한 번 다시 시도한 뒤 실패로 본다(앱 재시도 규칙).
    expect(mocks.getFileList).toHaveBeenCalledTimes(2);
  });
});

describe('BoardDetailClient 첨부파일 목록 첫 응답 전', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams.clear();
    mocks.searchParams.set('bbsId', BBS_ID);
    mocks.searchParams.set('pstSn', '31');
  });

  it('첫 응답 전에는 첨부파일이 없다고 단정하지 않고 불러오는 중이라고 말한다', async () => {
    let resolveFiles!: (files: unknown[]) => void;
    mocks.getFileList.mockReturnValue(new Promise((resolve) => { resolveFiles = resolve; }));
    await renderDetail();

    expect(screen.getByText('첨부파일 목록을 불러오는 중입니다.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('등록된 첨부파일이 없습니다.')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '본문' })).toBeInTheDocument();

    await act(async () => resolveFiles([]));
    expect(await screen.findByText('등록된 첨부파일이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('첨부파일 목록을 불러오는 중입니다.')).not.toBeInTheDocument();
  });
});
