import React, { act, Suspense } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * [2026-09-27 DIP B5 F9] 게시판 목록의 빈 상태 — 기간만 고른 0건은 '게시글이 아직 없습니다' 가 아니라
 * '선택한 기간에 해당하는 게시글이 없습니다' 다(G15). (준비물은 추천 pending 계약과 같다.)
 */
const mocks = vi.hoisted(() => ({
  params: new Map<string, string>([['bbsId', 'BBS-1']]),
  cancelQueries: vi.fn(),
  getQueryData: vi.fn(),
  invalidateQueries: vi.fn(),
  likeArticle: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  setQueryData: vi.fn(),
  toast: vi.fn(),
  permissions: ['BOARD_CREATE', 'NOTICE_EDIT', 'FAQ_EDIT'],
  boardList: {} as { data: unknown; isLoading: boolean; isError: boolean; error: unknown; refetch: () => void },
}));

const loadedEmptyList = () => ({
  data: { list: [], total: 0, totalPage: 0 },
  isLoading: false,
  isError: false,
  error: null,
  refetch: vi.fn(),
});

vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => mocks.params.get(key) ?? null, toString: () => new URLSearchParams([...mocks.params]).toString() }),
  usePathname: () => '/admin/community/boards/select-board-list',
  useRouter: () => ({ push: mocks.push, replace: mocks.replace, refresh: mocks.refresh }),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'USER', permissions: mocks.permissions, authorizationVersion: 'v1' } }) }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({ boardUserService: { likePost: mocks.likeArticle } }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => <nav /> }));
const useBoardListMock = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/api/use-board-list', () => ({
  useBoardList: (...args: unknown[]) => useBoardListMock(...args),
}));
vi.mock('../components/BoardListFilters', () => ({
  BoardListFilters: ({
    onReset,
    leading,
    setSearchWrd,
    setSearchCnd,
    setStartDate,
  }: {
    onReset: () => void;
    leading?: React.ReactNode;
    setSearchWrd?: (val: string) => void;
    setSearchCnd?: (val: string) => void;
    setStartDate?: (date?: Date) => void;
  }) => (
    <div>
      {leading}
      <button type="button" onClick={() => setStartDate?.(new Date(2026, 9, 5))}>기간 초안 입력</button>
      <button type="button" onClick={() => { setSearchCnd?.('2'); setSearchWrd?.('미제출 작성자'); }}>검색어 초안 입력</button>
      <button onClick={onReset}>조건 지우기</button>
    </div>
  ),
}));
vi.mock('../components/BoardPagination', () => ({ BoardPagination: () => <div /> }));
vi.mock('../components/BoardTemplates', () => {
  const Template = ({ list, handleLike, pendingLikePstSn }: any) => {
    const item = list[0];
    const anyPending = typeof pendingLikePstSn === 'number';
    const active = pendingLikePstSn === item.pstSn;
    return (
      <button
        type="button"
        disabled={anyPending}
        aria-busy={active || undefined}
        aria-label={active ? `${item.pstTtl} 추천 처리 중` : `${item.pstTtl} 추천`}
        onClick={(event) => handleLike(event, item.pstSn)}
      >
        {active ? '추천 처리 중…' : `추천 ${item.likeCnt}`}
      </button>
    );
  };
  return {
    HubTemplate: Template,
    GalleryTemplate: Template,
    QnaTemplate: Template,
    CalendarTemplate: Template,
    FaqTemplate: Template,
    WikiTemplate: Template,
    DefaultTemplate: Template,
    BoardSkeleton: () => <div />,
  };
});
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: undefined }),
  useQueryClient: () => ({
    cancelQueries: mocks.cancelQueries,
    getQueryData: mocks.getQueryData,
    invalidateQueries: mocks.invalidateQueries,
    setQueryData: mocks.setQueryData,
  }),
  useMutation: ({ mutationFn, onMutate, onError, onSettled }: any) => {
    const mutateAsync = async (value: unknown) => {
      const context = await onMutate?.(value);
      try {
        return await mutationFn(value);
      } catch (error) {
        onError?.(error, value, context);
        throw error;
      } finally {
        onSettled?.();
      }
    };
    return {
      isPending: false,
      mutateAsync,
      mutate: (value: unknown) => { void mutateAsync(value).catch(() => undefined); },
    };
  },
}));

