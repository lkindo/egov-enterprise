import { act, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * [2026-10-01] 현재 위치 경로는 메뉴 트리가 원천이다. 화면이 넘긴 고정 경로는 메뉴에 없는 화면의 대체값과
 * 하위 화면(상세)의 마지막 한 단계로만 쓴다 — 종전에는 고정 경로가 메뉴 트리를 통째로 덮어 옛 이름이 보였다.
 */
const nav = vi.hoisted(() => ({ pathname: '/admin/system/menus', getHeadMenus: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => <a href={href} {...props}>{children}</a>,
}));
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: nav.getHeadMenus } }));

import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from '@tanstack/react-query';
import { rememberBrowserQueryClient } from '@/lib/query/browser-query-client';
import { DynamicBreadcrumb } from '../DynamicBreadcrumb';
import { PageHeader } from '../page-header';

const menus = [{
  menuNo: 1, menuNm: '관리 센터', useYn: 'Y', modernRoute: '/admin',
  children: [{ menuNo: 2, menuNm: '메뉴 관리', useYn: 'Y', modernRoute: '/admin/system/menus', children: [] }],
}];

const crumbs = () => within(screen.getByRole('navigation', { name: '현재 위치' })).getAllByRole('listitem').map((li) => (li.textContent ?? '').replace(/^(Home |ChevronRight)/, '').trim());

