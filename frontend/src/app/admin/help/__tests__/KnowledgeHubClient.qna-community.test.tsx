import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import KnowledgeHubClient from '../KnowledgeHubClient';

/**
 * [2026-10-01 결정 20] Q&A 탭은 '미해결만'(OPEN) 으로 좁히고, 커뮤니티 탭은 커뮤니티 목록·가입 화면으로 잇는다(그 시험은 커뮤니티 디렉터리).
 * 종전에는 답변 대기 값이 OPEN·QA01 두 가지라 하나의 조건으로 걸 수 없었고, 커뮤니티 탭에서 가입할 길이 없었다.
 */
const mocks = vi.hoisted(() => ({ getArticles: vi.fn(), push: vi.fn(), replace: vi.fn(), tab: 'QNA' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  usePathname: () => '/admin/help/faq',
  useSearchParams: () => new URLSearchParams(`tab=${mocks.tab}`),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['BOARD_READ'] } }) }));
// [2026-10-26 ADR-0043] 허브는 열린 탭 게시판의 사용자용 메타를 읽는다(글쓰기 판정·실제 게시판 이름) — 실제 요청을 보내지 않게 대역을 둔다.
vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: {
    getBoardMeta: async (bbsId: string) => ({ bbsId, bbsTtl: '시험 게시판', inUse: true, requiredEditPermissions: [], prvtPstPlcyCd: 'NONE' }),
  },
}));
vi.mock('@/services/business/knowledge/knowledgeService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/business/knowledge/knowledgeService')>()),
  knowledgeService: { getArticles: mocks.getArticles, getHotArticles: async () => ({ list: [] }), getStats: async () => ({}) },
}));

function renderHub() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(<QueryClientProvider client={client}><KnowledgeHubClient /></QueryClientProvider>);
  return { ...result, client };
}