import { BoardListClient } from '../BoardListClient';

async function renderList(requiredEditPermissions: string[] = [], inUse = true, tmpltId = 'TMPLT_LIST') {
  const initialData = {
    list: [],
    total: 0,
    totalPage: 0,
    masterInfo: { bbsTtl: '테스트 게시판', tmpltId, requiredEditPermissions, inUse },
    fetchError: null,
  };
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <Suspense fallback={<div>loading</div>}>
        <BoardListClient initialData={initialData as any} params={{ bbsId: 'BBS-1' }} />
      </Suspense>,
    );
  });
  return result;
}

describe('BoardListClient empty state (DIP B5 F9 · G15)', () => {
  beforeEach(() => {
    mocks.permissions = ['BOARD_CREATE', 'NOTICE_EDIT', 'FAQ_EDIT'];
    vi.clearAllMocks();
    mocks.params = new Map([['bbsId', 'BBS-1']]);
    mocks.boardList = loadedEmptyList();
    useBoardListMock.mockImplementation(() => mocks.boardList);
  });

  // [2026-10-23 ADR-0040 결정 1] 사용 안 함 게시판의 목록은 조회 대행 권한자에게만 열린다 — 이용자 화면과 구별되게 알린다.
  it('사용 안 함 게시판이면 운영자에게만 열려 있다고 알리고, 사용 중이면 알리지 않는다', async () => {
    await renderList([], false);
    expect(screen.getByRole('note')).toHaveTextContent('사용 안 함 게시판입니다. 이용자에게 닫혀 있고, 운영자는 글을 정리할 수 있습니다.');
  });

  it('게시글 정렬은 적용된 조회 조건을 보존하고 첫 쪽으로 이동한다', async () => {
    mocks.params.set('searchWrd', '적용됨');
    mocks.params.set('startDate', '2026-09-01');
    mocks.params.set('page', '3');
    mocks.params.set('orderBy', 'views');
    mocks.boardList.data = { list: [{ pstSn: 1 }], total: 25, totalPage: 3 };
    await renderList();
    expect(screen.getByRole('button', { name: '조회수순', pressed: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '댓글순' }));
    const target = new URL(mocks.replace.mock.calls.at(-1)![0], 'https://example.test');
    expect(Object.fromEntries(target.searchParams)).toEqual({
      bbsId: 'BBS-1', searchWrd: '적용됨', startDate: '2026-09-01', page: '1', orderBy: 'comments',
    });
  });

  it.each(['조건 지우기', '필터 초기화'])('%s는 게시판 ID만 한 값으로 보존한다', async name => {
    const id = '게시판&tab=review#1+2';
    mocks.params.set('bbsId', id);
    mocks.params.set('searchWrd', '검색');
    await renderList();
    fireEvent.click(screen.getByRole('button', { name }));
    const target = new URL(mocks.replace.mock.calls.at(-1)![0], 'https://example.test');
    expect([...target.searchParams]).toEqual([['bbsId', id]]);
    expect(target.hash).toBe('');
  });

  it.each(['2.5', 'Infinity', '-3'])('주소의 쪽 번호가 %s 처럼 1 이상의 정수가 아니면 1쪽을 조회한다', async raw => {
    mocks.params.set('page', raw);
    await renderList();
    expect(new Set(useBoardListMock.mock.calls.map(([params]) => params.page))).toEqual(new Set([1]));
  });

  it('검색 결과의 마지막 쪽이 사라지면 검색 조건을 보존해 마지막 유효 쪽으로 이동한다', async () => {
    mocks.params.set('page', '3');
    mocks.params.set('searchWrd', 'test');
    const result = {
      ...loadedEmptyList(), isSuccess: true, isPlaceholderData: false, isFetching: false,
      data: { list: [], total: 18, totalPage: 2 },
    };
    mocks.boardList = result;
    await renderList();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: expect.arrayContaining(['BBS-1', expect.objectContaining({ page: 2, searchWrd: 'test' })]),
      exact: true,
    });
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    const target = new URL(mocks.replace.mock.calls[0]![0], 'https://example.test');
    expect(target.searchParams.get('page')).toBe('2');
    expect(target.searchParams.get('searchWrd')).toBe('test');
    expect(target.searchParams.get('bbsId')).toBe('BBS-1');
  });

  it('사용 중인 게시판에는 사용 안 함 표지가 없다', async () => {
    await renderList();
    expect(screen.queryByText(/사용 안 함 게시판입니다/)).toBeNull();
  });

  // [2026-10-26 ADR-0043 UX-15] 글쓰기는 링크 하나다(종전 Link > button 은 초점이 두 번 걸렸다). 부재 단언은 역할을 가리지 않고 이름으로
  //   본다 — 역할만 바뀌어 부재가 저절로 성립하지 않게 한다.
  const writeEntry = () => screen.queryByText('글쓰기')?.closest('a, button') ?? null;

  it('지정 공지·FAQ에서는 두 추가 권한을 모두 가져야 글쓰기를 제공한다', async () => {
    mocks.permissions = ['BOARD_CREATE', 'NOTICE_EDIT'];
    await renderList(['NOTICE_EDIT', 'FAQ_EDIT']);
    expect(writeEntry()).toBeNull();
  });

  it('일반 게시판의 기존 작성 권한은 글쓰기를 계속 제공한다', async () => {
    mocks.permissions = ['BOARD_CREATE'];
    await renderList([]);
    const write = screen.getByRole('link', { name: '글쓰기' });
    expect(write).toBeVisible();
    expect(write).toHaveAttribute('href', '/admin/community/boards/insert-board-article?bbsId=BBS-1');
    expect(write.querySelector('button')).toBeNull();
  });

  it('글쓰기 주소는 게시판 ID를 한 값으로 싣는다 — 구분 문자가 다른 키로 갈라지지 않는다', async () => {
    const id = 'BBS-1&pstSn=5';
    mocks.params.set('bbsId', id);
    mocks.permissions = ['BOARD_CREATE'];
    await renderList([]);
    const target = new URL(screen.getByRole('link', { name: '글쓰기' }).getAttribute('href')!, 'https://example.test');
    expect([...target.searchParams]).toEqual([['bbsId', id]]);
  });

  // [2026-10-26 ADR-0043 NAV-03] 서버가 사용 안 함 게시판의 새 글을 거부한다(ADR-0040 결정 1) — 열어 두면 막다른 길이다.
  it('사용 안 함 게시판에서는 작성 권한이 있어도 글쓰기를 두지 않는다', async () => {
    mocks.permissions = ['BOARD_CREATE'];
    await renderList([], false);
    expect(writeEntry()).toBeNull();
  });

  it('조건 없이 0건이면 게시글이 아직 없다고 말한다', async () => {
    await renderList();
    expect(screen.getByText('게시글이 아직 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '결과 도구' })).toHaveTextContent('총 0개의 게시글이 등록되어 있습니다.');
  });

  it('기간만 고른 0건은 조건에 맞는 글이 없다고 말하고 필터 초기화를 준다', async () => {
    mocks.params = new Map([['bbsId', 'BBS-1'], ['startDate', '2026-09-01'], ['endDate', '2026-09-10']]);
    await renderList();

    // [2026-10-26 ADR-0043 UX-15] 조건이 걸린 수는 게시판 전체가 아니라 검색 결과다.
    expect(screen.getByText(/검색 결과/)).toHaveTextContent('검색 결과 0건');
    expect(screen.queryByText(/게시글이 등록되어 있습니다/)).toBeNull();

    expect(screen.getByText('선택한 기간에 해당하는 게시글이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('게시글이 아직 없습니다.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '필터 초기화' }));
    expect(mocks.replace).toHaveBeenCalledWith('/admin/community/boards/select-board-list?bbsId=BBS-1');
  });

  // 필터가 걸린 첫 진입은 SSR 결과를 쓰지 않는다 — 첫 응답 전에는 수를 모르므로 '0건'을 말하지 않는다.
  it('필터 첫 조회의 응답 전에는 건수 문장을 내지 않는다', async () => {
    mocks.params = new Map([['bbsId', 'BBS-1'], ['startDate', '2026-09-01'], ['endDate', '2026-09-10']]);
    mocks.boardList = { data: undefined, isLoading: true, isError: false, error: null, refetch: vi.fn() };
    await renderList();

    expect(screen.queryByText(/검색 결과/)).toBeNull();
    expect(screen.queryByText(/0건/)).toBeNull();
    expect(screen.queryByText('게시글 수를 확인할 수 없습니다.')).toBeNull();
  });

  it('서버 사유 없는 전송 오류는 원문 대신 과업 문구로 말하고 건수는 확인할 수 없다고 말한다', async () => {
    mocks.params = new Map([['bbsId', 'BBS-1'], ['searchWrd', '예산']]);
    mocks.boardList = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: Object.assign(new Error('Network Error'), { isAxiosError: true }),
      refetch: vi.fn(),
    };
    await renderList();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('게시글 목록을 불러오지 못했습니다.');
    expect(alert).not.toHaveTextContent('Network Error');
    expect(screen.getByText('게시글 수를 확인할 수 없습니다.')).toBeInTheDocument();
  });

  it('어휘 밖 orderBy URL 값은 기본 최신순(date)으로 정규화한다', async () => {
    mocks.params.set('orderBy', 'bogus');
    await renderList();
    expect(useBoardListMock.mock.calls.at(-1)?.[0]).toMatchObject({ orderBy: 'date' });
    expect(screen.getByRole('button', { name: '최신순', pressed: true })).toBeInTheDocument();
  });

  it('상단 고정만·Q&A 미해결·게시 상태 필터를 전달하고 조건별 해제 칩 및 G15 빈 상태를 표시한다', async () => {
    mocks.permissions = ['BOARD_READ', 'BOARD_READ_ALL'];
    await renderList([], true, 'TMPLT_QNA');

    fireEvent.click(screen.getByRole('button', { name: '상단 고정만' }));
    expect(useBoardListMock.mock.calls.at(-1)?.[0]).toMatchObject({ pinned: true });
    expect(screen.getByText('선택한 조건에 해당하는 게시글이 없습니다.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '미해결' }));
    expect(useBoardListMock.mock.calls.at(-1)?.[0]).toMatchObject({ qnaStatus: 'OPEN', pinned: true });

    fireEvent.click(screen.getByRole('button', { name: '예약' }));
    expect(useBoardListMock.mock.calls.at(-1)?.[0]).toMatchObject({
      qnaStatus: 'OPEN',
      pinned: true,
      postingStatus: 'SCHEDULED',
    });

    fireEvent.click(screen.getByRole('button', { name: '질문 상태 조건 해제' }));
    expect(useBoardListMock.mock.calls.at(-1)?.[0]?.qnaStatus).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: '상단 고정만 조건 해제' }));
    expect(useBoardListMock.mock.calls.at(-1)?.[0]?.pinned).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: '게시 상태 조건 해제' }));
    expect(useBoardListMock.mock.calls.at(-1)?.[0]?.postingStatus).toBeUndefined();
  });

  it('일반 게시판(TMPLT_LIST)은 질문 상태를 노출하지 않고 권한 없는 사용자는 게시 상태를 노출하지 않는다', async () => {
    mocks.permissions = ['BOARD_READ'];
    await renderList([], true, 'TMPLT_LIST');
    expect(screen.queryByRole('group', { name: '질문 상태' })).toBeNull();
    expect(screen.queryByRole('group', { name: '게시 상태' })).toBeNull();
  });

  it('다른 칸에 미제출 초안이 있을 때 검색어·기간 칩을 해제해도 그 초안은 URL 에 적용되지 않는다', async () => {
    mocks.params = new Map([['bbsId', 'BBS-1'], ['searchWrd', '예산']]);
    const first = await renderList();
    fireEvent.click(screen.getByRole('button', { name: '기간 초안 입력' }));
    fireEvent.click(screen.getByRole('button', { name: '검색어 조건 해제' }));
    const afterKeywordClear = new URL(mocks.replace.mock.calls.at(-1)![0], 'https://example.test');
    expect(Object.fromEntries(afterKeywordClear.searchParams)).toEqual({ bbsId: 'BBS-1', page: '1' });

    first.unmount();
    mocks.params = new Map([['bbsId', 'BBS-1'], ['startDate', '2026-09-01']]);
    mocks.replace.mockClear();
    await renderList();
    fireEvent.click(screen.getByRole('button', { name: '검색어 초안 입력' }));
    fireEvent.click(screen.getByRole('button', { name: '기간 조건 해제' }));
    const afterPeriodClear = new URL(mocks.replace.mock.calls.at(-1)![0], 'https://example.test');
    expect(Object.fromEntries(afterPeriodClear.searchParams)).toEqual({ bbsId: 'BBS-1', page: '1' });
  });
});
