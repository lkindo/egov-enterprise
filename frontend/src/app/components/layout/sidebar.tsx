'use client';

import { use, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { Database, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { menuService } from '@/services/business/user/MenuService';
import { useLayout } from '@/contexts/LayoutContext';
import { useMenuAuthorizationScope } from '@/hooks/api/use-menu-authorization-scope';
import { menuKeys } from '@/queries/menu-keys';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { MenuInfo } from '@/types/foundation/menu';
import { NavBookmarkSlot, NavItem, NavQueryScope, RecentMenuRecorder } from './NavItem';
import { NavBookmarkToggle } from './NavBookmarkToggle';
import { useAuth } from '@/contexts/AuthContext';
import { openableMenus } from '@/lib/navigation/openable-menus';
import { findActiveMenu, walkMenuTree } from '@/lib/navigation/active-menu';
import { resolveMenuInternalRoute } from '@/lib/navigation/internal-route';
import { useMenuBookmarkCleanup, useMenuBookmarks } from '@/hooks/api/use-menu-bookmarks';
import { SIDEBAR_CONTENT_ID } from '@/lib/layout/sidebar-collapse-script';
import { SidebarEdgeToggle } from './sidebar-edge-toggle';
import { LocaleSwitcher } from './LocaleSwitcher';
import { SITE_IDENTITY } from '@/config/site-identity';
import { contentLang } from '@/i18n/content-lang';

const renderNavBookmark = (item: MenuInfo) => <NavBookmarkToggle menuNo={item.menuNo} menuNm={item.menuNm} />;

const NO_MENUS: MenuInfo[] = [];

export function Sidebar({
  initialMenus = [],
  menusPromise,
}: {
  initialMenus?: MenuInfo[];
  menusPromise?: Promise<MenuInfo[]>;
}) {
  const resolvedMenus = menusPromise ? use(menusPromise) : initialMenus;
  const t = useTranslations('shell');
  const tCommon = useTranslations('common');
  const menuAuthorization = useMenuAuthorizationScope();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const { isSidebarOpen, setSidebarOpen, activeMenuNo, setActiveMenuNo } = useLayout();
  const sidebarRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLButtonElement>(null);

  // 모바일에서는 비모달 disclosure로 동작한다. viewport를 JS로 추정해 같은 DOM의 role/inert를
  // 바꾸지 않으며, 닫힘/데스크톱 상시 노출은 아래 visibility 반응형 CSS가 결정한다.
  // 초점이 서랍 밖으로 가면(Tab·Shift+Tab·다른 컨트롤) 닫고 초점은 간 자리에 둔다 — 가려진 본문에 초점이 숨지 않는다.
  //   서랍에서 연 확인 창과 배경막으로 가는 초점은 나간 것으로 보지 않는다. 서랍 안 빈 곳을 누르면 초점이 body 로 가 focusin 이
  //   없으므로 닫히지 않는다. 그 밖의 닫기(Escape·닫기 단추·배경막·메뉴 이동)는 연 단추로 초점을 돌려보낸다.
  useEffect(() => {
    if (!isSidebarOpen) return;

    returnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    closeButtonRef.current?.focus();
    let focusLeft = false;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented
        || (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]'))) return;
      event.preventDefault();
      setSidebarOpen(false);
    };

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || sidebarRef.current?.contains(target) || target === backdropRef.current
        || target.closest('[role="dialog"], [role="alertdialog"]')) return;
      focusLeft = true;
      setSidebarOpen(false);
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      const returnTarget = returnFocusRef.current;
      if (!focusLeft && returnTarget?.isConnected) returnTarget.focus();
      returnFocusRef.current = null;
    };
  }, [isSidebarOpen, setSidebarOpen]);

  // initialData가 실제로 있을 때만 주입한다. 빈 배열을 데이터로 확정하면 복구 query가 실행되지 않는다.
  const { data: assignedTopMenus = NO_MENUS, isError: topMenusFailed, isSuccess: topMenusLoaded, isFetching: topMenusFetching, refetch: refetchTopMenus } = useQuery({
    queryKey: menuKeys.head(menuAuthorization.scope),
    queryFn: () => menuService.getHeadMenus(),
    initialData: menuAuthorization.acceptsInitialMenus && resolvedMenus.length > 0 ? resolvedMenus : undefined,
    enabled: menuAuthorization.authenticated,
    staleTime: 5 * 60 * 1000,
    placeholderData: undefined,
    throwOnError: false,
  });
  // [2026-10-01] 배정된 메뉴 가운데 라우트 게이트가 통과시킬 것만 보인다(openableMenus 주석).
  const topMenus = useMemo(() => openableMenus(assignedTopMenus, user), [assignedTopMenus, user]);

  // [2026-10-01] 즐겨찾기를 사이드바에서도 쓴다 — 종전에는 Ctrl+K 명령 센터 안에만 있었다. 명령 센터와 같이
  //   지금 열 수 있는 메뉴 트리와 메뉴 번호로 맞춰, 배정이 회수된 메뉴는 보이지 않는다.
  const {
    bookmarks, unavailableCount: serverUnavailableCount,
    isSuccess: bookmarksLoaded, isFetching: bookmarksFetching, isError: bookmarksFailed, refetch: refetchBookmarks,
  } = useMenuBookmarks();
  const favoriteMenus = useMemo(() => {
    const byNo = new Map<number, MenuInfo>();
    for (const { item } of walkMenuTree(topMenus)) byNo.set(item.menuNo, item);
    return bookmarks
      .map((bookmark) => byNo.get(bookmark.menuNo))
      .filter((menu): menu is MenuInfo => !!menu && resolveMenuInternalRoute(menu) !== null);
  }, [bookmarks, topMenus]);
  const bookmarkStatusReady = !!user?.authorizationVersion && topMenusLoaded && bookmarksLoaded
    && !topMenusFetching && !bookmarksFetching && !topMenusFailed && !bookmarksFailed;
  // 전체 트리가 성공했을 때만 UI에서 열 수 없는 항목을 센다. 현재 영역·검색 결과는 정리 근거가 아니다.
  const unavailableCount = bookmarkStatusReady && serverUnavailableCount !== undefined
    ? serverUnavailableCount + bookmarks.length - favoriteMenus.length : undefined;
  const canCleanupBookmarks = unavailableCount !== undefined && unavailableCount > 0;
  const bookmarkCleanup = useMenuBookmarkCleanup(canCleanupBookmarks);
  const showBookmarks = menuAuthorization.authenticated && (favoriteMenus.length > 0 || bookmarks.length > 0
    || (serverUnavailableCount !== undefined && serverUnavailableCount > 0) || !bookmarksLoaded || bookmarksFailed);

  // 유효한 사용자 선택을 우선하고, 첫 렌더에서는 현재 URL로 영역을 고른다.
  const effectiveActiveMenuNo = topMenus.some((menu) => menu.menuNo === activeMenuNo)
    ? activeMenuNo
    : findActiveMenu(topMenus, pathname, searchParams)?.topMenuNo ?? topMenus[0]?.menuNo ?? null;
  const activeTopMenu = topMenus.find((menu) => menu.menuNo === effectiveActiveMenuNo);
  const prefetchedLeftMenus = useMemo(() => activeTopMenu?.children ?? NO_MENUS, [activeTopMenu?.children]);

  // 전역 영역 선택은 HeaderSearchParamSync가 현재 URL로 동기화한다.
  // 여기서 첫 영역을 저장하면 같은 commit의 정확한 URL 선택을 덮어쓸 수 있다.

  const { data: queriedLeftMenus, isLoading: loading, isError: leftMenusFailed, refetch: refetchLeftMenus } = useQuery({
    queryKey: menuKeys.left(effectiveActiveMenuNo, menuAuthorization.scope),
    queryFn: async () => {
      if (!effectiveActiveMenuNo) return [];
      if (prefetchedLeftMenus.length > 0) return prefetchedLeftMenus;
      return menuService.getLeftMenus(effectiveActiveMenuNo);
    },
    enabled: menuAuthorization.authenticated && !!effectiveActiveMenuNo,
    initialData: prefetchedLeftMenus.length > 0 ? prefetchedLeftMenus : undefined,
    staleTime: 5 * 60 * 1000,
  });
  const assignedMenus = queriedLeftMenus ?? prefetchedLeftMenus;
  const menus = useMemo(() => openableMenus(assignedMenus, user), [assignedMenus, user]);
  const menuTree = useMemo(() => topMenus.map((menu) => menu.menuNo === effectiveActiveMenuNo
    ? { ...menu, children: menus } : menu), [topMenus, effectiveActiveMenuNo, menus]);

  return (
    <>
      {/* [2026-10-19] 좁은 화면 서랍의 배경막. 애니메이션 라이브러리 없이 CSS 로 나타나고 사라진다 — 닫히면 hidden 이라
          접근성 트리·클릭에서 빠지고, 나타날 때는 @starting-style(starting:), 사라질 때는 display 의 discrete 전환으로 0.3초 흐려진다.
          동작 줄이기를 고르면 globals.css 의 reduced-motion 규칙이 전환을 즉시 끝낸다. */}
      <button
        ref={backdropRef}
        type="button"
        hidden={!isSidebarOpen}
        className="fixed inset-0 z-40 bg-black/40 dark:bg-black/60 opacity-100 transition-[opacity,display] transition-discrete duration-300 starting:opacity-0 [&[hidden]]:opacity-0 lg:hidden"
        onClick={() => setSidebarOpen(false)}
        aria-label={t('closeMainMenu')}
        tabIndex={-1}
      />

      {/* data-app-sidebar — 넓은 화면에서 경계선 단추로 접으면 globals.css 가 이 상자를 좁은 띠
          (--app-sidebar-rail-width)로 줄이고 안쪽 내용 컨테이너(data-app-sidebar-content)만 display:none 으로 숨긴다 — 메뉴는
          탭 순서·접근성 트리에서 빠지고, 상자와 그 경계선의 단추(SidebarEdgeToggle)는 남는다. 상자는 overflow 를 자르지 않는다
          (스크롤은 안쪽 컨테이너가 한다) — 단추가 경계선 밖으로 반쯤 나간다. lg 미만 서랍은 이 표지와 무관하다. */}
      <aside
        id="primary-sidebar"
        data-app-sidebar=""
        ref={sidebarRef}
        aria-label={t('sidebarLabel')}
        className={cn(
          'fixed left-0 top-0 z-[100] h-full w-[var(--app-sidebar-width)] border-r bg-card transition-[transform,visibility] duration-500 lg:top-[var(--app-header-height)] lg:h-[calc(100dvh-var(--app-header-height))]',
          isSidebarOpen
            ? 'visible translate-x-0 shadow-2xl'
            : 'invisible -translate-x-full lg:visible lg:translate-x-0',
        )}
      >
        <SidebarEdgeToggle />
        <div
          id={SIDEBAR_CONTENT_ID}
          data-app-sidebar-content=""
          className="relative flex h-full flex-col overflow-y-auto px-5 py-8 no-scrollbar"
        >
          <div className="mb-10 flex items-center justify-between px-2 lg:hidden">
            {/* 이름은 보이는 로고 글자로 시작해야 한다 — 음성 입력은 보이는 글자로 링크를 부른다(WCAG 2.5.3). 그래서 aria-label 대신
                내용이 이름이 되고, 목적은 끝의 sr-only 덧말로 잇는다. 요소 사이의 공백은 flex 라 그려지지 않지만 보이는 글자를
                낱말로 가른다 — 없으면 'EG엔터프라이즈포털 5.0' 한 덩어리로 읽힌다. */}
            <Link
              href="/"
              className="flex items-center gap-3.5 rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
              onClick={() => setSidebarOpen(false)}
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-hub-item)] bg-surface-inverse">
                <span lang={contentLang(SITE_IDENTITY.logoMark)} className="text-lg font-bold text-surface-inverse-foreground">{SITE_IDENTITY.logoMark}</span>
              </div>{' '}
              <div className="flex flex-col">
                <span lang={contentLang(SITE_IDENTITY.siteShortName)} className="text-base font-bold leading-none tracking-tighter text-foreground">
                  {SITE_IDENTITY.siteShortName}
                </span>{' '}
                <span lang={contentLang(SITE_IDENTITY.portalShortName)} className="text-xs font-semibold tracking-tight text-muted-foreground">
                  {SITE_IDENTITY.portalShortName}
                </span>
              </div>{' '}
              <span className="sr-only">{t('goHome')}</span>
            </Link>
            <Button
              ref={closeButtonRef}
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpen(false)}
              aria-label={t('closeSidebar')}
              className="rounded-lg focus-visible:ring-2 focus-visible:ring-primary"
            >
              <X size={20} className="text-muted-foreground" />
            </Button>
          </div>
          {/* [2026-11-26 ADR-0063] 서랍으로 쓰는 폭(lg 미만, 머리글에 언어 선택기를 둘 자리가 없는 폭)은 서랍 맨 위에서 언어를 고른다. */}
          <LocaleSwitcher className="mb-6 self-start lg:hidden" />

          <nav className="flex-1 space-y-1" aria-label={t('sidebarNavLabel')}>
            <div
              role="group"
              aria-labelledby="sidebar-domain-heading"
              className="mb-6 space-y-1 border-b border-border/60 pb-5 xl:hidden"
            >
              <p id="sidebar-domain-heading" className="mb-2 px-2 text-xs font-bold text-muted-foreground">
                {t('serviceDomains')}
              </p>
              {topMenus.map((domain, index) => {
                const isActive = effectiveActiveMenuNo === domain.menuNo;
                return (
                  <Button
                    key={domain.menuNo || `domain-${index}`}
                    type="button"
                    variant="ghost"
                    aria-pressed={isActive}
                    onClick={() => setActiveMenuNo(domain.menuNo)}
                    className={cn(
                      'w-full justify-start rounded-[var(--radius-hub-item)] px-3 text-xs',
                      // 선택한 영역은 연한 primary 틴트 면 + 굵은 글자다(두 모드가 같은 토큰). 호버로 면이 바뀌지 않게 호버 면도 같은 값으로 둔다.
                      isActive
                        ? 'bg-primary/10 font-bold text-foreground hover:bg-primary/10'
                        : 'font-medium text-muted-foreground',
                    )}
                  >
                    <span lang={contentLang(domain.menuNm)}>{domain.menuNm}</span>
                  </Button>
                );
              })}
            </div>

            {showBookmarks && (
              <div role="group" aria-labelledby="sidebar-favorites-heading" className="mb-6 space-y-1 border-b border-border/60 pb-5">
                <p id="sidebar-favorites-heading" className="mb-2 px-2 text-xs font-bold text-muted-foreground">{t('favorites')}</p>
                <ul className="space-y-1">
                  {favoriteMenus.map((menu) => (
                    <li key={menu.menuNo}>
                      <Link
                        href={resolveMenuInternalRoute(menu) ?? '/'}
                        lang={contentLang(menu.menuNm)}
                        onClick={() => setSidebarOpen(false)}
                        className="flex min-h-[var(--control-h)] items-center rounded-[var(--radius-hub-item)] px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        {menu.menuNm}
                      </Link>
                    </li>
                  ))}
                </ul>
                {(bookmarksFailed || topMenusFailed) ? (
                  <div role="alert" className="space-y-2 px-2 text-xs text-muted-foreground">
                    <p>{t('bookmarksError')}</p>
                    <Button type="button" variant="outline" size="sm" aria-label={t('recheckBookmarkStatus')}
                      onClick={() => { void refetchTopMenus(); void refetchBookmarks(); }}>
                      {t('recheckStatus')}
                    </Button>
                  </div>
                ) : unavailableCount === undefined ? (
                  <p role="status" className="px-2 text-xs text-muted-foreground">{t('bookmarksChecking')}</p>
                ) : unavailableCount > 0 ? (
                  <p className="px-2 text-xs text-muted-foreground">{t('bookmarksUnavailableCount', { count: unavailableCount })}</p>
                ) : null}
                {(unavailableCount === undefined || unavailableCount > 0 || bookmarkCleanup.pending) && (
                  <Button type="button" variant="outline" size="sm" className="ml-2 mt-2"
                    aria-label={t('cleanupUnavailableBookmarks')}
                    aria-busy={bookmarkCleanup.pending}
                    aria-disabled={!canCleanupBookmarks || bookmarkCleanup.pending}
                    disabled={!canCleanupBookmarks && !bookmarkCleanup.pending}
                    onClick={() => { void bookmarkCleanup.cleanup(); }}>
                    {t('cleanupAction')}
                  </Button>
                )}
              </div>
            )}

            <div className="mb-6 flex items-center justify-between px-2">
              <p className="text-xs font-bold tracking-tight text-muted-foreground">{t('allMenus')}</p>
              {activeTopMenu && (
                <Badge lang={contentLang(activeTopMenu.menuNm)} variant="secondary" className="border-none px-2 py-0 text-xs">
                  {activeTopMenu.menuNm}
                </Badge>
              )}
            </div>

            {loading ? (
              <div className="space-y-4 animate-pulse" role="status">
                <span className="sr-only">{t('menusLoading')}</span>
                {[1, 2, 3, 4, 5].map((item) => (
                  <div key={`loading-${item}`} className="h-10 w-full rounded-lg bg-muted/30" />
                ))}
              </div>
            ) : menus.length === 0 ? (
              /* [2026-10-01] 조회 실패와 '배정된 메뉴 없음' 을 같은 문구로 말하지 않는다 — 실패면 다시 시도를 둔다. */
              <div className="space-y-3 p-8 text-center text-muted-foreground">
                <Database size={32} className="mx-auto" aria-hidden="true" />
                {topMenusFailed || leftMenusFailed ? (
                  <div role="alert" className="space-y-3">
                    <p className="text-sm font-bold tracking-tight">{t('menusLoadError')}</p>
                    <Button type="button" variant="outline" size="sm"
                      onClick={() => { void refetchTopMenus(); void refetchLeftMenus(); }}>
                      {tCommon('retry')}
                    </Button>
                  </div>
                ) : (
                  <p className="text-sm font-bold tracking-tight">
                    {assignedMenus.length > 0 ? t('noOpenableMenus') : t('noAssignedMenus')}
                  </p>
                )}
              </div>
            ) : (
              <NavQueryScope menus={menuTree}>
                <RecentMenuRecorder userKey={user?.id} />
                <NavBookmarkSlot value={renderNavBookmark}>
                  {menus.map((item, index) => (
                    <NavItem key={item.menuNo || `menu-${index}`} item={item} />
                  ))}
                </NavBookmarkSlot>
              </NavQueryScope>
            )}
          </nav>

          <div className="mt-auto px-2 pb-10 pt-8">
            <div className="rounded-[var(--radius-hub-item)] border border-border bg-muted/40 p-4">
              <p className="text-xs font-bold text-foreground">{t('portalCardTitle')}</p>
              <p className="mt-1 text-xs font-medium leading-relaxed text-muted-foreground">
                {t('portalCardDescription')}
              </p>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
