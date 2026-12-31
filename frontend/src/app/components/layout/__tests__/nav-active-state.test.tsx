import type { ReactElement } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuInfo } from '@/types/foundation/menu';
import { NavBookmarkSlot, NavItem, NavQueryScope } from '../NavItem';
import { NavBookmarkToggle } from '../NavBookmarkToggle';
import { navIconForArea, navIconForMenu } from '../nav-icon-map';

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

  it('현재 위치만 연한 틴트 면·굵은 글자·primary 표식이고, 펼친 조상은 면 없이 글자만 진하다 — 라이트·다크가 한 어휘다', () => {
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

    // 펼친 조상(로그관리): 면을 채우지 않고 글자·아이콘만 foreground 다.
    const ancestorRow = screen.getByRole('button', { name: /로그관리/ }).firstElementChild!;
    expect(ancestorRow).toHaveClass('font-medium', 'text-foreground', 'hover:bg-muted');
    expect(ancestorRow).not.toHaveClass('bg-primary/10');
    expect(within(ancestorRow as HTMLElement).getByTestId('icon-activity')).toHaveClass('text-foreground');
    expect(within(ancestorRow as HTMLElement).getByTestId('icon-activity')).not.toHaveClass('text-primary');

    // 현재 위치(로그인 로그): 틴트 면 + 굵은 글자 + primary 점. 호버로 면이 바뀌지 않는다.
    const currentRow = activeLink('로그인 로그').firstElementChild!;
    expect(currentRow).toHaveClass('bg-primary/10', 'font-bold', 'text-foreground');
    expect(currentRow).not.toHaveClass('hover:bg-muted');
    expect(currentRow.querySelector('.rounded-full')).toHaveClass('bg-primary', 'border-primary');

    // 같은 깊이의 나머지 하위 행은 굵지 않다 — 굵기가 색 밖의 현재 위치 단서다.
    const idleChildRow = activeLink('접속 로그').firstElementChild!;
    expect(idleChildRow).toHaveClass('font-medium', 'text-muted-foreground');
    expect(idleChildRow).not.toHaveClass('font-bold');
    expect(idleChildRow.querySelector('.rounded-full')).not.toHaveClass('bg-primary');

    // 나머지 행은 중립 호버만 갖는다.
    const inactiveRow = activeLink('대시보드').firstElementChild!;
    expect(inactiveRow).toHaveClass('hover:bg-muted', 'hover:text-foreground', 'transition-colors');
    expect(inactiveRow).not.toHaveClass('bg-primary/10');
    expect(within(inactiveRow as HTMLElement).getByTestId('icon-circledot')).toHaveClass('text-muted-foreground', 'group-hover:text-foreground');

    // 라이트·다크가 한 어휘다 — 다크 전용 짝·반전 면·그림자·이동·확대가 남지 않는다.
    for (const row of [ancestorRow, currentRow, idleChildRow, inactiveRow]) {
      expect([...row.classList].filter((name) => name.startsWith('dark:'))).toEqual([]);
      expect([...row.classList].filter((name) => /surface-inverse|shadow-|translate-|scale-|duration-/.test(name))).toEqual([]);
    }
  });

  it('현재 위치 행의 켜진 별과 그 초점 고리는 primary 다 — 틴트·호버 면 위에서 두 모드 모두 3:1 이상이라 다크 짝을 두지 않는다', async () => {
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
    // 현재 위치 행: 면은 두 모드 모두 primary 틴트다.
    expect(activeLink('로그인 로그')).toHaveAttribute('aria-current', 'page');
    expect(activeLink('로그인 로그').firstElementChild).toHaveClass('bg-primary/10', 'font-bold');
    // 그 면 위의 켜진 별과 키보드 초점 고리는 primary 다.
    expect(star).toHaveClass('text-primary', 'focus-visible:ring-primary');
    expect([...star.classList].filter((name) => name.startsWith('dark:'))).toEqual([]);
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
    // 경로를 가진 상위(조상)는 면을 채우지 않고 글자만 진하다. 틴트 면은 현재 페이지 하나뿐이다.
    expect(activeLink('설문·투표 관리').firstElementChild).toHaveClass('text-foreground', 'font-medium');
    expect(activeLink('설문·투표 관리').firstElementChild).not.toHaveClass('bg-primary/10');
    expect(activeLink('설문 통계 및 결과 분석').firstElementChild).toHaveClass('bg-primary/10', 'font-bold');
    expect(document.querySelectorAll('.bg-primary\\/10')).toHaveLength(1);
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
    expect(toggle).toHaveClass('text-foreground');
    expect(toggle).not.toHaveClass('text-surface-inverse-foreground');
    expect(parentLink.firstElementChild).toHaveClass('bg-primary/10', 'font-bold');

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

describe('사이드바 1단계 아이콘은 메뉴 경로로 고른다', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = '/';
    mocks.searchParams = new URLSearchParams();
  });

  // 아이콘은 그 메뉴의 링크·단추 안에서 찾는다 — 문서 전체에서 찾으면 두 메뉴의 아이콘이 서로 바뀌어도 통과한다.
  const linkOf = (name: string) => screen.getByRole('link', { name });
  const groupOf = (name: string) => screen.getByRole('button', { name: `${name} 하위 메뉴 토글` });

  it('기본 시드와 번호가 달라도 경로로 같은 아이콘을 받고, 아이콘은 이름에 끼지 않는 장식이다', () => {
    render(<NavItem item={menu({ menuNo: 777001, menuNm: '일정', modernRoute: '/smart-toolkit/schedule' })} />);
    expect(within(linkOf('일정')).getByTestId('icon-calendardays')).toHaveAttribute('aria-hidden', 'true');
  });

  it('가장 긴 경로 접두가 이기고, 쿼리와 끝 빗금은 보지 않는다', () => {
    render(
      <>
        <NavItem item={menu({ menuNo: 1, menuNm: '투표 참여', modernRoute: '/admin/survey/polls/participate' })} />
        <NavItem item={menu({ menuNo: 2, menuNm: '설문 관리', modernRoute: '/admin/survey/hub?tab=manage' })} />
        {/* 묶음 번호표에 있는 번호(9020000)를 일반 경로에 준 메뉴다 — 경로 규칙이 번호보다 먼저다. */}
        <NavItem item={menu({ menuNo: 9020000, menuNm: '알림', modernRoute: '/admin/notifications/?page=2' })} />
      </>,
    );
    expect(within(linkOf('투표 참여')).getByTestId('icon-vote')).toBeInTheDocument();
    expect(within(linkOf('설문 관리')).getByTestId('icon-clipboardlist')).toBeInTheDocument();
    expect(within(linkOf('알림')).getByTestId('icon-bell')).toBeInTheDocument();
  });

  it('접두 바로 뒤에 쿼리·해시가 와도 그 규칙의 아이콘이다', () => {
    render(
      <>
        <NavItem item={menu({ menuNo: 1, menuNm: '주간 통계', modernRoute: '/admin/stats?range=week' })} />
        <NavItem item={menu({ menuNo: 2, menuNm: '결재 목록', modernRoute: '/approvals#a' })} />
      </>,
    );
    expect(within(linkOf('주간 통계')).getByTestId('icon-barchart3')).toBeInTheDocument();
    expect(within(linkOf('결재 목록')).getByTestId('icon-inbox')).toBeInTheDocument();
  });

  it('모르는 경로와 접두만 닮은 경로는 대체 점으로 남는다', () => {
    render(
      <>
        <NavItem item={menu({ menuNo: 1, menuNm: '기관 업무', modernRoute: '/admin/agency-work' })} />
        <NavItem item={menu({ menuNo: 2, menuNm: '결재 보관', modernRoute: '/approvals-archive' })} />
      </>,
    );
    expect(within(linkOf('기관 업무')).getByTestId('icon-circledot')).toBeInTheDocument();
    expect(within(linkOf('결재 보관')).getByTestId('icon-circledot')).toBeInTheDocument();
    expect(screen.queryByTestId('icon-inbox')).not.toBeInTheDocument();
  });

  it('기본 번호를 규칙에 없는 화면으로 바꾼 메뉴는 옛 번호의 아이콘을 받지 않고 대체 점이다', () => {
    // 관리자가 위키 메뉴(2040000)를 쪽지함으로 바꾼 경우다 — 메뉴 관리 화면은 같은 번호의 이름·경로를 모두 바꿀 수 있다.
    render(<NavItem item={menu({ menuNo: 2040000, menuNm: '쪽지함', modernRoute: '/note' })} />);
    expect(within(linkOf('쪽지함')).getByTestId('icon-circledot')).toBeInTheDocument();
    expect(screen.queryByTestId('icon-library')).not.toBeInTheDocument();
  });

  it('묶음 번호에 규칙 있는 경로를 준 메뉴는 번호가 아니라 경로의 아이콘이다', () => {
    // 쿼리로 나눠 쓰는 화면이라 번호표를 보는 경로다 — 묶음 번호표(9020000 은 사용자·조직)가 여기에 섞이면 옛 아이콘이 되살아난다.
    render(<NavItem item={menu({ menuNo: 9020000, menuNm: '도움말 모음', modernRoute: '/admin/help/faq?tab=FAQ' })} />);
    expect(within(linkOf('도움말 모음')).getByTestId('icon-bookopen')).toBeInTheDocument();
    expect(screen.queryByTestId('icon-users')).not.toBeInTheDocument();
  });

  it('한 화면을 쿼리로만 나누는 메뉴는 번호로 가르고, 모르는 번호는 그 화면의 아이콘을 받는다', () => {
    render(
      <>
        <NavItem item={menu({ menuNo: 2040000, menuNm: '위키', modernRoute: '/admin/help/faq?tab=WIKI' })} />
        <NavItem item={menu({ menuNo: 2070000, menuNm: '질의응답', modernRoute: '/admin/help/faq?tab=QNA' })} />
        <NavItem item={menu({ menuNo: 777002, menuNm: '기관 자료실', modernRoute: '/admin/help/faq?tab=ARCHIVE' })} />
      </>,
    );
    // 두 메뉴가 서로의 아이콘을 갖지 않는다.
    expect(within(linkOf('위키')).getByTestId('icon-library')).toBeInTheDocument();
    expect(within(linkOf('위키')).queryByTestId('icon-messagecirclequestion')).not.toBeInTheDocument();
    expect(within(linkOf('질의응답')).getByTestId('icon-messagecirclequestion')).toBeInTheDocument();
    expect(within(linkOf('질의응답')).queryByTestId('icon-library')).not.toBeInTheDocument();
    expect(within(linkOf('기관 자료실')).getByTestId('icon-bookopen')).toBeInTheDocument();
  });

  it('경로 없는 묶음은 번호로 고르고, 모르는 묶음은 하위 경로가 모두 같은 아이콘일 때만 그 아이콘을 쓴다', () => {
    const child = (menuNo: number, modernRoute: string) => menu({ menuNo, menuNm: `하위 ${menuNo}`, upMenuSn: 900, modernRoute });
    render(
      <>
        <NavItem item={menu({ menuNo: 9020000, menuNm: '사용자·조직', children: [child(11, '/admin/user/manage'), child(12, '/admin/security/group')] })} />
        <NavItem item={menu({ menuNo: 777003, menuNm: '기관 통계', children: [child(21, '/admin/stats/board'), child(22, '/admin/stats/user')] })} />
        <NavItem item={menu({ menuNo: 777004, menuNm: '기관 묶음', children: [child(31, '/admin/stats/board'), child(32, '/admin/system/menus')] })} />
      </>,
    );
    expect(within(groupOf('사용자·조직')).getByTestId('icon-users')).toBeInTheDocument();
    expect(within(groupOf('기관 통계')).getByTestId('icon-barchart3')).toBeInTheDocument();
    expect(within(groupOf('기관 묶음')).getByTestId('icon-circledot')).toBeInTheDocument();
  });

  it('권한으로 자기 경로가 떼인 상위 메뉴도 같은 아이콘을 지킨다 — 하위 경로보다 번호가 먼저다', () => {
    render(<NavItem item={menu({ menuNo: 2010000, menuNm: '설문·투표 관리', children: [
      menu({ menuNo: 2010700, menuNm: '투표 관리', upMenuSn: 2010000, modernRoute: '/admin/survey/polls' }),
    ] })} />);
    expect(within(groupOf('설문·투표 관리')).getByTestId('icon-clipboardlist')).toBeInTheDocument();
    expect(screen.queryByTestId('icon-vote')).not.toBeInTheDocument();
  });
});

