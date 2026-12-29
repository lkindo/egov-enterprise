import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@/services/foundation/auth/authService';
import type { MenuInfo } from '@/types/foundation/menu';
import { expectNoAxeViolations } from '@/test-utils/axe';
import { Header } from '../header';
import { HeaderNotifications } from '../header-notifications';

const testState = vi.hoisted(() => ({
  user: null as UserInfo | null,
  logout: vi.fn(async () => undefined),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  setActiveMenuNo: vi.fn(),
  unreadCount: 0,
  activeMenuNo: 1000000,
  setLocationInMenu: undefined as ((inMenu: boolean) => void) | undefined,
}));

vi.mock('next-themes', () => ({
  useTheme: () => ({ setTheme: vi.fn(), resolvedTheme: 'light' }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: testState.routerPush, replace: testState.routerReplace }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: testState.user, logout: testState.logout }),
}));

vi.mock('@/contexts/LayoutContext', () => ({
  useLayout: () => ({
    isSidebarOpen: false,
    toggleSidebar: vi.fn(),
    activeMenuNo: testState.activeMenuNo,
    setActiveMenuNo: testState.setActiveMenuNo,
  }),
}));

vi.mock('@/lib/hooks/use-notifications', () => ({
  useNotifications: () => ({
    notifications: [],
    unreadCount: testState.unreadCount,
    error: null,
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../../ui/app-notification-drawer', () => ({
  AppNotificationDrawer: () => null,
}));

vi.mock('../HeaderSearchParamSync', () => ({
  // 머리글이 넘긴 '주소가 메뉴 트리 안인가' 알림을 잡아 두고 시험이 직접 부른다.
  HeaderSearchParamSync: ({ setLocationInMenu }: { setLocationInMenu?: (inMenu: boolean) => void }) => {
    testState.setLocationInMenu = setLocationInMenu;
    return null;
  },
}));

const headMenus: MenuInfo[] = [
  {
    menuNo: 1000000,
    menuNm: '업무 공간',
    upperMenuId: 0,
    upMenuSn: 0,
    menuOrdr: 1,
    modernRoute: '/admin/work-hub',
  },
];

function renderHeader(user: (Omit<UserInfo, 'groups' | 'permissions' | 'authorizationVersion'> & Partial<Pick<UserInfo, 'groups' | 'permissions' | 'authorizationVersion'>>) | null, menus: MenuInfo[] = headMenus) {
  testState.user = user ? { groups: [], permissions: [], authorizationVersion: 'v1', ...user } : null;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <Header initialMenus={menus} />
    </QueryClientProvider>,
  );
}

async function openAccountMenu() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /사용자 계정 메뉴$/ }));
}

function queryAccountLink(href: string) {
  return document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
}

