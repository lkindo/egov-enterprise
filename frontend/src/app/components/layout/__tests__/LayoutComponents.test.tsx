vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { render, act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { Sidebar } from '../sidebar';
import { HeaderSearchParamSync } from '../HeaderSearchParamSync';
import { LayoutProvider, useLayout } from '@/contexts/LayoutContext';
import { ConfirmProvider } from '@/app/components/ui/confirm-modal';
import type { MenuInfo } from '@/types/foundation/menu';
import { SITE_IDENTITY } from '@/config/site-identity';
import { pageInProjection } from '@/test-utils/projection';

vi.unmock('@/app/components/ui/confirm-modal');

// 고정 메뉴의 경로 — 원본에서는 로그인만 요구하는 관리 화면이 게이트를 통과하는지를 함께 본다. 그 화면이 투영으로 빠진
//   생성물에는 그런 관리 화면이 없으므로 관리 밖 core 경로로 본다(page 파일이 원장에 있고 실제로 없을 때다).
const WORK_HUB_ROUTE = pageInProjection('/admin/work-hub') ? '/admin/work-hub' : '/smart-toolkit/dept-job';
const COLLABORATION_ROUTE = pageInProjection('/admin/collaboration') ? '/admin/collaboration' : '/search';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'layout-user', groups: ['USER'], permissions: [], authorizationVersion: 'v1' } }),
}));

const navigation = vi.hoisted(() => ({ pathname: '/', searchParams: new URLSearchParams() }));

beforeEach(() => {
  navigation.pathname = '/';
  navigation.searchParams = new URLSearchParams();
});

// Mock next/navigation
// [2026-11-26 ADR-0063] 좁은 화면 서랍의 언어 선택기가 서버 렌더를 다시 받으려고 라우터를 쓴다.
vi.mock('next/navigation', () => ({
 usePathname: () => navigation.pathname,
 useSearchParams: () => navigation.searchParams,
 useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} }),
}));

const sidebarMenus = [
  {
    menuNo: 1000000,
    menuNm: '업무 공간',
    children: [{ menuNo: 1000001, menuNm: '업무 홈', modernRoute: WORK_HUB_ROUTE }],
  },
  {
    menuNo: 2000000,
    menuNm: '커뮤니티',
    children: [{ menuNo: 2000001, menuNm: '커뮤니티 홈', modernRoute: COLLABORATION_ROUTE }],
  },
] as MenuInfo[];

function SidebarHarness({ after }: { after?: React.ReactNode }) {
  const { toggleSidebar } = useLayout();
  return (
    <>
      <a href="#sidebar-harness-main" data-sidebar-modal-background="skip-link">
        본문 바로가기
      </a>
      <header data-sidebar-modal-background="header" aria-hidden="false">
        <button type="button" onClick={toggleSidebar}>메뉴 열기</button>
      </header>
      <main
        id="sidebar-harness-main"
        data-sidebar-modal-background="main"
        inert
        aria-hidden="false"
      >
        본문
      </main>
      <Sidebar initialMenus={sidebarMenus} />
      {after}
    </>
  );
}

function renderSidebar(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ConfirmProvider><LayoutProvider>{ui}</LayoutProvider></ConfirmProvider>
    </QueryClientProvider>,
  );
}

function SynchronizedSidebar() {
  const { activeMenuNo, setActiveMenuNo } = useLayout();
  return <>
    <HeaderSearchParamSync menus={sidebarMenus} activeMenuNo={activeMenuNo} setActiveMenuNo={setActiveMenuNo} />
    <Sidebar initialMenus={sidebarMenus} />
  </>;
}