describe('펼친 채로 시작하는 묶음', () => {
  it('접어 둔 묶음도 그 안의 화면을 열면 펼쳐 지금 위치를 보인다', async () => {
    const group = menu({ menuNo: 777300, menuNm: '회의·문서', children: [
      menu({ menuNo: 777301, menuNm: '회의록', modernRoute: '/meetings' }),
      menu({ menuNo: 777302, menuNm: '문서함', modernRoute: '/documents' }),
    ] });
    mocks.pathname = '/reports';
    const view = render(<NavItem item={group} startsOpen />);
    await userEvent.click(screen.getByRole('button', { name: /^회의·문서/ }));
    expect(screen.queryByRole('link', { name: /회의록/ })).not.toBeInTheDocument();

    mocks.pathname = '/meetings';
    view.rerender(<NavItem item={{ ...group }} startsOpen />);
    expect(activeLink('회의록')).toHaveAttribute('aria-current', 'page');
    // 지금 위치를 품은 묶음도 사용자가 접을 수 있고, 같은 묶음의 다른 화면으로 옮기면 다시 펼친다.
    await userEvent.click(screen.getByRole('button', { name: /^회의·문서/ }));
    expect(screen.queryByRole('link', { name: /회의록/ })).not.toBeInTheDocument();
    mocks.pathname = '/documents';
    view.rerender(<NavItem item={{ ...group }} startsOpen />);
    expect(activeLink('문서함')).toHaveAttribute('aria-current', 'page');
  });
});

