import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuInfo } from '@/types/foundation/menu';
import { NavBookmarkSlot, NavItem, NavQueryScope } from '../NavItem';
import { NavBookmarkToggle } from '../NavBookmarkToggle';

const mocks = vi.hoisted(() => ({
  pathname: '/',
  searchParams: new URLSearchParams(),
  setSidebarOpen: vi.fn(),
  getMyBookmarkStatus: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => mocks.searchParams,
}));

vi.mock('@/contexts/LayoutContext', () => ({
  useLayout: () => ({ setSidebarOpen: mocks.setSidebarOpen }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'staff01', authorizationVersion: 'v1' } }),
}));

vi.mock('@/services/business/user/MenuService', () => ({
  menuService: { getMyBookmarkStatus: mocks.getMyBookmarkStatus, addBookmark: vi.fn(), removeBookmark: vi.fn() },
}));

function menu(overrides: Partial<MenuInfo>): MenuInfo {
  return {
    menuNo: 1,
    menuNm: '메뉴',
    upperMenuId: 0,
    upMenuSn: 0,
    menuOrdr: 1,
    ...overrides,
  };
}

/**
 * 메뉴 링크를 이름으로 찾는다. 접근성 이름에는 아이콘 목의 텍스트가 함께 들어오므로 부분 일치로 찾는다.
 * 활성 여부는 aria-current="page"(IA §7.3 canonical node 선언)로 판정한다.
 */
function activeLink(name: string) {
  return screen.getByRole('link', { name: new RegExp(name) });
}