describe('Sidebar responsive primary navigation', () => {
  it.each([
    {
      name: '정확한 경로', pathname: COLLABORATION_ROUTE, query: '', menus: sidebarMenus,
      selected: '커뮤니티', visible: '커뮤니티 홈', absent: '업무 홈',
    },
    {
      name: '같은 경로의 메뉴 쿼리', pathname: COLLABORATION_ROUTE, query: 'tab=second&page=2',
      menus: sidebarMenus.map((menu, index) => ({
        ...menu,
        children: menu.children!.map((child) => ({
          ...child, modernRoute: `${COLLABORATION_ROUTE}?tab=${index === 0 ? 'first' : 'second'}`,
        })),
      })),
      selected: '커뮤니티', visible: '커뮤니티 홈', absent: '업무 홈',
    },
    {
      name: '미일치 URL의 첫 영역 fallback', pathname: '/unmapped-route', query: '', menus: sidebarMenus,
      selected: '업무 공간', visible: '업무 홈', absent: '커뮤니티 홈',
    },
  ])('$name에 맞는 영역을 SSR부터 선택하고 hydration 후에도 유지한다', async (scenario) => {
    navigation.pathname = scenario.pathname;
    navigation.searchParams = new URLSearchParams(scenario.query);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    queryClient.setQueryData(['menus', 'bookmarks', 'layout-user', 'v1'], { bookmarks: [], unavailableCount: 0 });
    const tree = <QueryClientProvider client={queryClient}>
      <ConfirmProvider><LayoutProvider><Sidebar initialMenus={scenario.menus} /></LayoutProvider></ConfirmProvider>
    </QueryClientProvider>;
    const container = document.createElement('div');
    const onRecoverableError = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      container.innerHTML = renderToString(tree);
      document.body.append(container);
      const assertSelection = () => {
        const menuTree = within(container).getByRole('navigation', { name: '주 메뉴 탐색' });
        expect(within(menuTree).getByRole('button', { name: scenario.selected })).toHaveAttribute('aria-pressed', 'true');
        expect(within(menuTree).getByRole('link', { name: scenario.visible })).toBeInTheDocument();
        expect(within(menuTree).queryByRole('link', { name: scenario.absent })).not.toBeInTheDocument();
      };
      // HeaderSearchParamSync의 effect가 실행되기 전 서버 HTML 자체가 정확해야 한다.
      assertSelection();
      await act(async () => { root = hydrateRoot(container, tree, { onRecoverableError }); });
      assertSelection();
      expect(onRecoverableError).not.toHaveBeenCalled();
    } finally {
      if (root) await act(async () => { root!.unmount(); });
      container.remove();
      queryClient.clear();
    }
  });

  it('정본 URL로 처음 진입할 때 좌측 기본 영역이 상단의 현재 위치 선택을 덮어쓰지 않는다', async () => {
    navigation.pathname = COLLABORATION_ROUTE;
    const user = userEvent.setup();
    renderSidebar(<SynchronizedSidebar />);
    const navigationTree = await screen.findByRole('navigation', { name: '주 메뉴 탐색' });
    const community = within(navigationTree).getByRole('button', { name: '커뮤니티' });
    const workspace = within(navigationTree).getByRole('button', { name: '업무 공간' });

    await waitFor(() => expect(community).toHaveAttribute('aria-pressed', 'true'));
    expect(within(navigationTree).getByRole('link', { name: '커뮤니티 홈', current: 'page' })).toBeInTheDocument();
    expect(within(navigationTree).getAllByRole('link', { current: 'page' })).toHaveLength(1);

    // 같은 페이지에서 다른 영역을 펼치는 동작은 유지한다.
    await user.click(workspace);
    expect(workspace).toHaveAttribute('aria-pressed', 'true');
    expect(within(navigationTree).getByRole('link', { name: '업무 홈' })).toBeInTheDocument();
  });

  it('서비스 영역과 하위 메뉴를 하나의 semantic nav tree에 한 번씩 렌더한다', async () => {
    const user = userEvent.setup();
    renderSidebar(<Sidebar initialMenus={sidebarMenus} />);

    const navigation = await screen.findByRole('navigation', { name: '주 메뉴 탐색' });
    const workspace = within(navigation).getByRole('button', { name: '업무 공간' });
    const community = within(navigation).getByRole('button', { name: '커뮤니티' });
    expect(within(navigation).getAllByRole('button', { name: '업무 공간' })).toHaveLength(1);
    expect(within(navigation).getAllByRole('button', { name: '커뮤니티' })).toHaveLength(1);
    expect(within(navigation).getByRole('link', { name: /업무 홈/ })).toBeInTheDocument();

    await waitFor(() => expect(workspace).toHaveAttribute('aria-pressed', 'true'));
    await user.click(community);
    expect(community).toHaveAttribute('aria-pressed', 'true');
    expect(workspace).toHaveAttribute('aria-pressed', 'false');
    // 선택한 영역은 연한 틴트 면 + 굵은 글자이고, 나머지는 보통 굵기다 — 굵기가 색 밖의 선택 단서다.
    expect(community).toHaveClass('bg-primary/10', 'font-bold', 'text-foreground', 'hover:bg-primary/10');
    expect(workspace).toHaveClass('font-medium', 'text-muted-foreground');
    expect(workspace).not.toHaveClass('bg-primary/10');
    expect([...community.classList].filter((name) => /^dark:(?:hover:)?(?:bg|text)-|surface-inverse|shadow-/.test(name))).toEqual([]);
    await waitFor(() => expect(within(navigation).getByRole('link', { name: /커뮤니티 홈/ })).toBeInTheDocument());
  });

  it('닫힘 상태는 CSS visibility로만 전환하고 공유 tree에 inert·aria-hidden을 두지 않는다', () => {
    const { container } = renderSidebar(<SidebarHarness />);
    const aside = container.querySelector('aside');

    expect(aside).toHaveClass('invisible', '-translate-x-full', 'lg:visible', 'lg:translate-x-0');
    expect(aside).not.toHaveAttribute('inert');
    expect(aside).not.toHaveAttribute('aria-hidden');
    expect(screen.getAllByRole('navigation', { name: '주 메뉴 탐색' })).toHaveLength(1);
  });

  it('서랍 배경막은 흐림 없는 어두운 막이다', () => {
    renderSidebar(<SidebarHarness />);
    // 닫힌 동안 배경막은 hidden 이라 접근성 트리에서 빠지고 계산된 이름도 비므로 aria-label 로 찾는다.
    const backdrop = screen.getByLabelText('주 메뉴 닫기', { selector: 'button' });
    expect(backdrop).toHaveClass('bg-black/40', 'dark:bg-black/60');
    expect(backdrop).not.toHaveClass('backdrop-blur-sm');
  });

  it('열림 상태에서 닫기 버튼으로 포커스를 옮기고 ESC 후 trigger로 복귀한다', async () => {
    const user = userEvent.setup();
    const { container } = renderSidebar(<SidebarHarness />);
    const opener = screen.getByRole('button', { name: '메뉴 열기' });
    const header = container.querySelector<HTMLElement>('[data-sidebar-modal-background="header"]')!;
    const main = container.querySelector<HTMLElement>('[data-sidebar-modal-background="main"]')!;

    await user.click(opener);
    expect(screen.getByRole('button', { name: '사이드바 닫기' })).toHaveFocus();
    expect(container.querySelector('aside')).toHaveClass('visible', 'translate-x-0');
    expect(header).not.toHaveAttribute('inert');
    expect(header).toHaveAttribute('aria-hidden', 'false');
    expect(main).toHaveAttribute('inert');
    expect(main).toHaveAttribute('aria-hidden', 'false');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(opener).toHaveFocus());
    expect(container.querySelector('aside')).toHaveClass('invisible', '-translate-x-full');
  });

  it('서랍 밖으로 초점이 가면 닫고 초점은 간 자리에 둔다 — 연 단추로 되돌리지 않는다', async () => {
    const user = userEvent.setup();
    const { container } = renderSidebar(<SidebarHarness after={<a href="#after">서랍 뒤 링크</a>} />);
    const opener = screen.getByRole('button', { name: '메뉴 열기' });
    await user.click(opener);
    expect(screen.getByRole('button', { name: '사이드바 닫기' })).toHaveFocus();

    const outside = screen.getByRole('link', { name: '서랍 뒤 링크' });
    act(() => outside.focus());

    await waitFor(() => expect(container.querySelector('aside')).toHaveClass('invisible', '-translate-x-full'));
    expect(outside).toHaveFocus();
  });

  it('서랍 안 빈 곳을 누르거나 서랍에서 연 확인 창으로 초점이 가면 닫지 않는다', async () => {
    const user = userEvent.setup();
    const { container } = renderSidebar(<SidebarHarness after={
      <div role="dialog" aria-label="서랍에서 연 확인 창"><button type="button">확인 창 취소</button></div>
    } />);
    await user.click(screen.getByRole('button', { name: '메뉴 열기' }));
    const aside = container.querySelector('aside')!;

    // 초점을 받지 않는 글자를 누르면 초점은 body 로 간다(relatedTarget null).
    await user.click(within(aside).getByText('전체 메뉴'));
    expect(aside).toHaveClass('visible', 'translate-x-0');

    const dialogButton = screen.getByRole('button', { name: '확인 창 취소' });
    act(() => dialogButton.focus());
    expect(aside).toHaveClass('visible', 'translate-x-0');
    expect(dialogButton).toHaveFocus();
  });

  it('닫기 단추·배경막으로 닫으면 연 단추로 초점을 돌려보낸다', async () => {
    const user = userEvent.setup();
    const { container } = renderSidebar(<SidebarHarness />);
    const opener = screen.getByRole('button', { name: '메뉴 열기' });

    await user.click(opener);
    await user.click(screen.getByRole('button', { name: '사이드바 닫기' }));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(container.querySelector('aside')).toHaveClass('invisible', '-translate-x-full');

    await user.click(opener);
    // 배경막은 tabIndex=-1 단추라 누르면 초점을 받는다 — 그 초점을 '밖으로 나감'으로 보면 복귀 없이 닫힌다.
    await user.click(screen.getByRole('button', { name: '주 메뉴 닫기' }));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(container.querySelector('aside')).toHaveClass('invisible', '-translate-x-full');
  });

  it('렌더 중 viewport JS를 조회하지 않는다', () => {
    vi.mocked(window.matchMedia).mockClear();
    renderSidebar(<Sidebar initialMenus={sidebarMenus} />);
    expect(window.matchMedia).not.toHaveBeenCalled();
  });

  it('서랍 머리의 홈 링크 이름은 보이는 로고 글자를 낱말로 갈라 시작하고 목적을 덧붙인다(WCAG 2.5.3)', () => {
    renderSidebar(<Sidebar initialMenus={sidebarMenus} />);
    const { logoMark, siteShortName, portalShortName } = SITE_IDENTITY;
    const home = screen.getByRole('link', { name: `${logoMark} ${siteShortName} ${portalShortName} 메인 화면으로 이동` });

    expect(home).toHaveAttribute('href', '/');
    expect(home).not.toHaveAttribute('aria-label');
  });
});