describe('Header account navigation authorization', () => {
  beforeEach(() => {
    testState.user = null;
    testState.unreadCount = 0;
    testState.logout.mockClear();
    testState.routerPush.mockClear();
    testState.routerReplace.mockClear();
    testState.activeMenuNo = 1000000;
    testState.setLocationInMenu = undefined;
  });

  /*
    [2026-10-28 D6-2] 모든 화면이 공유하는 셸 머리글을 axe 로 본다 — 계정 메뉴 단추(보이는 이름·'사용자'가 이름 안에 있어야 한다)와
    읽지 않은 배지가 있는 알림 벨, 열린 계정 메뉴의 항목. 종전에는 axe 4.14 의 label-content-name-mismatch 를 격리 E2E 에서야
    알았다(#987). 계정 메뉴는 Popover Portal 로 body 에 그려지므로 body 전체를 대상으로 삼는다.
  */
  it('통합로그인을 쓰는 배포에서만 계정 메뉴에 연결 항목을 보인다', async () => {
    const first = renderHeader({ id: 'user1', name: '사용자1' } as never);
    await openAccountMenu();
    expect(screen.queryByRole('button', { name: '통합로그인 연결' })).not.toBeInTheDocument();
    first.unmount();
    document.documentElement.setAttribute('data-sso-label', '통합로그인');
    try {
      renderHeader({ id: 'user1', name: '사용자1' } as never);
      await openAccountMenu();
      expect(screen.getByRole('button', { name: '통합로그인 연결' })).toBeInTheDocument();
    } finally { document.documentElement.removeAttribute('data-sso-label'); }
  });

  it('계정 메뉴를 연 머리글과 읽지 않은 알림 벨에 axe 위반이 없다', async () => {
    testState.unreadCount = 3;
    renderHeader({ id: 'menu-reader', name: '메뉴 조회 사용자', role: 'USER', permissions: ['MENU_READ', 'NOTI_READ'], authorizationVersion: 'v2' });

    const bellButton = await screen.findByRole('button', { name: '알림, 읽지 않음 3건' });
    expect(bellButton).toBeInTheDocument();
    const unreadBadge = bellButton.querySelector('[data-slot="badge"]');
    expect(unreadBadge).not.toBeNull();
    expect(unreadBadge).toHaveClass('bg-destructive', 'text-destructive-foreground');
    await openAccountMenu();
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeInTheDocument();

    await expectNoAxeViolations(document.body);
  });

  it('320px header keeps its controls while using compact row spacing', async () => {
    const { container } = renderHeader(null);

    expect(await screen.findByRole('link', { name: '로그인 이동' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '주 메뉴 열기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '테마 변경' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '알림' })).not.toBeInTheDocument();

    const headerRow = container.querySelector('header > div.flex');
    expect(headerRow).not.toBeNull();
    expect(headerRow).toHaveClass('gap-3', 'sm:gap-4');
    expect(headerRow).not.toHaveClass('gap-4');
  });

  it('알림 벨은 현재 NOTI_READ 권한에만 보이고 같은 계정의 철회에도 사라진다', () => {
    testState.user = { id: 'notification-user', name: '알림 사용자', groups: [], permissions: ['NOTI_READ'], authorizationVersion: 'v1' };
    const { rerender } = render(<HeaderNotifications />);
    expect(screen.getByRole('button', { name: '알림' })).toBeInTheDocument();

    testState.user = { ...testState.user, permissions: [], authorizationVersion: 'v2' };
    rerender(<HeaderNotifications />);
    expect(screen.queryByRole('button', { name: '알림' })).not.toBeInTheDocument();

    testState.user = { ...testState.user, permissions: ['NOTI_READ'], authorizationVersion: '' };
    rerender(<HeaderNotifications />);
    expect(screen.queryByRole('button', { name: '알림' })).not.toBeInTheDocument();
  });

  it('일반 사용자는 userSe 값과 무관하게 관리자 전용 링크를 볼 수 없다', async () => {
    renderHeader({ id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'SYS' });

    await openAccountMenu();

    expect(queryAccountLink('/admin/workspace/my-page')).not.toBeInTheDocument();
    expect(queryAccountLink('/admin/system/menus')).not.toBeInTheDocument();
    expect(screen.getByText('사용자')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeInTheDocument();
  });

  it.each([undefined, 'ADMINISTRATOR'])('role이 %s이면 관리자 전용 링크를 볼 수 없다', async (role) => {
    renderHeader({ id: 'unknown-user', name: '역할 미확인 사용자', role, userSe: 'ADM' });

    await openAccountMenu();

    expect(queryAccountLink('/admin/workspace/my-page')).not.toBeInTheDocument();
    expect(queryAccountLink('/admin/system/menus')).not.toBeInTheDocument();
  });

  it.each(['ADMIN', 'SYSTEM', 'ROLE_ADMIN', 'ROLE_SYSTEM'])('legacy role %s alone does not grant menu administration', async (role) => {
    renderHeader({ id: `${role.toLowerCase()}-user`, name: '관리 사용자', role, userSe: 'USR' });

    await openAccountMenu();
    expect(queryAccountLink('/admin/system/menus')).not.toBeInTheDocument();
  });

  it('provides menu navigation from an explicit permission independently of role', async () => {
    renderHeader({ id: 'menu-reader', name: '메뉴 조회 사용자', role: 'USER', permissions: ['MENU_READ'], authorizationVersion: 'v2' });

    await openAccountMenu();

    expect(screen.getByText('사용자')).toBeInTheDocument();
    /*
      [2026-09-08 PD-MYPG-001] '마이페이지 환경 설정' 링크를 걷었다 — 그 화면과 API 를 함께
      제거했기 때문이다. 관리자 전용 링크 노출 계약 자체는 시스템 메뉴 관리로 계속 검증한다.
    */
    expect(queryAccountLink('/admin/workspace/my-page')).not.toBeInTheDocument();
    expect(queryAccountLink('/admin/system/menus')).toHaveAttribute(
      'href',
      '/admin/system/menus',
    );
    expect(screen.getByRole('link', { name: '시스템 메뉴 관리 이동' })).toBeInTheDocument();
  });

  it('로그아웃 후 현재 화면을 history에 남기지 않고 로그인으로 이동한다', async () => {
    renderHeader({ id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' });
    await openAccountMenu();

    await userEvent.click(screen.getByRole('button', { name: '로그아웃' }));

    expect(testState.logout).toHaveBeenCalledOnce();
    expect(testState.routerReplace).toHaveBeenCalledWith('/login');
    expect(testState.routerPush).not.toHaveBeenCalledWith('/login');
  });

  it('로그아웃 요청이 실패해도 로그인 화면으로 이탈한다', async () => {
    testState.logout.mockRejectedValueOnce(new Error('network failure'));
    renderHeader({ id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' });
    await openAccountMenu();

    await userEvent.click(screen.getByRole('button', { name: '로그아웃' }));

    expect(testState.routerReplace).toHaveBeenCalledWith('/login');
  });

  it('위험한 route는 메뉴 ID에 고정된 경로로 우회하지 않고 이동을 막는다', async () => {
    renderHeader(
      { id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' },
      [menuWithRoute({
        menuNo: 1000000,
        menuNm: '업무 공간',
        modernRoute: '//evil.example/phish',
        chkURL: '/unsafe-silent-fallback',
      })],
    );

    expect(await screen.findByRole('button', { name: '업무 공간 이동 불가' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: '업무 공간' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href="//evil.example/phish"]')).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/unsafe-silent-fallback"]')).not.toBeInTheDocument();
  });

  it('이동할 경로와 하위 메뉴가 없으면 비이동 disabled 항목으로 렌더한다', async () => {
    renderHeader(
      { id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' },
      [menuWithRoute({
        menuNo: 7777777,
        menuNm: '계약 밖 메뉴',
        modernRoute: 'https://evil.example/phish',
      })],
    );

    expect(await screen.findByRole('button', { name: '계약 밖 메뉴 이동 불가' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: '계약 밖 메뉴' })).not.toBeInTheDocument();
  });

  it('주소가 없는 상위 폴더는 이동 없이 해당 영역의 메뉴를 보여 준다', async () => {
    renderHeader(
      { id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' },
      [menuWithRoute({ menuNo: 42, menuNm: '참여', modernRoute: '', children: [
        menuWithRoute({ menuNo: 43, menuNm: '설문 참여', modernRoute: '/survey' }),
      ] })],
    );
    await userEvent.click(await screen.findByRole('button', { name: '참여 메뉴 보기' }));
    expect(testState.setActiveMenuNo).toHaveBeenCalledWith(42);
    expect(testState.routerPush).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: '참여' })).not.toBeInTheDocument();
  });

  // 일반 사용자에게 링크로 그려지는 경로 — 게이트 밖 레거시 경로라 생성물의 화면 구성과 무관하다.
  const locationMenus = () => [
    menuWithRoute({ menuNo: 1000000, menuNm: '업무 공간', modernRoute: 'legacy/selectMenu.do?menuNo=7' }),
    menuWithRoute({ menuNo: 42, menuNm: '참여', modernRoute: '', children: [
      menuWithRoute({ menuNo: 43, menuNm: '설문 참여', modernRoute: '/survey' }),
    ] }),
  ];

  it('현재 영역 알약은 카드 면·테두리·굵은 글자·primary 아이콘이고, 나머지 영역은 중립 호버만 갖는다', async () => {
    renderHeader({ id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' }, locationMenus());
    const current = await screen.findByRole('link', { name: '업무 공간' });
    // 주소가 메뉴 트리 안이라는 알림을 받은 뒤의 모양이다.
    act(() => testState.setLocationInMenu!(true));
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current).toHaveClass('border', 'border-primary/40', 'bg-card', 'font-bold', 'text-foreground', 'shadow-xs');
    expect([...current.classList].filter((name) => name.startsWith('dark:') || /surface-inverse/.test(name))).toEqual([]);
    // 레거시 경로는 아이콘 규칙에 없어 번호(1000000)와 무관하게 대체 점이다.
    const icon = current.querySelector('[data-testid="icon-circledot"]');
    expect(icon).toHaveClass('text-primary');
    expect(icon).not.toHaveClass('scale-110');
    const other = screen.getByRole('button', { name: '참여 메뉴 보기' });
    expect(other).toHaveAttribute('aria-pressed', 'false');
    expect(other).toHaveClass('font-medium', 'text-muted-foreground', 'hover:bg-muted', 'hover:text-foreground');
    expect(other).not.toHaveClass('bg-card');
    // 영역 묶음은 불투명 면이다 — 반투명이면 선택 틴트의 바탕이 머리글 아래로 스크롤되는 내용에 따라 바뀌어 아이콘 대비가 3:1 아래로 내려간다.
    const domainGroup = screen.getByRole('navigation', { name: '서비스 영역' });
    expect(domainGroup).toHaveClass('bg-muted');
    expect(domainGroup).not.toHaveClass('bg-muted/50');
  });

  it('주소가 메뉴 트리 밖이면 경로 있는 영역의 현재 위치 표지와 활성 모양을 끈다', async () => {
    renderHeader({ id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' }, locationMenus());
    const workspace = await screen.findByRole('link', { name: '업무 공간' });
    const participation = screen.getByRole('button', { name: '참여 메뉴 보기' });

    // 알림 전(판정 전): 준비 신호가 없고, 펼친 영역이어도 현재 위치가 아니다 — 표지도 모양도 다른 비활성 영역과 같다.
    const banner = screen.getByRole('banner');
    expect(banner).not.toHaveAttribute('data-menu-location');
    expect(workspace).not.toHaveAttribute('aria-current');
    expect(workspace.className).toBe(participation.className);

    act(() => testState.setLocationInMenu!(true));
    expect(banner).toHaveAttribute('data-menu-location', 'in');
    expect(workspace).toHaveAttribute('aria-current', 'true');
    expect(workspace.className).not.toBe(participation.className);

    act(() => testState.setLocationInMenu!(false));
    expect(banner).toHaveAttribute('data-menu-location', 'out');
    expect(workspace).not.toHaveAttribute('aria-current');
    expect(workspace.className).toBe(participation.className);
  });

  it('경로 없는 영역의 눌림(펼침)은 트리 밖 주소에서도 남는다', async () => {
    testState.activeMenuNo = 42;
    renderHeader({ id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' }, locationMenus());

    expect(await screen.findByRole('button', { name: '참여 메뉴 보기' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('link', { name: '업무 공간' })).not.toHaveAttribute('aria-current');
  });

  it('relative legacy .do route는 내부 경로로 정규화한다', async () => {
    renderHeader(
      { id: 'ordinary-user', name: '일반 사용자', role: 'USER', userSe: 'USR' },
      [menuWithRoute({
        menuNo: 7777778,
        menuNm: '레거시 메뉴',
        // [2026-10-05] chkURL 은 목적지가 아니다 — 레거시 .do 경로는 메뉴 경로(modernRoute)로 온다.
        modernRoute: 'legacy/selectMenu.do?menuNo=7#result',
      })],
    );

    expect(await screen.findByRole('link', { name: '레거시 메뉴' })).toHaveAttribute(
      'href',
      '/legacy/selectMenu.do?menuNo=7#result',
    );
  });
});

function menuWithRoute(overrides: Partial<MenuInfo>): MenuInfo {
  return {
    menuNo: 1,
    menuNm: '메뉴',
    upperMenuId: 0,
    upMenuSn: 0,
    menuOrdr: 1,
    ...overrides,
  };
}