describe('메뉴 활성 표시가 화면 내 상호작용에 살아남는다', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = '/';
    mocks.searchParams = new URLSearchParams();
  });

  it('쿼리 없이 진입하면 해당 메뉴가 활성으로 보인다', () => {
    mocks.pathname = '/admin/system/logs/login';
    mocks.searchParams = new URLSearchParams();

    render(<NavItem item={menu({ menuNm: '로그인 로그', modernRoute: '/admin/system/logs/login' })} />);

    expect(activeLink('로그인 로그')).toHaveAttribute('aria-current', 'page');
  });

  it('화면 안에서 페이지를 넘겨 쿼리가 붙어도 메뉴 활성 표시가 유지된다', () => {
    // 사용자가 로그인 로그 메뉴로 들어간 뒤 표의 2페이지 버튼을 누른 상황이다.
    // URL 에 화면 상태 쿼리가 붙었을 뿐 여전히 같은 메뉴 안에 있다.
    mocks.pathname = '/admin/system/logs/login';
    mocks.searchParams = new URLSearchParams('page=2');

    render(<NavItem item={menu({ menuNm: '로그인 로그', modernRoute: '/admin/system/logs/login' })} />);

    expect(activeLink('로그인 로그')).toHaveAttribute('aria-current', 'page');
  });

  it('검색어·필터 쿼리에서도 활성 표시가 유지된다', () => {
    mocks.pathname = '/admin/system/logs/login';
    mocks.searchParams = new URLSearchParams('keyword=admin&from=2026-08-01');

    render(<NavItem item={menu({ menuNm: '로그인 로그', modernRoute: '/admin/system/logs/login' })} />);

    expect(activeLink('로그인 로그')).toHaveAttribute('aria-current', 'page');
  });

  it('쿼리로 갈리는 메뉴는 자기 탭일 때만 활성이다', () => {
    mocks.pathname = '/admin/survey/hub';
    mocks.searchParams = new URLSearchParams('tab=questions');

    render(
      <>
        <NavItem item={menu({ menuNo: 1, menuNm: '질문관리', modernRoute: '/admin/survey/hub?tab=questions' })} />
        <NavItem item={menu({ menuNo: 2, menuNm: '응답자관리', modernRoute: '/admin/survey/hub?tab=respondents' })} />
      </>,
    );

    expect(activeLink('질문관리')).toHaveAttribute('aria-current', 'page');
    expect(activeLink('응답자관리')).not.toHaveAttribute('aria-current');
  });

  it('탭 메뉴는 무관한 쿼리가 더 붙어도 자기 탭이면 활성이다', () => {
    mocks.pathname = '/admin/survey/hub';
    mocks.searchParams = new URLSearchParams('tab=questions&page=3');

    render(<NavItem item={menu({ menuNm: '질문관리', modernRoute: '/admin/survey/hub?tab=questions' })} />);

    expect(activeLink('질문관리')).toHaveAttribute('aria-current', 'page');
  });

  it('다른 경로에서는 활성이 아니다', () => {
    mocks.pathname = '/admin/system/logs/web';
    mocks.searchParams = new URLSearchParams('page=2');

    render(<NavItem item={menu({ menuNm: '로그인 로그', modernRoute: '/admin/system/logs/login' })} />);

    expect(activeLink('로그인 로그')).not.toHaveAttribute('aria-current');
  });

  it('같은 경로를 쿼리로 나눠 쓰는 형제가 있으면 쿼리 없는 메뉴가 양보한다', () => {
    // 원래 규칙의 의도. NavQueryScope 가 형제 명세를 알려줄 때만 양보한다.
    const siblings = [
      menu({ menuNo: 1, menuNm: '업무 보고함', modernRoute: '/admin/work-hub' }),
      menu({ menuNo: 2, menuNm: '부서 일정', modernRoute: '/admin/work-hub?tab=job' }),
    ];
    mocks.pathname = '/admin/work-hub';
    mocks.searchParams = new URLSearchParams('tab=job');

    render(
      <NavQueryScope menus={siblings}>
        {siblings.map((item) => (
          <NavItem key={item.menuNo} item={item} />
        ))}
      </NavQueryScope>,
    );

    expect(activeLink('부서 일정')).toHaveAttribute('aria-current', 'page');
    expect(activeLink('업무 보고함')).not.toHaveAttribute('aria-current');
  });

  it('형제가 있어도 그 형제와 무관한 쿼리에서는 쿼리 없는 메뉴가 활성이다', () => {
    const siblings = [
      menu({ menuNo: 1, menuNm: '업무 보고함', modernRoute: '/admin/work-hub' }),
      menu({ menuNo: 2, menuNm: '부서 일정', modernRoute: '/admin/work-hub?tab=job' }),
    ];
    mocks.pathname = '/admin/work-hub';
    mocks.searchParams = new URLSearchParams('page=2');

    render(
      <NavQueryScope menus={siblings}>
        {siblings.map((item) => (
          <NavItem key={item.menuNo} item={item} />
        ))}
      </NavQueryScope>,
    );

    expect(activeLink('업무 보고함')).toHaveAttribute('aria-current', 'page');
    expect(activeLink('부서 일정')).not.toHaveAttribute('aria-current');
  });

  it('접두사만 같은 다른 경로를 잡지 않는다', () => {
    mocks.pathname = '/admin/work-hub-archive';
    mocks.searchParams = new URLSearchParams();

    render(<NavItem item={menu({ menuNm: '업무 허브', modernRoute: '/admin/work-hub' })} />);

    expect(activeLink('업무 허브')).not.toHaveAttribute('aria-current');
  });

  it('다크에서도 활성·호버 면이 사이드바 바탕과 갈린다 — surface-inverse 는 다크 card 와 같은 값이라 accent 면과 그 전경색을 짝으로 둔다', () => {
    mocks.pathname = '/admin/system/logs/login';
    mocks.searchParams = new URLSearchParams();

    render(
      <>
        <NavItem item={menu({ menuNo: 10, menuNm: '로그관리', children: [
          menu({ menuNo: 11, menuNm: '로그인 로그', upMenuSn: 10, modernRoute: '/admin/system/logs/login' }),
          menu({ menuNo: 12, menuNm: '접속 로그', upMenuSn: 10, modernRoute: '/admin/system/logs/access' }),
        ] })} />
        <NavItem item={menu({ menuNo: 20, menuNm: '대시보드', modernRoute: '/admin/dashboard' })} />
      </>,
    );

    // 활성 상위 행: 면·글자·아이콘 모두 다크 짝이 있다. 호버 면은 hover:bg-surface-inverse 가 더 구체적이라 dark:hover: 짝이 있어야 한다.
    const activeParentRow = screen.getByRole('button', { name: /로그관리/ }).firstElementChild!;
    expect(activeParentRow).toHaveClass('bg-surface-inverse', 'dark:bg-accent', 'dark:text-accent-foreground', 'dark:hover:bg-accent', 'dark:hover:text-accent-foreground');
    expect(screen.getByTestId('icon-filetext')).toHaveClass('text-primary', 'dark:text-accent-foreground');

    // 활성 하위 행의 점 표지도 다크 accent 면 위에서 전경색으로 그린다.
    const activeChildRow = activeLink('로그인 로그').firstElementChild!;
    expect(activeChildRow).toHaveClass('dark:bg-accent');
    expect(activeChildRow.querySelector('.rounded-full')).toHaveClass('bg-primary', 'dark:bg-accent-foreground', 'dark:border-accent-foreground');

    // 비활성 행은 호버 때만 면이 바뀌고, 아이콘은 반전된 면 위 글자와 같은 전경색으로 바뀐다.
    const inactiveRow = activeLink('대시보드').firstElementChild!;
    expect(inactiveRow).not.toHaveClass('dark:bg-accent');
    expect(inactiveRow).toHaveClass('hover:bg-surface-inverse', 'dark:hover:bg-accent', 'dark:hover:text-accent-foreground');
    expect(screen.getByTestId('icon-layoutdashboard')).toHaveClass('text-muted-foreground', 'group-hover:text-surface-inverse-foreground');
  });

  it('다크 accent 면 위의 즐겨찾기 별과 그 초점 고리도 면의 전경색을 쓴다 — 별은 링크의 형제라 행의 전경색을 물려받지 않는다', async () => {
    mocks.pathname = '/admin/system/logs/login';
    mocks.searchParams = new URLSearchParams();
    mocks.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [{ menuNo: 11, menuNm: '로그인 로그' }], unavailableCount: 0 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

    // 사이드바가 채우는 슬롯과 같은 모양 — 실제 별 단추(NavBookmarkToggle)를 말단 행 옆에 그린다.
    render(
      <QueryClientProvider client={client}>
        <NavBookmarkSlot value={(item) => <NavBookmarkToggle menuNo={item.menuNo} menuNm={item.menuNm} />}>
          <NavItem item={menu({ menuNo: 11, menuNm: '로그인 로그', modernRoute: '/admin/system/logs/login' })} />
        </NavBookmarkSlot>
      </QueryClientProvider>,
    );

    const star = screen.getByRole('button', { name: '로그인 로그 즐겨찾기' });
    await waitFor(() => expect(star).toHaveAttribute('aria-pressed', 'true'));
    // 즐겨찾기한 활성 말단 행: 행 면은 다크에서 accent 다.
    expect(activeLink('로그인 로그')).toHaveAttribute('aria-current', 'page');
    expect(activeLink('로그인 로그').firstElementChild).toHaveClass('dark:bg-accent', 'dark:hover:bg-accent');
    // 그 면 위의 켜진 별과 키보드 초점 고리는 라이트에서 primary, 다크에서 accent 의 전경색이다.
    expect(star).toHaveClass('text-primary', 'dark:text-accent-foreground');
    expect(star).toHaveClass('focus-visible:ring-primary', 'dark:focus-visible:ring-accent-foreground');
  });
});

