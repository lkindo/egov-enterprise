import { Suspense, createContext, useContext, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import MenuByAuthorityClient from '../MenuByAuthorityClient';

const mocks = vi.hoisted(() => ({
  getAuthorList: vi.fn(),
  getAuthorMenus: vi.fn(),
  getAllMenus: vi.fn(),
  getCatalog: vi.fn(),
  push: vi.fn(),
  permissions: ['AUTHRT_READ', 'MENU_READ'] as string[],
}));

const SelectCtx = createContext<{ onValueChange?: (v: string) => void }>({});

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' }, loading: false }),
}));
vi.mock('@/services/foundation/system/AuthorAdminService', () => ({
  authorAdminService: {
    getAuthorList: (...args: unknown[]) => mocks.getAuthorList(...args),
    getAuthorMenus: (...args: unknown[]) => mocks.getAuthorMenus(...args),
  },
}));
vi.mock('@/services/foundation/system/AuthorizationAdminService', () => ({
  authorizationAdminService: {
    getCatalog: (...args: unknown[]) => mocks.getCatalog(...args),
  },
}));
vi.mock('@/services/foundation/system/MenuAdminService', () => ({
  menuAdminService: {
    getAllMenus: (...args: unknown[]) => mocks.getAllMenus(...args),
  },
}));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ title, filter, filterStateKey, activeFilters, toolbarActions, totalCount, children }: {
    title: string;
    filter: ReactNode;
    filterStateKey?: string;
    activeFilters?: Array<{ id: string; label: string; onClear: () => void }>;
    toolbarActions: ReactNode;
    totalCount?: number;
    children: ReactNode;
  }) => (
    <div data-filter-state-key={filterStateKey}>
      <h1>{title}</h1>
      <div>{filter}</div>
      <div>{activeFilters?.map((chip) => (
        <button key={chip.id} type="button" onClick={chip.onClear}>{chip.label} 해제</button>
      ))}</div>
      <div>{toolbarActions}</div>
      {typeof totalCount === 'number' && <p data-testid="total-count">총 {totalCount}건</p>}
      <div>{children}</div>
    </div>
  ),
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({ onValueChange, children }: { value?: string; onValueChange?: (v: string) => void; children: ReactNode }) => (
    <SelectCtx.Provider value={{ onValueChange }}>{children}</SelectCtx.Provider>
  ),
  SelectTrigger: ({ children }: { id?: string; children: ReactNode }) => <div>{children}</div>,
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
  SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => {
    const { onValueChange } = useContext(SelectCtx);
    return <button type="button" onClick={() => onValueChange?.(value)}>{children}</button>;
  },
}));

async function renderWithClient(
  initialData: Array<{ authrtCd: string; authrtNm: string }> = [{ authrtCd: 'ROLE_USER', authrtNm: '일반 사용자' }],
  initialError: string | null = null,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={null}>
          <MenuByAuthorityClient authorsPromise={Promise.resolve({ data: initialData, error: initialError })} />
        </Suspense>
      </QueryClientProvider>,
    );
  });
  return rendered;
}