describe('머리글 영역 아이콘은 자기 경로 → 하위 일치 → 번호 순으로 고른다', () => {
  // 아이콘 하나만 따로 그려 대역의 이름을 읽는다 — 여러 영역을 한 문서에 그리면 두 영역의 아이콘이 서로 바뀌어도 통과한다.
  const iconId = (element: ReactElement) => {
    const { container, unmount } = render(element);
    const id = container.firstElementChild?.getAttribute('data-testid');
    unmount();
    return id;
  };
  const areaIcon = (area: MenuInfo) => iconId(navIconForArea(area));
  const child = (menuNo: number, modernRoute?: string) => menu({ menuNo, menuNm: `하위 ${menuNo}`, upMenuSn: 900, modernRoute });

  it('자기 경로가 규칙에 있으면 번호표·하위 메뉴보다 그 경로의 아이콘이 먼저고, 머리글 전용 규칙은 사이드바에 새지 않는다', () => {
    // 번호표에 있는 번호(2000000)에 모두 같은 아이콘인 하위를 함께 줘도 경로가 이긴다.
    expect(areaIcon(menu({ menuNo: 2000000, modernRoute: '/approvals', children: [child(11, '/survey'), child(12, '/survey/response')] }))).toBe('icon-inbox');
    expect(areaIcon(menu({ menuNo: 777101, modernRoute: '/admin/work-hub/' }))).toBe('icon-layoutgrid');
    // 한 화면을 쿼리로 나눠 쓰는 규칙은 사이드바처럼 쿼리 공유 번호표를 먼저 본다.
    expect(areaIcon(menu({ menuNo: 2070000, modernRoute: '/admin/help/faq?tab=QNA' }))).toBe('icon-messagecirclequestion');
    expect(iconId(navIconForMenu(menu({ menuNo: 1000000, modernRoute: '/admin/work-hub' })))).toBe('icon-circledot');

    const { container } = render(navIconForArea(menu({ menuNo: 1000000, modernRoute: '/admin/work-hub' }), 'text-primary'));
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(container.firstElementChild).toHaveClass('text-primary');
  });

  it('자기 경로가 규칙에 없으면 번호표에 번호가 있어도, 하위가 모두 같은 아이콘이어도 대체 점이다', () => {
    // 관리자가 나의 업무(1000000)의 경로를 규칙 없는 화면으로 바꾼 경우다 — 접두만 닮은 경로도 규칙에 없다.
    expect(areaIcon(menu({ menuNo: 1000000, modernRoute: '/admin/agency-work', children: [child(11, '/survey'), child(12, '/survey/response')] }))).toBe('icon-circledot');
    expect(areaIcon(menu({ menuNo: 1000000, modernRoute: '/admin/work-hubs' }))).toBe('icon-circledot');
  });

  it('경로 없는 영역은 하위 메뉴가 모두 같은 아이콘이면 번호표보다 그 아이콘이 먼저다', () => {
    // 번호표의 참여(HeartHandshake)와 다른 아이콘으로 모이는 하위다.
    expect(areaIcon(menu({ menuNo: 9040401, children: [child(11, '/survey'), child(12, '/admin/survey/hub')] }))).toBe('icon-clipboardlist');
    // 권한으로 나의 업무의 경로가 떼이고(openableMenus) 결재함만 남은 경우다.
    expect(areaIcon(menu({ menuNo: 1000000, children: [child(21, '/approvals')] }))).toBe('icon-inbox');
    // 한 화면을 쿼리로 나눠 쓰는 하위(위키 2040000·질의응답 2070000)는 그 화면의 경로 규칙 아이콘으로 모인다 — 사이드바가 그 번호로
    //   가르는 아이콘(Library·MessageCircleQuestion)이 아니다. 실제 번호를 써야 사이드바 선택 함수를 재사용한 구현이 드러난다.
    expect(areaIcon(menu({ menuNo: 2000000, children: [child(2040000, '/admin/help/faq?tab=WIKI'), child(2070000, '/admin/help/faq?tab=QNA')] }))).toBe('icon-bookopen');
  });

  it('경로 없는 영역의 하위가 하나라도 다르거나 경로 없는 묶음이 섞이면 번호표로 고른다', () => {
    expect(areaIcon(menu({ menuNo: 9040401, children: [child(11, '/survey'), child(12, '/admin/survey/hub'), child(13, '/events')] }))).toBe('icon-hearthandshake');
    // 경로 없는 묶음의 아이콘은 모른다 — 나머지 하위가 모두 같아도 모이지 않는다.
    expect(areaIcon(menu({ menuNo: 2000000, children: [child(21), child(22, '/admin/help/faq?tab=WIKI'), child(23, '/admin/help/faq?tab=FAQ')] }))).toBe('icon-users');
  });

  it('경로가 없고 하위가 모이지 않는데 번호도 모르면 대체 점이다', () => {
    expect(areaIcon(menu({ menuNo: 777201, children: [child(11, '/survey'), child(12, '/events')] }))).toBe('icon-circledot');
    expect(areaIcon(menu({ menuNo: 777202 }))).toBe('icon-circledot');
  });

  it('기본 시드의 네 영역은 관리자·사용자 배정 모두 나의 업무·소통·지식·참여·관리 센터의 아이콘을 지킨다', () => {
    const routes = (start: number, list: string[]) => list.map((route, index) => child(start + index, route));
    // 경로 없는 묶음(메시지·연락처, 관리 센터의 묶음들)이다 — 하위 경로는 판정에 쓰이지 않는다.
    const group = (menuNo: number) => menu({ menuNo, menuNm: `묶음 ${menuNo}`, upMenuSn: 900, children: [child(menuNo + 1, '/note')] });
    const seedIcons = (areas: MenuInfo[]) => Object.fromEntries(areas.map((area) => [area.menuNo, areaIcon(area)]));
    const participation = menu({ menuNo: 9040401, children: routes(2010900, ['/survey', '/admin/survey/polls/participate', '/events']) });

    expect(seedIcons([
      menu({ menuNo: 1000000, modernRoute: '/admin/work-hub', children: routes(1060100, ['/smart-toolkit/dept-job', '/smart-toolkit/schedule',
        '/smart-toolkit/work-report', '/approvals', '/admin/collaboration/scraps', '/admin/notifications', '/search']) }),
      menu({ menuNo: 2000000, children: [group(1020000), ...routes(2040000, ['/admin/help?tab=COMMUNITY', '/admin/help/faq?tab=WIKI',
        '/admin/uss/olh/online-manual', '/admin/help/faq?tab=FAQ', '/admin/help/faq?tab=QNA'])] }),
      participation,
      menu({ menuNo: 9000000, children: [group(9020000), group(9020100), group(9030000), group(2030000),
        child(2010000, '/admin/survey/hub?tab=manage'), group(9010000), group(9040000), group(9040402)] }),
    ])).toEqual({ 1000000: 'icon-layoutgrid', 2000000: 'icon-users', 9040401: 'icon-hearthandshake', 9000000: 'icon-shieldcheck' });

    // 사용자 배정은 알림 센터·커뮤니티·온라인 매뉴얼이 없고 관리 센터가 없다.
    expect(seedIcons([
      menu({ menuNo: 1000000, modernRoute: '/admin/work-hub', children: routes(1060100, ['/smart-toolkit/dept-job', '/smart-toolkit/schedule',
        '/smart-toolkit/work-report', '/approvals', '/admin/collaboration/scraps', '/search']) }),
      menu({ menuNo: 2000000, children: [group(1020000), ...routes(2040000, ['/admin/help/faq?tab=WIKI', '/admin/help/faq?tab=FAQ', '/admin/help/faq?tab=QNA'])] }),
      participation,
    ])).toEqual({ 1000000: 'icon-layoutgrid', 2000000: 'icon-users', 9040401: 'icon-hearthandshake' });
  });
});
