import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import KnowledgeHubClient from '../KnowledgeHubClient';

const mocks = vi.hoisted(() => ({ getArticles: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/admin/help/faq', useSearchParams: () => new URLSearchParams('tab=FAQ') }));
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

describe('knowledge list server pagination', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.getArticles.mockReset().mockImplementation(async ({ page, orderBy }) => ({
      list: [{ pstSn: (page - 1) * 20 + 1, bbsId: 'BBSMSTR_AAAAAAAAAAAA', pstTtl: `${orderBy}-페이지-${page}`, inqCnt: 1 }], total: 41,
    }));
  });
  it('문서가 21건에서 20건으로 줄면 목록의 첫 쪽을 갱신한다', async () => {
    const item = { pstSn: 1, bbsId: 'BBSMSTR_AAAAAAAAAAAA', pstTtl: '이전 문서', inqCnt: 1 };
    mocks.getArticles
      .mockResolvedValueOnce({ list: [item], total: 21 })
      .mockResolvedValueOnce({ list: [], total: 20 })
      .mockResolvedValue({ list: [{ ...item, pstTtl: '남은 문서' }], total: 20 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    render(<QueryClientProvider client={client}><KnowledgeHubClient defaultTab="FAQ" /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '2' }));
    expect(await screen.findByRole('button', { name: '남은 문서 상세 보기' })).toBeInTheDocument();
    expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, size: 20, orderBy: 'date' }));
    expect(screen.queryByRole('button', { name: '2' })).not.toBeInTheDocument();
  });

  it('can reach later records and resets to page one for server-wide sorting and search', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><KnowledgeHubClient defaultTab="FAQ" /></QueryClientProvider>);
    // 최근 활동도 같은 첫 쪽을 보이므로 목록 항목 버튼으로 찾는다.
    await screen.findByRole('button', { name: 'date-페이지-1 상세 보기' });
    // [DIP B5 F10] 최근 활동은 기본 목록과 같은 조회다 — 첫 화면은 게시판을 한 번만 부른다.
    expect(mocks.getArticles).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await screen.findByText('date-페이지-2');
    expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, size: 20, orderBy: 'date' }));
    const input = screen.getByRole('textbox', { name: '지식 검색어' });
    fireEvent.change(input, { target: { value: '검색어' } });
    fireEvent.click(screen.getByRole('button', { name: '조회수순' }));
    await screen.findByText('views-페이지-1');
    expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, orderBy: 'views', searchWrd: undefined }));
    expect(input).toHaveValue('검색어');
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    await screen.findByText('views-페이지-3');
    fireEvent.click(screen.getByRole('button', { name: '조회수순', pressed: true }));
    expect(screen.getByText('views-페이지-3')).toBeVisible();
    // [DIP C9] 검색어는 조회 버튼이나 Enter 로 적용한다.
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, searchWrd: '검색어', orderBy: 'views' })));
    fireEvent.click(screen.getByRole('button', { name: '초기화' }));
    await screen.findByRole('button', { name: 'views-페이지-1 상세 보기' });
    expect(screen.queryByText('views-페이지-3')).not.toBeInTheDocument();
  });

  it('뒤쪽에서 조회수순으로 바꿨다가 최신순으로 돌아와도 첫 쪽을 보인다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><KnowledgeHubClient defaultTab="FAQ" /></QueryClientProvider>);
    await screen.findByRole('button', { name: 'date-페이지-1 상세 보기' });
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await screen.findByText('date-페이지-2');
    fireEvent.click(screen.getByRole('button', { name: '조회수순' }));
    await screen.findByText('views-페이지-1');
    fireEvent.click(screen.getByRole('button', { name: '최신순' }));
    await screen.findByRole('button', { name: 'date-페이지-1 상세 보기' });
    expect(screen.queryByText('date-페이지-2')).not.toBeInTheDocument();
  });

  it('🚨 검색 안내가 실제 범위(제목)를 말한다 — 서버는 제목만 찾는다 (DIP V9)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><KnowledgeHubClient defaultTab="FAQ" /></QueryClientProvider>);
    const input = await screen.findByRole('textbox', { name: '지식 검색어' });

    expect(input).toHaveAttribute('placeholder', '제목 검색...');
    fireEvent.change(input, { target: { value: '연차' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(mocks.getArticles).toHaveBeenLastCalledWith(expect.objectContaining({ searchCnd: '0', searchWrd: '연차' })));
  });

  it('검색어는 입력만으로 조회하지 않는다 (DIP C9)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><KnowledgeHubClient defaultTab="FAQ" /></QueryClientProvider>);
    const input = await screen.findByRole('textbox', { name: '지식 검색어' });
    await waitFor(() => expect(mocks.getArticles).toHaveBeenCalled());
    const calls = mocks.getArticles.mock.calls.length;

    fireEvent.change(input, { target: { value: '입력 중' } });
    await new Promise((resolve) => setTimeout(resolve, 350));

    expect(mocks.getArticles).toHaveBeenCalledTimes(calls);
  });
});
