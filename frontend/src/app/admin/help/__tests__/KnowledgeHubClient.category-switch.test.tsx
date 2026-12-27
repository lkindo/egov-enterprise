import { render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import KnowledgeHubClient from '../KnowledgeHubClient';

/**
 * 지식 허브 — 분류(위키·FAQ·질의응답)를 바꾸는 동안의 목록과 최근 활동.
 *
 * 앱 전역 조회 기본값은 키가 바뀌는 동안 직전 페이지 응답을 자리표시로 준다. 분류마다 다른 게시판을 읽으므로, 그 기본값이 그대로 걸리면
 * 새 분류의 응답이 올 때까지 이전 분류의 문서가 목록과 최근 활동에 새 분류의 것처럼 보인다. 실제 기본값(createAppQueryClient)으로 그린다.
 * 분류는 주소의 tab 에서 나온다 — 가짜 주소를 바꿔 다시 그린다.
 */
const mocks = vi.hoisted(() => ({ query: 'tab=FAQ', getArticles: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/admin/help/faq',
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['BOARD_READ'] } }) }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: {
    getBoardMeta: async (bbsId: string) => ({ bbsId, bbsTtl: '시험 게시판', inUse: true, requiredEditPermissions: [], prvtPstPlcyCd: 'NONE' }),
  },
}));
vi.mock('@/services/business/knowledge/knowledgeService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/business/knowledge/knowledgeService')>()),
  knowledgeService: { getArticles: mocks.getArticles, getHotArticles: async () => ({ list: [] }), getStats: async () => ({}) },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const articlesOf = (pstSn: number, pstTtl: string) => ({ list: [{ pstSn, bbsId: 'BBSMSTR_AAAAAAAAAAAA', pstTtl, inqCnt: 1 }], total: 1 });

function renderHub() {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <KnowledgeHubClient defaultTab="FAQ" />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { rerenderHub: () => view.rerender(tree()) };
}

describe('지식 허브 — 분류를 바꾸는 동안의 목록과 최근 활동', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.query = 'tab=FAQ';
  });

  it('분류를 바꾸면 응답을 기다리는 동안 이전 분류의 문서를 목록과 최근 활동에 남기지 않는다', async () => {
    const wiki = deferred<ReturnType<typeof articlesOf>>();
    mocks.getArticles.mockImplementation(({ category }: { category: string }) => (
      category === 'FAQ' ? Promise.resolve(articlesOf(1, 'FAQ 분류 문서')) : wiki.promise
    ));
    const { rerenderHub } = renderHub();
    // 목록 행(상세 보기 단추)과 최근 활동이 같은 첫 쪽을 보인다 — 두 영역을 따로 본다.
    expect(await screen.findByRole('button', { name: 'FAQ 분류 문서 상세 보기' })).toBeInTheDocument();
    expect(screen.getAllByText('FAQ 분류 문서')).toHaveLength(2);

    mocks.query = 'tab=WIKI';
    rerenderHub();

    await waitFor(() => expect(mocks.getArticles).toHaveBeenCalledWith(expect.objectContaining({ category: 'WIKI' })));
    expect(screen.queryAllByText('FAQ 분류 문서')).toHaveLength(0);

    wiki.resolve(articlesOf(2, '위키 분류 문서'));
    expect(await screen.findByRole('button', { name: '위키 분류 문서 상세 보기' })).toBeInTheDocument();
    expect(screen.getAllByText('위키 분류 문서')).toHaveLength(2);
    expect(screen.queryAllByText('FAQ 분류 문서')).toHaveLength(0);
  });
});