describe('경로와 하위 메뉴를 함께 가진 상위 메뉴의 접기·펼치기', () => {
  const surveyParent = menu({
    menuNo: 2010000,
    menuNm: '설문·투표 관리',
    modernRoute: '/admin/survey/hub?tab=manage',
    children: [
      menu({ menuNo: 2010001, menuNm: '설문 통계 및 결과 분석', upMenuSn: 2010000, modernRoute: '/admin/survey/hub?tab=stats' }),
      menu({ menuNo: 2010002, menuNm: '설문템플릿관리', upMenuSn: 2010000, modernRoute: '/admin/survey/templates' }),
    ],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = '/';
    mocks.searchParams = new URLSearchParams();
  });

  it('비활성 상태에서 펼치면 토글 버튼은 부모 행의 위치 기준에만 묶이고 다시 눌러 접을 수 있다', async () => {
    const user = userEvent.setup();
    mocks.pathname = '/admin';
    mocks.searchParams = new URLSearchParams();

    render(<NavItem item={surveyParent} />);

    const toggle = screen.getByRole('button', { name: /설문·투표 관리/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /설문 통계 및 결과 분석/ })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const parentLink = activeLink('설문·투표 관리');
    const childLink = activeLink('설문 통계 및 결과 분석');
    const positioningContainer = toggle.parentElement;
    expect(positioningContainer).toHaveClass('relative');
    expect(positioningContainer).toContainElement(parentLink);
    expect(positioningContainer).not.toContainElement(childLink);

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /설문 통계 및 결과 분석/ })).not.toBeInTheDocument();
  });

  it('하위 화면이 현재이면 현재 페이지 표시는 그 하위 항목 하나다 — 경로를 가진 상위는 강조·펼침만 받는다', () => {
    mocks.pathname = '/admin/survey/hub';
    mocks.searchParams = new URLSearchParams('tab=stats');

    render(
      <NavQueryScope menus={[surveyParent]}>
        <NavItem item={surveyParent} />
      </NavQueryScope>,
    );

    expect(activeLink('설문 통계 및 결과 분석')).toHaveAttribute('aria-current', 'page');
    expect(activeLink('설문·투표 관리')).not.toHaveAttribute('aria-current');
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  });

  it('현재 활성 경로에서도 토글 버튼으로 하위 메뉴를 접고 다시 펼칠 수 있다', async () => {
    const user = userEvent.setup();
    mocks.pathname = '/admin/survey/hub';
    mocks.searchParams = new URLSearchParams('tab=manage');

    render(
      <NavQueryScope menus={[surveyParent]}>
        <NavItem item={surveyParent} />
      </NavQueryScope>,
    );

    const parentLink = activeLink('설문·투표 관리');
    const toggle = screen.getByRole('button', { name: /설문·투표 관리/ });
    expect(parentLink).toHaveAttribute('aria-current', 'page');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveClass('text-surface-inverse-foreground');

    const childLink = activeLink('설문 통계 및 결과 분석');
    const positioningContainer = toggle.parentElement;
    expect(positioningContainer).toHaveClass('relative');
    expect(positioningContainer).toContainElement(parentLink);
    expect(positioningContainer).not.toContainElement(childLink);

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /설문 통계 및 결과 분석/ })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(activeLink('설문 통계 및 결과 분석')).toBeInTheDocument();
  });
});