describe('DynamicBreadcrumb', () => {
  beforeEach(() => {
    nav.pathname = '/admin/system/menus';
    nav.getHeadMenus.mockReset().mockResolvedValue(menus);
  });

  it('메뉴에 있는 화면은 화면이 넘긴 옛 이름 대신 메뉴 트리 이름을 보인다', async () => {
    render(<DynamicBreadcrumb customItems={[{ name: '시스템관리' }, { name: '메뉴관리' }]} currentLabel="메뉴 관리" />);
    await waitFor(() => expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리']));
    expect(screen.queryByText('시스템관리')).not.toBeInTheDocument();
  });

  it('메뉴의 하위 화면(상세)은 메뉴 경로 뒤에 마지막 한 단계만 덧붙인다', async () => {
    nav.pathname = '/admin/system/menus/12';
    render(<DynamicBreadcrumb customItems={[{ name: '운영지원' }, { name: '메뉴 상세' }]} />);
    await waitFor(() => expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리', '메뉴 상세']));
    expect(screen.getByText('메뉴 상세')).toHaveAttribute('aria-current', 'page');
  });

  // 위 대역의 useSearchParams 는 렌더마다 새 객체다. 조회 조건을 객체로 비교하면 메뉴 조회가 끝없이 다시 돌아 시험이 멈췄다.
  it('같은 주소면 렌더가 거듭돼도 메뉴를 한 번만 읽는다', async () => {
    render(<DynamicBreadcrumb customItems={[{ name: '메뉴 관리' }]} />);
    await waitFor(() => expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리']));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(nav.getHeadMenus).toHaveBeenCalledTimes(1);
  });

  it('메뉴 트리에 없는 화면이면 화면이 넘긴 경로를 대체값으로 쓴다', async () => {
    nav.pathname = '/approvals';
    render(<DynamicBreadcrumb customItems={[{ name: '업무' }, { name: '결재함' }]} />);
    await waitFor(() => expect(nav.getHeadMenus).toHaveBeenCalled());
    expect(crumbs()).toEqual(['홈', '업무', '결재함']);
    // 현재 위치는 마지막 항목 하나다 — 링크 없는 중간 항목('업무')까지 현재로 표시하면 화면 낭독기가 위치를 가르지 못한다.
    expect(screen.getByText('결재함')).toHaveAttribute('aria-current', 'page');
    expect(document.querySelectorAll('[aria-current]')).toHaveLength(1);
  });

  it('공백 없는 긴 이름도 좁은 폭에서 항목 안에서 접힌다 — 낱말 단위 줄바꿈(break-keep)에 한 줄보다 긴 낱말의 접기를 짝으로 둔다', async () => {
    // 안내 페이지는 게시된 제목 전체를 마지막 항목으로 넘긴다. break-keep 만 두면 공백 없는 긴 한글 제목이 320px 에서 가로로 넘친다.
    const longTitle = '개인정보처리방침및영상정보처리기기운영관리방침안내';
    nav.pathname = '/pages/privacy';
    render(<DynamicBreadcrumb customItems={[{ name: '안내' }, { name: longTitle }]} />);
    await waitFor(() => expect(nav.getHeadMenus).toHaveBeenCalled());

    const item = screen.getByText(longTitle).closest('li');
    expect(item).toHaveClass('break-keep', '[overflow-wrap:anywhere]');
  });

  it('경로는 면·테두리·그림자·안쪽 여백 없는 글줄이고 순서 목록과 현재 위치 표시는 그대로다', async () => {
    nav.pathname = '/approvals';
    render(<DynamicBreadcrumb customItems={[{ name: '업무' }, { name: '결재함' }]} />);
    await waitFor(() => expect(nav.getHeadMenus).toHaveBeenCalled());
    const trail = screen.getByRole('navigation', { name: '현재 위치' });
    expect(trail.className.split(/\s+/).filter((token) => /^(bg-|border|shadow|rounded|p[xy]?-)/.test(token))).toEqual([]);
    expect(trail.querySelector(':scope > ol > li')).not.toBeNull();
    expect(screen.getByText('결재함')).toHaveAttribute('aria-current', 'page');
  });

  it('경로 중간 링크의 호버는 중립 글자색이다', async () => {
    render(<DynamicBreadcrumb />);
    const parent = await screen.findByRole('link', { name: '관리 센터' });
    expect(parent).toHaveClass('hover:text-foreground');
    expect(parent).not.toHaveClass('hover:text-primary');
  });

  it('PageHeader 제목은 목록 표준 크기이고 장식 막대가 없다', async () => {
    render(<PageHeader title="코드 관리" />);
    await waitFor(() => expect(nav.getHeadMenus).toHaveBeenCalled());
    const title = screen.getByRole('heading', { level: 1, name: '코드 관리' });
    expect(title).toHaveClass('text-xl', 'font-bold', 'tracking-tight');
    expect(title.className).not.toMatch(/text-[2-5]xl|hub-title|tracking-tighter/);
    expect(title.parentElement?.children).toHaveLength(1);
  });
  it('[2026-11-25] 늦게 도착한 이전 주소의 메뉴 응답은 경로를 덮지 않는다', async () => {
    let releaseFirst: (value: typeof menus) => void = () => {};
    nav.getHeadMenus.mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = resolve; }))
      .mockResolvedValue(menus);
    nav.pathname = '/admin';
    const { rerender } = render(<DynamicBreadcrumb customItems={[{ name: '관리 센터' }]} />);
    nav.pathname = '/admin/system/menus';
    rerender(<DynamicBreadcrumb customItems={[{ name: '관리 센터' }]} />);
    await waitFor(() => expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리']));

    releaseFirst(menus);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리']);
  });

  it('[2026-11-25] 로그인한 화면에서는 머리글·사이드바가 켜 둔 메뉴 조회 캐시를 쓴다 — 이동마다 다시 읽지 않는다', async () => {
    const client = rememberBrowserQueryClient(new QueryClient());
    client.setQueryData(['menus', 'head', 'u1', 'v1'], menus);
    // 머리글 대역 — 사용자·인가 버전이 든 키로 메뉴 조회를 켜 둔다(실제 머리글도 같은 키 모양이다).
    function HeaderStub() {
      useQuery({ queryKey: ['menus', 'head', 'u1', 'v1'], queryFn: () => menus, staleTime: 5 * 60 * 1000 });
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <HeaderStub />
        <DynamicBreadcrumb customItems={[{ name: '메뉴 관리' }]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리']));
    expect(nav.getHeadMenus).not.toHaveBeenCalled();
    rememberBrowserQueryClient(undefined);
  });
  it('[Codex 검토] 같은 주소에서 사용자·인가 버전이 바뀌면 머리글 메뉴의 새 이름으로 경로를 다시 그린다', async () => {
    const client = rememberBrowserQueryClient(new QueryClient());
    const renamed = [{ ...menus[0]!, menuNm: '운영 센터' }];
    function HeaderStub({ scope, data }: { scope: string; data: typeof menus }) {
      useQuery({ queryKey: ['menus', 'head', scope, 'v'], queryFn: () => data, staleTime: 5 * 60 * 1000 });
      return null;
    }
    const view = (scope: string, data: typeof menus) => (
      <QueryClientProvider client={client}>
        <HeaderStub scope={scope} data={data} />
        <DynamicBreadcrumb customItems={[{ name: '메뉴 관리' }]} />
      </QueryClientProvider>
    );
    try {
      const { rerender } = render(view('u1', menus));
      await waitFor(() => expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리']));
      rerender(view('u2', renamed));
      await waitFor(() => expect(crumbs()).toEqual(['홈', '운영 센터', '메뉴 관리']));
      expect(nav.getHeadMenus).not.toHaveBeenCalled();
    } finally {
      rememberBrowserQueryClient(undefined);
    }
  });
  it('[Codex 2차 검토] 공급자가 클라이언트를 나중에 기억해도(첫 마운트의 효과 순서) 이어서 그 캐시를 구독한다', async () => {
    const client = new QueryClient();
    const renamed = [{ ...menus[0]!, menuNm: '운영 센터' }];
    try {
      render(<QueryClientProvider client={client}><DynamicBreadcrumb customItems={[{ name: '메뉴 관리' }]} /></QueryClientProvider>);
      await waitFor(() => expect(crumbs()).toEqual(['홈', '관리 센터', '메뉴 관리']));
      // 공급자 효과가 뒤늦게 기억한다 — 그다음 머리글 메뉴 조회가 켜지고 새 이름을 받는다.
      act(() => { rememberBrowserQueryClient(client); });
      const observer = new QueryObserver(client, { queryKey: ['menus', 'head', 'u1', 'v'], queryFn: () => renamed });
      const stop = observer.subscribe(() => {});
      await waitFor(() => expect(crumbs()).toEqual(['홈', '운영 센터', '메뉴 관리']));
      stop();
    } finally {
      rememberBrowserQueryClient(undefined);
    }
  });
});
