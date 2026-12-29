import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import CommunityBoardClient from '../CommunityBoardClient';

/**
 * 게시글 모아보기(`/admin/community/board`) 동등성 그물(Phase 2 커뮤니티 후속 C0).
 *
 * 이 화면을 게시판 기능 소유로 옮기고 조회 시점을 조회/Enter(G2)로 바꾸는 동안 사용자에게 보이는 행동이 같아야 한다.
 * 게시판 전환·행·새 게시글 목적지·`?bbsId=` 진입·조회 실패를 고정한다. 바뀌는 것은 검색어 조회 시점 한 가지다.
 */
const BOARD_OPTIONS = [
  { value: 'BBSMSTR_AAAAAAAAAAAA', label: '공지사항' },
  { value: 'BBSMSTR_CCCCCCCCCCCC', label: '업무게시판' },
];

const mocks = vi.hoisted(() => ({
  params: new Map<string, string>(),
  push: vi.fn(),
  getPosts: vi.fn(),
  boardOptions: {
    options: [] as { value: string; label: string }[],
    isLoading: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/community/board',
  useSearchParams: () => ({ get: (key: string) => mocks.params.get(key) ?? null, toString: () => '' }),
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => <nav aria-label="현재 위치" /> }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({ boardUserService: { getPosts: mocks.getPosts } }));
vi.mock('@/hooks/api/use-board-options', () => ({
  useBoardOptions: () => mocks.boardOptions,
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'admin', permissions: ['BOARD_READ', 'BOARD_CREATE'], authorizationVersion: 'v1' } }),
}));

// 작성일시는 API 가 보내는 형식(날짜와 시각 사이 `T`, 소수 초)으로 둔다.
const post = (pstSn: number, title: string) => ({ pstSn, bbsId: 'BBSMSTR_AAAAAAAAAAAA', pstTtl: title, userNm: '홍길동', crtDt: '2026-10-01T09:00:00.123456', inqCnt: 3, commentCnt: 1 });

function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><CommunityBoardClient /></QueryClientProvider>);
}

const lastQuery = () => mocks.getPosts.mock.calls.at(-1);