describe('MenuByAuthorityClient behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    mocks.permissions = ['AUTHRT_READ', 'MENU_READ'];
  });

  it('AUTHRT_READ 만 있고 MENU_READ 가 없으면 /menus/all 대신 권한 카탈로그로 메뉴 트리를 그린다', async () => {
    mocks.permissions = ['AUTHRT_READ'];
    mocks.getAuthorMenus.mockResolvedValue([
      { menuSn: 100, authrtCd: 'ROLE_USER', chkYeoBu: 1 },
      { menuSn: 101, authrtCd: 'ROLE_USER', chkYeoBu: 1 },
    ]);
    mocks.getCatalog.mockResolvedValue({
      catalogVersion: 'v1',
      operations: [],
      navigation: [
        { code: '100', name: '업무지원', parentCode: null, route: null, useYn: 'Y' },
        { code: '101', name: '공지사항', parentCode: '100', route: '/admin/community/boards', useYn: 'Y' },
      ],
    });

    await renderWithClient();
    fireEvent.click(await screen.findByRole('button', { name: '일반 사용자 (ROLE_USER)' }));

    const branchBtn = await screen.findByRole('button', { name: /업무지원 하위 메뉴/ });
    expect(mocks.getAllMenus).not.toHaveBeenCalled();
    expect(mocks.getCatalog).toHaveBeenCalledTimes(1);
    fireEvent.click(branchBtn);
    expect(screen.getByText('공지사항')).toBeInTheDocument();
  });

  it('fetches all authority pages on refresh instead of truncating at page 1', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      authrtCd: `ROLE_${i + 1}`,
      authrtNm: `역할 ${i + 1}`,
    }));
    const page2 = [
      { authrtCd: 'ROLE_101', authrtNm: '역할 101' },
      { authrtCd: 'ROLE_102', authrtNm: '역할 102' },
    ];
    mocks.getAuthorList
      .mockResolvedValueOnce({ list: page1, total: 102, page: 1, size: 100, totalPage: 2 })
      .mockResolvedValueOnce({ list: page2, total: 102, page: 2, size: 100, totalPage: 2 });
    mocks.getAllMenus.mockResolvedValue([]);

    await renderWithClient([]);
    await screen.findByText('조회된 권한 그룹 0개');

    fireEvent.click(screen.getByRole('button', { name: '권한 목록과 메뉴 트리 새로고침' }));

    await waitFor(() => expect(mocks.getAuthorList).toHaveBeenCalledTimes(2));
    expect(mocks.getAuthorList).toHaveBeenNthCalledWith(1, { page: 1, size: 100, searchCondition: '1', searchKeyword: '' });
    expect(mocks.getAuthorList).toHaveBeenNthCalledWith(2, { page: 2, size: 100, searchCondition: '1', searchKeyword: '' });
    expect(await screen.findByText('조회된 권한 그룹 102개')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '역할 102 (ROLE_102)' })).toBeInTheDocument();
  });

  it('shows an error state and retries when /menus/all (MENU_READ) fails instead of claiming no menus assigned', async () => {
    mocks.getAuthorMenus.mockResolvedValue([
      { menuSn: 10, authrtCd: 'ROLE_USER', chkYeoBu: 1 },
    ]);
    mocks.getAllMenus
      .mockRejectedValueOnce(new Error('MENU_READ 권한이 필요합니다.'))
      .mockResolvedValueOnce([
        { menuNo: 10, menuNm: '게시판', upMenuSn: null, menuOrdr: 1 },
      ]);

    await renderWithClient();
    const roleBtn = await screen.findByRole('button', { name: '일반 사용자 (ROLE_USER)' });
    fireEvent.click(roleBtn);

    expect(await screen.findByText(/MENU_READ 권한이 필요합니다/)).toBeInTheDocument();
    expect(screen.queryByText('할당된 메뉴 없음')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '다시 시도 데이터 불러오기' }));

    expect(await screen.findByText('게시판')).toBeInTheDocument();
  });

  it('하위 메뉴가 있는 가지 노드에만 button 역할을 부여하고 리프 노드는 비대화형으로 유지한다', async () => {
    mocks.getAuthorMenus.mockResolvedValue([
      { menuSn: 100, authrtCd: 'ROLE_USER', chkYeoBu: 1 },
      { menuSn: 101, authrtCd: 'ROLE_USER', chkYeoBu: 1 },
    ]);
    mocks.getAllMenus.mockResolvedValue([
      { menuNo: 100, menuNm: '업무지원', upMenuSn: null, menuOrdr: 1 },
      { menuNo: 101, menuNm: '공지사항', upMenuSn: 100, menuOrdr: 1 },
    ]);

    await renderWithClient();
    const roleBtn = await screen.findByRole('button', { name: '일반 사용자 (ROLE_USER)' });
    fireEvent.click(roleBtn);

    const branchBtn = await screen.findByRole('button', { name: /업무지원 하위 메뉴/ });
    expect(branchBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(branchBtn);
    expect(branchBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('공지사항')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /공지사항/ })).toBeNull();
  });

  it('그룹을 고른 뒤 배정 응답을 받기 전에는 총 건수를 0건으로 보이지 않는다', async () => {
    let resolveMenus: (value: unknown) => void = () => undefined;
    mocks.getAuthorMenus.mockImplementationOnce(() => new Promise((resolve) => { resolveMenus = resolve; }));
    mocks.getAllMenus.mockResolvedValue([{ menuNo: 10, menuNm: '게시판', upMenuSn: null, menuOrdr: 1 }]);

    await renderWithClient();
    fireEvent.click(await screen.findByRole('button', { name: '일반 사용자 (ROLE_USER)' }));

    expect(await screen.findByText('선택한 권한 그룹의 메뉴를 불러오는 중입니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('total-count')).toBeNull();

    await act(async () => { resolveMenus([{ menuSn: 10, authrtCd: 'ROLE_USER', chkYeoBu: 1 }]); });
    expect(await screen.findByTestId('total-count')).toHaveTextContent('총 1건');
  });

  it('배정 조회가 실패하면 총 건수를 숨긴다', async () => {
    mocks.getAuthorMenus.mockRejectedValue(new Error('배정 메뉴를 불러오지 못했습니다.'));
    mocks.getAllMenus.mockResolvedValue([]);

    await renderWithClient();
    fireEvent.click(await screen.findByRole('button', { name: '일반 사용자 (ROLE_USER)' }));

    expect(await screen.findByText(/배정 메뉴를 불러오지 못했습니다/)).toBeInTheDocument();
    expect(screen.queryByTestId('total-count')).toBeNull();
  });

  it('서버 조회가 실패해도 마운트 뒤 재조회가 성공하면 경고를 지운다', async () => {
    mocks.getAuthorList.mockResolvedValue({ list: [{ authrtCd: 'ROLE_USER', authrtNm: '일반 사용자' }], total: 1, page: 1, size: 100, totalPage: 1 });
    mocks.getAllMenus.mockResolvedValue([]);

    await renderWithClient([], '네트워크 상태를 확인한 뒤 다시 시도해 주세요.');

    expect(await screen.findByText('조회된 권한 그룹 1개')).toBeInTheDocument();
    expect(mocks.getAuthorList).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('서버 조회와 재조회가 모두 실패하면 경고를 유지하고 전송 원문과 권한 그룹 개수를 보이지 않는다', async () => {
    mocks.getAuthorList.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    mocks.getAllMenus.mockResolvedValue([]);

    await renderWithClient([], '네트워크 상태를 확인한 뒤 다시 시도해 주세요.');

    await waitFor(() => expect(mocks.getAuthorList).toHaveBeenCalled());
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('권한 목록을 불러오지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.'));
    expect(alert).not.toHaveTextContent('Network Error');
    // 목록을 받지 못한 동안의 개수는 0 이 아니라 '알 수 없음'이다.
    expect(screen.queryByText(/조회된 권한 그룹/)).toBeNull();
  });

  it('트리 검색(IME 조합 보호 Esc·X·복구), 모두 펼치기·접기, 스크롤 영역과 filterStateKey 를 제공한다', async () => {
    mocks.getAuthorMenus.mockResolvedValue([
      { menuSn: 100, authrtCd: 'ROLE_USER', chkYeoBu: 1 },
      { menuSn: 101, authrtCd: 'ROLE_USER', chkYeoBu: 1 },
    ]);
    mocks.getAllMenus.mockResolvedValue([
      { menuNo: 100, menuNm: '업무지원', upMenuSn: null, menuOrdr: 1 },
      { menuNo: 101, menuNm: '공지사항', upMenuSn: 100, menuOrdr: 1 },
    ]);

    const { container } = await renderWithClient();
    expect(container.querySelector('[data-filter-state-key="system-menus-by-authority"]')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: '일반 사용자 (ROLE_USER)' }));
    const branchBtn = await screen.findByRole('button', { name: /업무지원 하위 메뉴/ });
    expect(branchBtn.tagName).toBe('BUTTON');
    expect(branchBtn.closest('.overflow-y-auto')).toHaveClass('relative');

    fireEvent.click(screen.getByRole('button', { name: '모두 펼치기' }));
    expect(screen.getByText('공지사항')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '모두 접기' }));
    expect(screen.queryByText('공지사항')).toBeNull();

    const searchInput = screen.getByRole('textbox', { name: '메뉴 이름 또는 번호 검색' });
    fireEvent.change(searchInput, { target: { value: '공지' } });
    expect(await screen.findByText('공지사항')).toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: 'Escape', isComposing: true });
    expect(searchInput).toHaveValue('공지');
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(searchInput).toHaveValue('');

    fireEvent.change(searchInput, { target: { value: '없는메뉴' } });
    expect(await screen.findByText('"없는메뉴"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    const clearButtons = screen.getAllByRole('button', { name: '검색어 지우기' });
    fireEvent.click(clearButtons[0]!);
    expect(searchInput).toHaveValue('');

    fireEvent.change(searchInput, { target: { value: '공지' } });
    fireEvent.click(screen.getByRole('button', { name: '메뉴 검색어 지우기' }));
    expect(searchInput).toHaveValue('');
    expect(screen.getByRole('button', { name: /업무지원 하위 메뉴/ })).toHaveAttribute('aria-expanded', 'false');
    expect(searchInput).toHaveFocus();

    // 폴더 이름으로 검색해 접힌 채 표시된 폴더도 펼칠 수 있고, 검색어를 지우면 일반 펼침 상태는 그대로 남는다.
    fireEvent.change(searchInput, { target: { value: '업무지원' } });
    const matchedBranch = await screen.findByRole('button', { name: /업무지원 하위 메뉴/ });
    expect(matchedBranch).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('공지사항')).toBeNull();
    fireEvent.click(matchedBranch);
    expect(matchedBranch).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('공지사항')).toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(searchInput).toHaveValue('');
    expect(screen.getByRole('button', { name: /업무지원 하위 메뉴/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('공지사항')).toBeNull();
  });

  it('세션에 저장된 권한 그룹이 목록에서 사라졌으면 자동으로 선택을 해제한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:system-menus-by-authority',
      JSON.stringify({ selectedAuthority: 'ROLE_DELETED', keyword: '공지' }),
    );
    mocks.getAuthorList.mockResolvedValue({
      list: [{ authrtCd: 'ROLE_USER', authrtNm: '일반 사용자' }],
      total: 1,
      page: 1,
      size: 100,
      totalPage: 1,
    });
    mocks.getAllMenus.mockResolvedValue([]);

    await renderWithClient([{ authrtCd: 'ROLE_USER', authrtNm: '일반 사용자' }]);
    await waitFor(() => expect(screen.getByText('메뉴를 확인할 권한 그룹을 먼저 선택하세요.')).toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: '메뉴 이름 또는 번호 검색' })).toHaveValue('');
  });
});