describe('지식 허브 Q&A·커뮤니티', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.push.mockReset();
    mocks.replace.mockReset();
    mocks.getArticles.mockReset().mockResolvedValue({ list: [], total: 0 });
  });

  it('Q&A 탭의 미해결만은 OPEN 으로 조회하고 1쪽으로 돌아간다, 다시 누르면 조건을 푼다', async () => {
    mocks.tab = 'QNA';
    renderHub();
    const toggle = await screen.findByRole('button', { name: '미해결만' });
    expect(screen.getByTestId('work-list-filter')).toContainElement(toggle);
    expect(screen.getByRole('group', { name: '문서 정렬' })).not.toContainElement(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);
    await waitFor(() => expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ qnaStatus: 'OPEN', page: 1 })));
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(toggle);
    await waitFor(() => expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ qnaStatus: undefined })));
  });

  it('Q&A 가 아닌 탭에는 미해결 조건이 없다', async () => {
    mocks.tab = 'FAQ';
    renderHub();
    await waitFor(() => expect(mocks.getArticles).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '미해결만' })).not.toBeInTheDocument();
  });

  it('Q&A 미해결만 0건 문구·복구 막대·칩·IME 보호 Esc·세션 복원과 탭 전환 초기화를 제공한다', async () => {
    mocks.tab = 'QNA';
    const { client, unmount } = renderHub();
    await waitFor(() => expect(mocks.getArticles).toHaveBeenCalled());

    const input = screen.getByRole('textbox', { name: '지식 검색어' });
    fireEvent.change(input, { target: { value: '결재' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ searchWrd: '결재', page: 1 })));

    fireEvent.click(screen.getByRole('button', { name: '미해결만' }));
    await waitFor(() => expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ qnaStatus: 'OPEN', searchWrd: '결재', page: 1 })));
    const chips = screen.getByTestId('work-list-active-filters');
    expect(within(chips).getByText('제목: 결재')).toBeInTheDocument();
    expect(within(chips).getByText('상태: 미해결만')).toBeInTheDocument();

    // 검색어만 해제하면 미해결만 0건 문구가 노출된다.
    fireEvent.click(within(await screen.findByTestId('empty-recovery-bar')).getByRole('button', { name: '검색어 없이 찾기' }));
    expect(await screen.findByText('미해결 질문이 없습니다.')).toBeInTheDocument();
    expect(within(screen.getByTestId('empty-recovery-bar')).getByRole('button', { name: '해결된 글 포함해서 보기' })).toBeInTheDocument();

    // 캐시된 0건 데이터가 남은 상태에서 같은 키 재조회가 실패하면 !isArticlesError 가드가 복구 막대를 숨긴다.
    // activityData 가 같은 prefix(['knowledge-articles'])를 쓰므로 활성 목록 키를 정확히 지정해 한 번의 실패를 다른 조회가 소비하지 않게 한다.
    const activeListKey = ['knowledge-articles', 'QNA', '', 'latest', 1, 'OPEN'] as const;
    mocks.getArticles.mockRejectedValueOnce(new Error('재조회 실패'));
    await act(async () => { await client.refetchQueries({ queryKey: activeListKey, exact: true }); });
    expect(await screen.findByText('지식 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    // 재조회 복구 후 재마운트 시 같은 탭의 조건(미해결만)을 복원한다.
    mocks.getArticles.mockResolvedValue({ list: [], total: 0 });
    await act(async () => { await client.refetchQueries({ queryKey: activeListKey, exact: true }); });
    await screen.findByTestId('empty-recovery-bar');
    unmount();

    renderHub();
    expect(await screen.findByRole('button', { name: '미해결만' })).toHaveAttribute('aria-pressed', 'true');

    // IME 조합 중 Esc 무시, 일반 Esc 초기화
    const restoredInput = screen.getByRole('textbox', { name: '지식 검색어' });
    fireEvent.keyDown(restoredInput, { key: 'Escape', isComposing: true });
    expect(screen.getByRole('button', { name: '미해결만' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(restoredInput, { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('button', { name: '미해결만' })).toHaveAttribute('aria-pressed', 'false'));

    // 다른 탭 전환 시 세션 조건을 초기화한다.
    fireEvent.click(screen.getByRole('button', { name: '미해결만' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '미해결만' })).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(screen.getByRole('tab', { name: /위키/ }));
    expect(mocks.replace).toHaveBeenCalledWith('/admin/help/faq?tab=WIKI', { scroll: false });
    expect(JSON.parse(window.sessionStorage.getItem('egov.list-session.v1:knowledge-hub') ?? '{}')).toMatchObject({
      category: 'WIKI',
      searchQuery: '',
      sortBy: 'latest',
      unsolvedOnly: 0,
      page: 1,
    });
  });

  it('다른 탭의 세션 조건이 남아 있어도 새 탭으로 진입하면 검색어·정렬·미해결·쪽을 기본값으로 조회하고, 현재 탭을 다시 눌러도 조건을 유지한다', async () => {
    window.sessionStorage.setItem('egov.list-session.v1:knowledge-hub', JSON.stringify({
      category: 'QNA',
      searchQuery: '결재',
      sortBy: 'views',
      unsolvedOnly: 1,
      page: 3,
    }));
    mocks.tab = 'WIKI';
    renderHub();

    await waitFor(() => expect(mocks.getArticles).toHaveBeenCalled());
    for (const call of mocks.getArticles.mock.calls) {
      expect(call[0]).toMatchObject({
        category: 'WIKI',
        searchWrd: undefined,
        orderBy: 'date',
        qnaStatus: undefined,
        page: 1,
      });
    }

    const input = screen.getByRole('textbox', { name: '지식 검색어' });
    fireEvent.change(input, { target: { value: '가이드' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ searchWrd: '가이드', page: 1 })));

    fireEvent.click(screen.getByRole('tab', { name: /위키/ }));
    expect(input).toHaveValue('가이드');
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  // 커뮤니티 탭의 '커뮤니티 목록·가입' 은 커뮤니티 기여의 머리 동작이라 그 시험은 커뮤니티 디렉터리에 있다(허브 분해 H2,
  //   components/business/community/__tests__/KnowledgeCommunityActions.test.tsx).
});