describe('게시글 모아보기 동등성', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    mocks.params.clear();
    mocks.push.mockReset();
    mocks.getPosts.mockReset();
    mocks.getPosts.mockResolvedValue({ list: [post(7, '첫 공지')], total: 25 });
    mocks.boardOptions.options = BOARD_OPTIONS;
    mocks.boardOptions.isLoading = false;
    mocks.boardOptions.error = null;
    mocks.boardOptions.refetch.mockReset();
  });

  // [2026-10-23 ADR-0040 결정 11] 선택지가 서버에서 오므로 비거나 실패할 수 있다. 시드 폴백으로 덮지 않고 사실대로 알린다.
  it('이용할 수 있는 게시판이 없으면 그렇게 알린다', async () => {
    mocks.boardOptions.options = [];
    renderScreen();
    expect(await screen.findByText('지금 이용할 수 있는 게시판이 없습니다.')).toBeInTheDocument();
  });

  it('선택지를 불러오지 못하면 알리고 다시 불러올 수 있다', async () => {
    mocks.boardOptions.options = [];
    mocks.boardOptions.error = new Error('503');
    renderScreen();
    expect(await screen.findByText('게시판 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('지금 이용할 수 있는 게시판이 없습니다.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(mocks.boardOptions.refetch).toHaveBeenCalled();
  });

  it('선택지가 있으면 빈 상태 안내를 보이지 않는다', async () => {
    renderScreen();
    await screen.findByText('첫 공지');
    expect(screen.queryByText('지금 이용할 수 있는 게시판이 없습니다.')).toBeNull();
  });

  it('주소 없이 들어오면 공지사항 1페이지를 조회한다', async () => {
    renderScreen();
    expect(await screen.findByText('첫 공지')).toBeInTheDocument();
    expect(mocks.getPosts).toHaveBeenCalledWith('BBSMSTR_AAAAAAAAAAAA', expect.objectContaining({ page: 1, size: 10 }));
  });

  it('?bbsId= 로 들어오면 그 게시판으로 시작한다', async () => {
    mocks.params.set('bbsId', 'BBSMSTR_CCCCCCCCCCCC');
    renderScreen();
    await screen.findByText('첫 공지');
    expect(mocks.getPosts.mock.calls.every(([bbsId]) => bbsId === 'BBSMSTR_CCCCCCCCCCCC')).toBe(true);
    expect((screen.getByLabelText('게시판 선택') as HTMLSelectElement).value).toBe('BBSMSTR_CCCCCCCCCCCC');
  });

  // [2026-11-08 URL 상태 소급 확인] 주소의 게시판 ID 가 형식이 아니면 쓰지 않는다 — `&` 를 넣어 이동할 화면에 다른 쿼리 키를 끼우지 못한다.
  it('형식이 아닌 ?bbsId= 는 기본 게시판으로 시작하고, 새 게시글 주소에도 다른 키를 싣지 않는다', async () => {
    mocks.params.set('bbsId', 'BBSMSTR_CCCCCCCCCCCC&tab=arbitrary');
    renderScreen();
    await screen.findByText('첫 공지');
    expect(mocks.getPosts.mock.calls.every(([bbsId]) => bbsId === 'BBSMSTR_AAAAAAAAAAAA')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /새 게시글/ }));
    expect(mocks.push).toHaveBeenCalledWith('/admin/community/boards/insert-board-article?bbsId=BBSMSTR_AAAAAAAAAAAA');
  });

  // 쪽 번호를 전체 쪽 수만큼 그리면 글이 50만 건인 게시판에서 단추가 5만 개가 된다.
  it('글이 아주 많아도 쪽 번호는 현재 쪽 둘레와 처음·끝만 그린다', async () => {
    mocks.getPosts.mockResolvedValue({ list: [post(7, '첫 공지')], total: 500_000 });
    renderScreen();
    await screen.findByText('첫 공지');
    const pageLinks = () => within(screen.getByRole('navigation', { name: '페이지 탐색' })).getAllByRole('button');
    // 이전·다음(아이콘과 함께 그린다)을 뺀 쪽 번호: 1~5 + 마지막(50000)
    const pageNumbers = () => pageLinks().map((link) => link.textContent ?? '').filter((text) => /^\d+$/.test(text));
    expect(pageNumbers()).toEqual(['1', '2', '3', '4', '5', '50000']);
    expect(pageLinks()).toHaveLength(8);

    fireEvent.click(screen.getByRole('button', { name: '50000' }));
    await waitFor(() => expect(lastQuery()?.[1]).toEqual(expect.objectContaining({ page: 50_000 })));
    // 새 쪽을 받는 동안에는 총 건수를 몰라 쪽 번호가 없다 — 받은 뒤에 본다.
    expect(await screen.findByRole('button', { name: '50000' })).toHaveAttribute('aria-current', 'page');
    expect(pageNumbers()).toEqual(['1', '49996', '49997', '49998', '49999', '50000']);
  });

  it('한 쪽에 다 들어가면 쪽 번호를 그리지 않는다', async () => {
    mocks.getPosts.mockResolvedValue({ list: [post(7, '첫 공지')], total: 10 });
    renderScreen();
    await screen.findByText('첫 공지');
    expect(screen.queryByRole('navigation', { name: '페이지 탐색' })).toBeNull();
  });

  // 한 쪽뿐이면 쪽 번호를 그리지 않으므로, 보던 쪽이 없어졌는데 그 쪽에 남으면 돌아갈 단추가 없다.
  it('2쪽을 보는 동안 글이 지워져 한 쪽으로 줄면 1쪽으로 옮긴다', async () => {
    const pages = (total: number, second: ReturnType<typeof post>[]) => (
      async (_bbsId: string, params: { page: number }) => (
        params.page === 1 ? { list: [post(7, '첫 공지')], total } : { list: second, total })
    );
    mocks.getPosts.mockImplementation(pages(11, [post(8, '두 번째 쪽 글')]));
    renderScreen();
    await screen.findByText('첫 공지');
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await screen.findByText('두 번째 쪽 글');

    mocks.getPosts.mockImplementation(pages(10, []));
    fireEvent.click(screen.getByRole('button', { name: '목록 새로고침' }));

    expect(await screen.findByText('첫 공지')).toBeInTheDocument();
    await waitFor(() => expect(lastQuery()?.[1]).toEqual(expect.objectContaining({ page: 1 })));
    expect(screen.queryByText('표시할 게시글이 없습니다')).toBeNull();
  });

  it('게시판을 바꾸면 그 게시판의 1페이지를 조회한다', async () => {
    renderScreen();
    await screen.findByText('첫 공지');
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(lastQuery()?.[1]).toEqual(expect.objectContaining({ page: 2 })));
    fireEvent.change(screen.getByLabelText('게시판 선택'), { target: { value: 'BBSMSTR_CCCCCCCCCCCC' } });
    await waitFor(() => expect(lastQuery()).toEqual(['BBSMSTR_CCCCCCCCCCCC', expect.objectContaining({ page: 1 })]));
  });

  // 앱 전역 조회 기본값은 키가 바뀌는 동안 직전 페이지 응답을 자리표시로 준다 — 실제 기본값으로 그려, 다른 게시판의 글이
  //   새 게시판의 응답이 올 때까지 새 게시판의 것처럼 남지 않는지 본다.
  it('게시판을 바꾸면 응답을 기다리는 동안 이전 게시판의 글을 새 게시판의 것처럼 보이지 않는다', async () => {
    let resolveWork!: (value: { list: ReturnType<typeof post>[]; total: number }) => void;
    mocks.getPosts.mockImplementation((bbsId: string) => (
      bbsId === 'BBSMSTR_CCCCCCCCCCCC'
        ? new Promise((resolve) => { resolveWork = resolve; })
        : Promise.resolve({ list: [post(7, '첫 공지')], total: 25 })
    ));
    const client = createAppQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
    render(<QueryClientProvider client={client}><CommunityBoardClient /></QueryClientProvider>);
    await screen.findByText('첫 공지');

    fireEvent.change(screen.getByLabelText('게시판 선택'), { target: { value: 'BBSMSTR_CCCCCCCCCCCC' } });
    await waitFor(() => expect(lastQuery()?.[0]).toBe('BBSMSTR_CCCCCCCCCCCC'));
    expect(screen.queryByText('첫 공지')).toBeNull();

    resolveWork({ list: [{ ...post(9, '업무 글'), bbsId: 'BBSMSTR_CCCCCCCCCCCC' }], total: 1 });
    expect(await screen.findByText('업무 글')).toBeInTheDocument();
    expect(screen.queryByText('첫 공지')).toBeNull();
  });

  it('작성일시는 날짜만 보인다', async () => {
    renderScreen();
    await screen.findByText('첫 공지');
    expect(screen.getByText('2026-10-01')).toBeInTheDocument();
    expect(screen.queryByText(/T09:00/)).toBeNull();
  });

  it('행을 누르면 그 게시글 상세로 간다', async () => {
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: '첫 공지 게시글 보기' }));
    expect(mocks.push).toHaveBeenCalledWith('/admin/community/boards/detail?bbsId=BBSMSTR_AAAAAAAAAAAA&pstSn=7');
  });

  it('새 게시글은 고른 게시판의 작성 화면으로 간다', async () => {
    renderScreen();
    await screen.findByText('첫 공지');
    fireEvent.change(screen.getByLabelText('게시판 선택'), { target: { value: 'BBSMSTR_CCCCCCCCCCCC' } });
    fireEvent.click(screen.getByRole('button', { name: /새 게시글/ }));
    expect(mocks.push).toHaveBeenCalledWith('/admin/community/boards/insert-board-article?bbsId=BBSMSTR_CCCCCCCCCCCC');
  });

  it('조회 실패는 0건이 아니라 오류와 다시 시도로 보인다', async () => {
    mocks.getPosts.mockRejectedValue(new Error('서버 오류'));
    renderScreen();
    expect(await screen.findByRole('alert')).toHaveTextContent('게시글을 불러오지 못했습니다');
    expect(screen.queryByText('표시할 게시글이 없습니다')).toBeNull();
    const calls = mocks.getPosts.mock.calls.length;
    mocks.getPosts.mockResolvedValue({ list: [post(8, '다시 불러온 글')], total: 1 });
    fireEvent.click(screen.getByRole('button', { name: /다시 시도/ }));
    expect(await screen.findByText('다시 불러온 글')).toBeInTheDocument();
    expect(mocks.getPosts.mock.calls.length).toBeGreaterThan(calls);
  });

  it('서버 사유 없는 전송 오류는 원문 대신 과업 문구로 말하고, 총 건수를 0건이 아니라 확인할 수 없다고 말한다', async () => {
    mocks.getPosts.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    renderScreen();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('네트워크 또는 서버 오류로 목록 조회에 실패했습니다.');
    expect(alert).not.toHaveTextContent('Network Error');
    expect(screen.getByText('게시글 수를 확인할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/^총/)).toBeNull();
  });

  it('첫 응답 전에는 총 건수를 0건으로 보이지 않는다', async () => {
    let resolvePosts!: (value: unknown) => void;
    mocks.getPosts.mockReturnValue(new Promise((resolve) => { resolvePosts = resolve; }));
    renderScreen();
    await waitFor(() => expect(mocks.getPosts).toHaveBeenCalled());
    expect(screen.queryByText(/^총/)).toBeNull();
    expect(screen.queryByText('게시글 수를 확인할 수 없습니다.')).toBeNull();

    resolvePosts({ list: [post(7, '첫 공지')], total: 25 });
    expect(await screen.findByText('첫 공지')).toBeInTheDocument();
    expect(screen.getByText(/^총/)).toHaveTextContent('총 25건');
  });

  // 이행 뒤 바뀐 유일한 행동: 조회 시점은 조회 또는 Enter 다(카탈로그 G2). 종전에는 입력을 디바운스해 바로 조회했다.
  it('검색어로 그 게시판의 1페이지를 조회한다', async () => {
    renderScreen();
    await screen.findByText('첫 공지');
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(lastQuery()?.[1]).toEqual(expect.objectContaining({ page: 2 })));
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '예산' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(lastQuery()).toEqual(['BBSMSTR_AAAAAAAAAAAA', expect.objectContaining({ page: 1, searchWrd: '예산' })]));
  });

  it('입력만으로는 조회하지 않는다', async () => {
    renderScreen();
    await screen.findByText('첫 공지');
    const calls = mocks.getPosts.mock.calls.length;
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '예산' } });
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(mocks.getPosts.mock.calls.length).toBe(calls);
    expect(mocks.getPosts.mock.calls.some(([, params]) => params.searchWrd === '예산')).toBe(false);
  });

  it('검색 결과가 없으면 데이터 없음이 아니라 검색 결과 없음으로 말한다', async () => {
    mocks.getPosts.mockResolvedValue({ list: [], total: 0 });
    renderScreen();
    expect(await screen.findByText('선택한 게시판에 등록된 게시글이 없습니다.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '예산' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    expect(await screen.findByText('"예산"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
  });

  it('검색 기준(내용·작성자)·정렬·상단 고정만 토글·페이지당 건수를 전달하고 0건 시 복구 막대를 표시한다', async () => {
    mocks.getPosts.mockResolvedValue({ list: [], total: 0 });
    renderScreen();
    await screen.findByText('선택한 게시판에 등록된 게시글이 없습니다.');

    fireEvent.change(screen.getByLabelText('검색 기준'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '안내' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastQuery()).toEqual([
      'BBSMSTR_AAAAAAAAAAAA',
      expect.objectContaining({ searchCnd: '1', searchWrd: '안내', orderBy: 'date', page: 1, size: 10 }),
    ]));
    expect(await screen.findByTestId('empty-recovery-bar')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '상단 고정만' }));
    await waitFor(() => expect(lastQuery()).toEqual([
      'BBSMSTR_AAAAAAAAAAAA',
      expect.objectContaining({ pinned: true, searchCnd: '1', searchWrd: '안내', page: 1 }),
    ]));

    fireEvent.click(screen.getByRole('button', { name: '조회수순' }));
    await waitFor(() => expect(lastQuery()).toEqual([
      'BBSMSTR_AAAAAAAAAAAA',
      expect.objectContaining({ orderBy: 'views', pinned: true, page: 1 }),
    ]));

    fireEvent.change(screen.getByLabelText('페이지당 항목 수'), { target: { value: '20' } });
    await waitFor(() => expect(lastQuery()).toEqual([
      'BBSMSTR_AAAAAAAAAAAA',
      expect.objectContaining({ size: 20, page: 1 }),
    ]));
  });

  it('검색 조건을 세션에서 복원한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:community-board-all',
      JSON.stringify({ bbsId: 'BBSMSTR_CCCCCCCCCCCC', searchWrd: '복원어', searchCnd: '2', orderBy: 'comments', pinned: 'pinned', page: 2, size: 20 }),
    );
    renderScreen();
    await waitFor(() => expect(lastQuery()).toEqual([
      'BBSMSTR_CCCCCCCCCCCC',
      { page: 2, size: 20, searchWrd: '복원어', searchCnd: '2', orderBy: 'comments', pinned: true },
    ]));
  });

  it('상단 고정·비밀글·예약 상태 배지를 목록 행에 표시한다', async () => {
    mocks.getPosts.mockResolvedValue({
      list: [{
        ...post(11, '상태 글'),
        pinned: true,
        scrtYn: 'Y',
        postingStatus: 'SCHEDULED',
        pstBgngYmd: '20261231',
      }],
      total: 1,
    });
    renderScreen();
    expect(await screen.findByText('상태 글')).toBeInTheDocument();
    expect(screen.getByText('상단 고정')).toBeInTheDocument();
    expect(screen.getByText('비밀글')).toBeInTheDocument();
    expect(screen.getByText('예약')).toBeInTheDocument();
  });

  it('같은 경로에서 ?bbsId= 가 바뀌면 새 게시판 1쪽으로 전환하고, 제거되면 기본값으로 돌아간다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><CommunityBoardClient /></QueryClientProvider>);
    await screen.findByText('첫 공지');
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(lastQuery()).toEqual(['BBSMSTR_AAAAAAAAAAAA', expect.objectContaining({ page: 2 })]));

    mocks.params.set('bbsId', 'BBSMSTR_CCCCCCCCCCCC');
    view.rerender(<QueryClientProvider client={client}><CommunityBoardClient /></QueryClientProvider>);

    await waitFor(() => expect(lastQuery()).toEqual(['BBSMSTR_CCCCCCCCCCCC', expect.objectContaining({ page: 1 })]));
    expect(mocks.getPosts.mock.calls.some(([id, params]) => id === 'BBSMSTR_CCCCCCCCCCCC' && params.page === 2)).toBe(false);
    expect((screen.getByLabelText('게시판 선택') as HTMLSelectElement).value).toBe('BBSMSTR_CCCCCCCCCCCC');

    mocks.params.delete('bbsId');
    view.rerender(<QueryClientProvider client={client}><CommunityBoardClient /></QueryClientProvider>);
    await waitFor(() => expect(lastQuery()).toEqual(['BBSMSTR_AAAAAAAAAAAA', expect.objectContaining({ page: 1 })]));
  });
});
