'use client';

import React, { useEffect, useMemo, useRef, useState, use } from 'react';
import { useTheme } from 'next-themes';
import {
  Moon,
  Sun,
  User,
  LogOut,
  Settings,
  ChevronDown,
  Menu,
  X,
  ShieldCheck,
  KeyRound,
  Link2,
  Paperclip,
  UserCog,
  CircleDot,
  Search,
  Compass
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { documentSsoLabel } from '@/lib/auth/sso-setting';
import { useLayout } from '@/contexts/LayoutContext';
import { setSidebarCollapsed, useSidebarCollapsed } from '@/lib/layout/use-sidebar-collapsed';
import { ACCOUNT_MFA_OPEN_EVENT, requestCommandCenter } from '@/lib/navigation/command-center-bridge';
import { requestOnboarding } from '@/lib/navigation/onboarding-bridge';
import { visibleEntries, type ShellLink } from '@/extensions/slots';
import { shellLinks } from '@/extensions/generated-shell-links';
import { headerWidgets } from '@/extensions/generated-header-widgets';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button, buttonVariants } from '@/components/ui/button';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { useQuery } from '@tanstack/react-query';
import { useMenuAuthorizationScope } from '@/hooks/api/use-menu-authorization-scope';
import { headMenuQuery } from '@/queries/head-menu-query';
import { MenuInfo } from '@/types/foundation/menu';
import { openableMenus } from '@/lib/navigation/openable-menus';
import { HeaderSearchParamSync } from './HeaderSearchParamSync';
import { resolveMenuInternalRoute } from '@/lib/navigation/internal-route';
import { SITE_IDENTITY } from '@/config/site-identity';
import { contentLang } from '@/i18n/content-lang';
import { userService } from '@/services/business/user/userService';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import type { UserDto } from '@/types/foundation/user';
import { LocaleSwitcher } from './LocaleSwitcher';
import { LazyChunkAlert, LocalChunkErrorBoundary, useLazyComponent } from '@/components/ui/lazy-chunk';
import { navIconForArea } from './nav-icon-map';

const NO_MENUS: MenuInfo[] = [];
// 셸 링크 슬롯에서 머리글 배치만 고른다. 모듈에 두어 useMemo 의존성이 렌더마다 바뀌지 않게 한다.
const isHeaderShellLink = (link: ShellLink) => link.placement === 'header';

export function Header({ 
  initialMenus = [],
  menusPromise
}: { 
  initialMenus?: MenuInfo[];
  menusPromise?: Promise<MenuInfo[]>;
}) {
  const resolvedMenus = menusPromise ? use(menusPromise) : initialMenus;
  const router = useRouter();
  const t = useTranslations('shell');
  const { setTheme, resolvedTheme } = useTheme();
  const { user, logout, checkAuth } = useAuth();
  const navigate = useUnsavedChanges({ dirty: false });
  const loggingOut = useRef(false);
  const menuAuthorization = useMenuAuthorizationScope();
  // 라우트 게이트와 같은 판정(DIP B4 P1).
  const canReadMenus = canOpenPage(user, '/admin/system/menus');
  // 셸 링크·머리글 위젯 슬롯(슬롯 단계 PR-6). 주체는 위 useAuth 의 사용자다 — useSlotEntries(useOptionalAuth)를 쓰지 않는 것은
  //   머리글 시험들이 AuthContext 를 useAuth 만으로 대역하기 때문이다. 공급자 안에서는 같은 주체·같은 판정(visibleEntries)이다.
  const headerShellLinks = useMemo(() => visibleEntries(user, shellLinks, isHeaderShellLink), [user]);
  const visibleHeaderWidgets = useMemo(() => visibleEntries(user, headerWidgets), [user]);
  const { isSidebarOpen, toggleSidebar, activeMenuNo, setActiveMenuNo } = useLayout();
  // 지금 주소가 메뉴 트리 안인지(HeaderSearchParamSync 가 정한다). null 은 아직 판정 전이고, 안일 때만 경로 있는 영역에 현재 위치 표지를 둔다.
  const [locationInMenu, setLocationInMenu] = useState<boolean | null>(null);
  // [2026-10-05] 넓은 화면의 사이드바 접힘(이 브라우저에 기억). 서랍형(lg 미만)의 열림 상태와는 별개다. 접고 펴는 단추는
  //   사이드바 경계선의 원형 아이콘 하나다(sidebar-edge-toggle.tsx) — 머리글은 '메뉴 보기'가 펼 때만 읽는다.
  const { collapsed: isSidebarCollapsed } = useSidebarCollapsed();
  /*
    [2026-09-08] 본인 비밀번호 변경. 서버(PUT /users/me/password)와 userService.changePassword 는
    있었는데 호출부가 0 이었다 — 2026-09-05 결정이 관리자 초기화만 열었고, 정작 사용자가 자기
    비밀번호를 바꿀 경로는 어디에도 없었다. 계정 메뉴에 두는 이유는 새 라우트·URL 상태를 만들지
    않기 위해서다.
  */
  const { toast } = useToast();
  const [isAccountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const [isPasswordOpen, setPasswordOpen] = useState(false);
  const [isUsageOpen, setUsageOpen] = useState(false);
  const showUsage = isUsageOpen && canPermission(user, 'FILE_READ');
  const [isMfaOpen, setMfaOpen] = useState(false);
  const [isMfaLocked, setMfaLocked] = useState(false);
  const [isSsoOpen, setSsoOpen] = useState(false);
  const [isSsoLocked, setSsoLocked] = useState(false);
  // [결정 18] 사용자 상세의 '추가 인증 복구 승인' 이 대상을 인계한 뒤 이 대화상자를 연다.
  useEffect(() => {
    const open = () => {
      setAccountMenuOpen(false);
      setMfaOpen(true);
    };
    window.addEventListener(ACCOUNT_MFA_OPEN_EVENT, open);
    return () => window.removeEventListener(ACCOUNT_MFA_OPEN_EVENT, open);
  }, []);
  const [isPasswordPending, setPasswordPending] = useState(false);
  /*
    [2026-09-08] 내 프로필 수정. `PUT /users/me` 와 userService.updateMe 도 호출부가 0 이었다 —
    사용자는 전화번호 한 칸을 고치려 해도 관리자에게 부탁해야 했다. 현재 값을 먼저 읽어 폼을
    채운 뒤 여는 이유는, 빈 폼을 먼저 보여 주면 사용자가 그 상태를 '내 정보가 비어 있다' 로
    읽고 지움 의도로 저장할 수 있기 때문이다(서버 계약상 빈 문자열은 실제로 지움이다).
  */
  const [profileInitial, setProfileInitial] = useState<UserDto | null>(null);
  const [isProfilePending, setProfilePending] = useState(false);
  // 저장 요청 자체의 재진입 잠금. state 는 리렌더 뒤에야 반영되므로 같은 틱의 두 번째 제출을
  // 막지 못한다 — 폼 안쪽 잠금과 별개로 이 경계도 자기 잠금을 갖는다.
  const profilePendingRef = useRef(false);
  const [isProfileLoading, setProfileLoading] = useState(false);

  const openProfile = async () => {
    if (isProfileLoading) return;
    setProfileLoading(true);
    try {
      const profile = await userService.getMe();
      setAccountMenuOpen(false);
      setProfileInitial(profile);
    } catch (error: unknown) {
      toast(extractErrorMessage(error, t('profileLoadError')), 'error');
    } finally {
      setProfileLoading(false);
    }
  };

  const anyModalOpen = profileInitial !== null || isPasswordOpen || isMfaOpen || isSsoOpen || showUsage;
  const modalChunk = useLazyComponent(
    anyModalOpen,
    () => import('@/app/components/ui/standard-modal').then((mod) => mod.StandardModal),
  );
  const profileFormChunk = useLazyComponent(
    profileInitial !== null,
    () => import('@/components/account/ProfileEditForm').then((mod) => mod.ProfileEditForm),
  );
  const passwordFormChunk = useLazyComponent(
    isPasswordOpen,
    () => import('@/components/account/ChangePasswordForm').then((mod) => mod.ChangePasswordForm),
  );
  const mfaChunk = useLazyComponent(
    isMfaOpen,
    () => import('@/components/account/MfaSettings').then((mod) => mod.MfaSettings),
  );
  const ssoChunk = useLazyComponent(
    isSsoOpen,
    () => import('@/components/account/SsoLinkSettings').then((mod) => mod.SsoLinkSettings),
  );
  const usageChunk = useLazyComponent(
    showUsage,
    () => import('@/components/account/MyAttachments').then((mod) => mod.MyAttachments),
  );
  const closeUsage = () => {
    if (usageChunk.status === 'error') usageChunk.retry();
    setUsageOpen(false);
  };

  const closeProfileModal = () => {
    if (isProfilePending) return;
    if (profileFormChunk.status === 'error') profileFormChunk.retry();
    setProfileInitial(null);
  };

  const closePasswordModal = () => {
    if (isPasswordPending) return;
    if (passwordFormChunk.status === 'error') passwordFormChunk.retry();
    setPasswordOpen(false);
  };

  const closeMfaModal = () => {
    if (isMfaLocked) return;
    if (mfaChunk.status === 'error') mfaChunk.retry();
    setMfaOpen(false);
  };

  const closeSsoModal = () => {
    if (isSsoLocked) return;
    if (ssoChunk.status === 'error') ssoChunk.retry();
    setSsoOpen(false);
  };

  const closeActiveModals = () => {
    if (modalChunk.status === 'error') modalChunk.retry();
    closeProfileModal();
    closePasswordModal();
    closeMfaModal();
    closeSsoModal();
    closeUsage();
  };

  const closeActiveModalsFromAlert = () => {
    closeActiveModals();
    accountMenuTriggerRef.current?.focus();
  };

  const StandardModal = modalChunk.Component;
  const ProfileEditForm = profileFormChunk.Component;
  const ChangePasswordForm = passwordFormChunk.Component;
  const MfaSettings = mfaChunk.Component;
  const SsoLinkSettings = ssoChunk.Component;
  const MyAttachments = usageChunk.Component;

  // 서버 prefetch 가 비어 있으면(토큰 부재·백엔드 장애) 클라이언트가 직접 조회해 GNB 를 복구한다.
  // 기존에는 서버가 준 값을 그대로 쓰기만 해(const menus = resolvedMenus) 복구 수단이 전혀 없었다.
  // Sidebar 와 동일한 queryKey 를 사용하므로 캐시를 공유하며 중복 요청은 발생하지 않는다.
  const { data: assignedMenus = NO_MENUS } = useQuery({
    ...headMenuQuery(menuAuthorization.scope),
    initialData: menuAuthorization.acceptsInitialMenus && resolvedMenus.length > 0 ? resolvedMenus : undefined,
    enabled: menuAuthorization.authenticated,
  });
  // [2026-10-01] 배정된 영역 가운데 열 수 있는 메뉴가 남은 것만 보인다(openableMenus 주석). 사이드바와 같은 판정이다.
  const menus = useMemo(() => openableMenus(assignedMenus, user), [assignedMenus, user]);

  const handleLogout = () => void navigate(async (originalRouter) => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    try {
      await logout();
    } catch {
      // 네트워크 실패가 현재 화면의 캐시된 사용자 데이터를 계속 노출하게 두지 않는다.
    } finally {
      (originalRouter ?? router).replace('/login');
      loggingOut.current = false;
    }
  });

  return (
    <header
      data-sidebar-modal-background="header"
      // 서버 그림에는 없고 주소 동기화가 판정한 뒤에만 생긴다 — 하이드레이션 뒤 그림을 기다리는 준비 신호다.
      data-menu-location={locationInMenu === null ? undefined : locationInMenu ? 'in' : 'out'}
      className="sticky top-0 z-[100] w-full border-b border-border bg-card/80 backdrop-blur-xl supports-[backdrop-filter]:bg-card/60"
    >
      <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-primary/20 to-transparent" />
      <React.Suspense fallback={null}>
        <HeaderSearchParamSync menus={menus} activeMenuNo={activeMenuNo} setActiveMenuNo={setActiveMenuNo} setLocationInMenu={setLocationInMenu} />
      </React.Suspense>
      <div className="flex h-[calc(var(--app-header-height)-1px)] items-center px-4 md:px-6 gap-3 sm:gap-4">
        {/* Mobile Sidebar Toggle */}
        <Button 
          variant="ghost" 
          size="icon" 
          className="lg:hidden text-muted-foreground mr-1" 
          onClick={toggleSidebar} 
          aria-label={isSidebarOpen ? t('closeMainMenu') : t('openMainMenu')}
          aria-expanded={isSidebarOpen}
          aria-controls="primary-sidebar"
        >
          {isSidebarOpen ? <X size={22} /> : <Menu size={22} />}
        </Button>

        <Link href="/" className="flex items-center gap-2.5 transition-opacity hover:opacity-80 shrink-0">
          <div className="w-10 h-10 bg-surface-inverse rounded-[var(--radius-hub-item)] flex items-center justify-center">
            <span lang={contentLang(SITE_IDENTITY.logoMark)} className="text-surface-inverse-foreground font-bold text-lg">{SITE_IDENTITY.logoMark}</span>
          </div>
          <div className="hidden sm:flex flex-col">
            <span lang={contentLang(SITE_IDENTITY.brandName)} className="text-sm font-bold leading-tight text-foreground">{SITE_IDENTITY.brandName}</span>
            <span lang={contentLang(SITE_IDENTITY.sitePortalName)} className="text-xs text-muted-foreground font-semibold tracking-tight">{SITE_IDENTITY.sitePortalName}</span>
          </div>
        </Link>

        <div className="flex-1 flex justify-center">
          {/* 선택 틴트의 바탕이 머리글 아래로 스크롤되는 내용에 좌우되지 않게 영역 묶음은 불투명 면이다. */}
          <nav className="hidden xl:flex items-center gap-1 bg-muted p-1.5 rounded-[var(--radius-hub-item)] border border-border" aria-label={t('serviceDomains')}>
            {menus.map((menu, index) => {
              const targetRoute = resolveMenuInternalRoute(menu);
              // 경로 있는 영역의 활성은 현재 위치(aria-current)라 주소가 메뉴 트리 밖이면 펼친 영역이어도 켜지 않는다.
              //   경로 없는 영역의 활성은 사이드바에 펼친 영역(aria-pressed)이라 그대로 둔다.
              const isActive = activeMenuNo === menu.menuNo && (!targetRoute || locationInMenu === true);
              const canBrowseChildren = !targetRoute && !!menu.children?.length;
              const itemClassName = cn(
                "inline-flex items-center justify-center whitespace-nowrap px-3 h-9 text-xs tracking-tight transition-colors rounded-[var(--radius-hub-item)] gap-2.5",
                // 현재 영역은 border + 카드 면 + 굵은 글자 + primary 아이콘으로 표시한다. 두 모드가 같은 토큰이라 다크 짝을 두지 않는다.
                isActive
                  ? "border border-primary/40 bg-card font-bold text-foreground shadow-xs"
                  : "border border-transparent font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              );
              const itemContent = (
                <>
                  {navIconForArea(menu, isActive ? "text-primary" : undefined)}
                  <span lang={contentLang(menu.menuNm)}>{menu.menuNm}</span>
                </>
              );

              return targetRoute ? (
                <Link
                  key={menu.menuNo || `head-${index}`}
                  href={targetRoute}
                  // 활성 도메인은 섹션 표지라 'true' — 'page' 는 하위 화면에서 페이지 사칭이 된다(IA §7.3).
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => {
                    setActiveMenuNo(menu.menuNo);
                  }}
                  className={itemClassName}
                >
                  {itemContent}
                </Link>
              ) : (
                <button
                  key={menu.menuNo || `head-${index}`}
                  type="button"
                  disabled={!canBrowseChildren}
                  aria-disabled={!canBrowseChildren ? 'true' : undefined}
                  aria-pressed={canBrowseChildren ? isActive : undefined}
                  onClick={canBrowseChildren ? () => {
                    setActiveMenuNo(menu.menuNo);
                    // [2026-10-05] 이 단추는 사이드바의 하위 메뉴만 바꾼다 — 사이드바가 접혀 있으면 눌러도 보이는 변화가 없는
                    //   죽은 단추가 되므로 함께 편다(G10). 경로가 있는 영역(Link)은 화면으로 이동하므로 접힘을 그대로 둔다.
                    if (isSidebarCollapsed) setSidebarCollapsed(false);
                  } : undefined}
                  className={cn(itemClassName, !canBrowseChildren && 'cursor-not-allowed opacity-50')}
                >
                  {itemContent}{' '}
                  <span className="sr-only">{canBrowseChildren ? t('viewMenuSuffix') : t('unavailableSuffix')}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-1 md:gap-2">
          {/* [2026-10-01] 즐겨찾기·최근 방문이 있는 명령 센터의 보이는 입구 — 종전에는 Ctrl+K 로만 열렸다.
              좁은 화면(md 미만)에서는 숨긴다 — 320px 에서 헤더가 40px 넘쳐 화면이 가로로 밀렸다(WCAG 1.4.10).
              그 폭에서는 사이드바 즐겨찾기 묶음과 통합 검색이 같은 길을 준다. */}
          <div className="inline-flex items-center md:gap-0.5 md:rounded-[var(--radius-hub-item)] md:border md:border-border md:bg-muted/60 md:p-0.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={requestCommandCenter}
              aria-label={t('quickNavShortcut')}
              aria-keyshortcuts="Control+K"
              title={t('quickNavShortcut')}
              className="hidden gap-1.5 text-muted-foreground hover:bg-card hover:text-foreground md:inline-flex"
            >
              <Compass size={16} aria-hidden="true" />
              <span className="hidden text-xs font-medium lg:inline">{t('quickNav')}</span>
            </Button>
            <span aria-hidden="true" className="hidden h-4 w-px bg-border md:inline-block" />
            <Link
              href="/search"
              aria-label={t('integratedSearch')}
              title={t('integratedSearch')}
              className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "text-muted-foreground hover:bg-card hover:text-foreground")}
            >
              <Search size={18} aria-hidden="true" />
            </Link>
          </div>
          {headerShellLinks.map(({ id, href, label, icon: Icon }) => (
            <Link
              key={id}
              href={href}
              lang={contentLang(label)}
              title={label}
              aria-label={label}
              className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "hidden md:flex text-muted-foreground")}
            >
              {Icon ? <Icon size={20} /> : null}
            </Link>
          ))}

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            className="text-muted-foreground"
            title={t('toggleTheme')}
            aria-label={t('toggleTheme')}
          >
            <Moon size={20} aria-hidden="true" className="dark:hidden" />
            <Sun size={20} aria-hidden="true" className="hidden dark:block" />
          </Button>

          {visibleHeaderWidgets.map(({ id, Component }) => <Component key={id} />)}

          {/* [2026-11-26 ADR-0063] 보이는 로케일 선택기 — 언어 이름은 그 언어로 적는다. 머리글에 자리가 있는 넓은 화면(lg 이상)만 여기에 두고,
              그보다 좁으면 사이드바 서랍에 둔다(768px 에서 머리글이 가로로 넘쳤다 — 반응형 셸 E2E). */}
          <LocaleSwitcher className="hidden lg:inline-flex" />

          <div className="flex items-center gap-2 pl-2 md:pl-3 border-l ml-1 md:ml-2">
            {user ? (
                <Popover open={isAccountMenuOpen} onOpenChange={setAccountMenuOpen}>
                  {/* 이름은 보이는 글자(이름·'사용자')로 시작해야 한다 — 음성 입력은 보이는 글자로 단추를 부른다(WCAG 2.5.3).
                      두 span 사이의 공백은 그려지지 않지만(flex) 보이는 글자를 두 낱말로 가른다 — 없으면 axe 가 '이름사용자'
                      한 낱말로 읽어 이름 안에서 찾지 못한다. */}
                  <PopoverTrigger asChild>
                    <Button
                      ref={accountMenuTriggerRef}
                      variant="ghost"
                      lang={contentLang(user.name)}
                      aria-label={`${user.name} ${t('accountMenuSuffix')}`.trim()}
                      className="flex items-center gap-2.5 pl-2 pr-1.5 hover:bg-muted rounded-[var(--radius-hub-item)] border border-transparent hover:border-border transition-all"
                    >
                      <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary border border-primary/20 shrink-0" aria-hidden="true">
                        <User size={16} />
                      </div>
                      <div className="sr-only sm:not-sr-only sm:flex sm:flex-col sm:items-start sm:mr-1">
                        <span lang={contentLang(user.name)} className="text-sm font-bold leading-none">{user.name}</span>{' '}
                        <span className="text-xs text-muted-foreground font-semibold mt-0.5 tracking-tight">{t('userRole')}</span>
                      </div>
                      <ChevronDown size={14} aria-hidden="true" className="text-muted-foreground hidden sm:block" />
                    </Button>
                  </PopoverTrigger>
                  {/* Radix 팝오버 내용은 role="dialog" 다 — 이름이 없으면 화면낭독기가 무엇이 열렸는지 말하지 못한다(axe aria-dialog-name,
                      2026-10-28 컴포넌트 axe 가 처음 잡았다. E2E 감사는 메뉴를 닫은 채 돌아 보지 못했다). */}
                  <PopoverContent className="w-56 p-2 mt-1" align="end" aria-label={t('accountMenuDialog')}>
                    <div className="px-3 py-2 border-b mb-1">
                      <p lang={contentLang(user.name)} className="text-sm font-bold">{user.name}</p>
                      <p className="text-sm text-muted-foreground truncate">{user.id}</p>
                    </div>
                    <div className="space-y-0.5">
                      {canReadMenus && (
                        <>
                          <Link href="/admin/system/menus" aria-label={t('systemMenuManagementLink')} className={cn(buttonVariants({ variant: "ghost" }), "w-full justify-start text-sm h-9 gap-2 font-medium")}>
                            <span className="flex items-center gap-2"><Settings size={14} aria-hidden="true" /> {t('systemMenuManagement')}</span>
                          </Link>
                          <div className="h-px bg-muted my-1" />
                        </>
                      )}
                      <Button
                        variant="ghost"
                        aria-label={t('editProfile')}
                        className="w-full justify-start text-sm gap-2 font-medium"
                        onClick={openProfile}
                        disabled={isProfileLoading}
                      >
                        <UserCog size={14} aria-hidden="true" /> {isProfileLoading ? t('loadingEllipsis') : t('editProfile')}
                      </Button>
                      {canPermission(user, 'FILE_READ') && (
                        <Button variant="ghost" className="w-full justify-start text-sm gap-2 font-medium" onClick={() => {
                          setAccountMenuOpen(false);
                          setUsageOpen(true);
                        }}>
                          <Paperclip size={14} aria-hidden="true" /> {t('attachmentUsage')}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        aria-label={t('changePassword')}
                        className="w-full justify-start text-sm gap-2 font-medium"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          setPasswordOpen(true);
                        }}
                      >
                        <KeyRound size={14} aria-hidden="true" /> {t('changePassword')}
                      </Button>
                      <Button variant="ghost" aria-label={t('manageMfa')} className="w-full justify-start text-sm gap-2 font-medium" onClick={() => {
                        setAccountMenuOpen(false);
                        setMfaOpen(true);
                      }}>
                        <ShieldCheck size={14} aria-hidden="true" /> {t('manageMfa')}
                      </Button>
                      {/* 메뉴는 누른 뒤에만 그려지므로 서버 렌더와 어긋나지 않는다. */}
                      {documentSsoLabel() && (
                        <Button variant="ghost" className="w-full justify-start text-sm gap-2 font-medium" onClick={() => {
                          setAccountMenuOpen(false);
                          setSsoOpen(true);
                        }}>
                          <Link2 size={14} aria-hidden="true" /> {t('manageSso')}
                        </Button>
                      )}
                      {/* [2026-10-01] 온보딩은 저절로 열리지 않는다 — 여기서 언제든 다시 본다. */}
                      <Button variant="ghost" aria-label={t('userGuide')} className="w-full justify-start text-sm gap-2 font-medium" onClick={requestOnboarding}>
                        <CircleDot size={14} aria-hidden="true" /> {t('userGuide')}
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={t('logout')}
                        className="w-full justify-start text-sm gap-2 text-destructive-emphasis hover:text-destructive-emphasis hover:bg-destructive/10 font-medium"
                        onClick={handleLogout}
                      >
                        <LogOut size={14} aria-hidden="true" /> {t('logout')}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              ) : (
                // 다크에서는 surface-inverse 가 card 와 같은 값이라 단추 면이 머리글에 묻힌다 — 다크만 primary 면으로 둔다.
                //   호버 면(primary) 위 글자는 그 면의 전경색이어야 krds·다크에서도 4.5:1 을 넘는다.
                <Link href="/login" aria-label={t('goToSignIn')} className={cn(buttonVariants({ size: "sm" }), "rounded-[var(--radius-hub-item)] h-10 px-6 font-bold text-xs tracking-normal bg-surface-inverse text-surface-inverse-foreground shadow-xl hover:bg-primary hover:text-primary-foreground dark:bg-primary dark:text-primary-foreground transition-all")}>
                  {t('signIn')}
                </Link>
              )}
          </div>
        </div>
      </div>
      {anyModalOpen && (
        <LocalChunkErrorBoundary
          resetKey={`${profileInitial !== null}-${isPasswordOpen}-${isMfaOpen}`}
          message={t('accountDialogLoadError')}
          onRetry={modalChunk.retry}
          onClose={closeActiveModalsFromAlert}
          autoFocusRetry
          className="fixed right-4 top-20 z-50 w-80 rounded-lg border border-destructive/30 bg-background p-4 text-sm text-foreground shadow-lg"
        >
          {modalChunk.status === 'error' ? (
            <LazyChunkAlert
              message={t('dialogLoadError')}
              onRetry={modalChunk.retry}
              onClose={closeActiveModalsFromAlert}
              autoFocusRetry
              className="fixed right-4 top-20 z-50 w-80 rounded-lg border border-destructive/30 bg-background p-4 text-sm text-foreground shadow-lg"
            />
          ) : !StandardModal ? (
            <div role="status" className="sr-only">{t('dialogLoading')}</div>
          ) : (
            <>
              <StandardModal
                isOpen={profileInitial !== null}
                onClose={closeProfileModal}
                closeDisabled={isProfilePending}
                title={t('editProfile')}
                maxWidth="lg"
              >
                {profileInitial ? (
                  <LocalChunkErrorBoundary
                    resetKey={profileInitial.version}
                    message={t('editProfileFormLoadError')}
                    onRetry={profileFormChunk.retry}
                    onClose={closeProfileModal}
                  >
                    {ProfileEditForm ? (
                      <ProfileEditForm
                        isPending={isProfilePending}
                        initialValues={profileInitial}
                        editVersion={profileInitial.version}
                        onCancel={closeProfileModal}
                        onSubmit={async (patch) => {
                          if (profilePendingRef.current) return;
                          profilePendingRef.current = true;
                          setProfilePending(true);
                          try {
                            await userService.updateMe(patch);
                            // 이름은 머리글과 홈 인사말이 쓰는 로그인 사용자 정보에 있다 — 다시 확인해 저장한 이름을 바로 보인다.
                            void checkAuth();
                            toast(t('profileSaved'), 'success');
                            setProfileInitial(null);
                          } finally {
                            // 실패는 폼이 필드 오류·안내로 처리하도록 그대로 올려보낸다(입력 보존).
                            profilePendingRef.current = false;
                            setProfilePending(false);
                          }
                        }}
                      />
                    ) : profileFormChunk.status === 'error' ? (
                      <LazyChunkAlert
                        message={t('editProfileFormLoadError')}
                        onRetry={profileFormChunk.retry}
                        onClose={closeProfileModal}
                      />
                    ) : (
                      <p role="status" className="text-sm text-muted-foreground">
                        {t('editProfileFormLoading')}
                      </p>
                    )}
                  </LocalChunkErrorBoundary>
                ) : null}
              </StandardModal>

              <StandardModal
                isOpen={isPasswordOpen}
                onClose={closePasswordModal}
                closeDisabled={isPasswordPending}
                title={t('changePassword')}
                maxWidth="md"
              >
                {isPasswordOpen ? (
                  <LocalChunkErrorBoundary
                    resetKey={isPasswordOpen}
                    message={t('changePasswordFormLoadError')}
                    onRetry={passwordFormChunk.retry}
                    onClose={closePasswordModal}
                  >
                    {ChangePasswordForm ? (
                      <ChangePasswordForm
                        isPending={isPasswordPending}
                        onCancel={closePasswordModal}
                        onSubmit={async (oldPassword, newPassword) => {
                          setPasswordPending(true);
                          try {
                            await userService.changePassword(oldPassword, newPassword);
                            // 서버가 비밀번호 변경과 함께 refresh token 을 폐기한다. 여기서 세션을 이어 두면
                            // access token 만료 시점에 이유 없이 로그아웃되므로, 지금 알리고 다시 로그인하게 한다.
                            toast(t('passwordChangedRelogin'), 'success');
                            setPasswordOpen(false);
                            handleLogout();
                          } finally {
                            // 실패는 폼이 필드 오류·안내로 처리하도록 그대로 올려보낸다(입력 보존).
                            setPasswordPending(false);
                          }
                        }}
                      />
                    ) : passwordFormChunk.status === 'error' ? (
                      <LazyChunkAlert
                        message={t('changePasswordFormLoadError')}
                        onRetry={passwordFormChunk.retry}
                        onClose={closePasswordModal}
                      />
                    ) : (
                      <p role="status" className="text-sm text-muted-foreground">
                        {t('changePasswordFormLoading')}
                      </p>
                    )}
                  </LocalChunkErrorBoundary>
                ) : null}
              </StandardModal>
              {showUsage && (
                <StandardModal isOpen onClose={closeUsage} title={t('attachmentUsage')} maxWidth="lg">
                  <LocalChunkErrorBoundary resetKey={user?.id} message={t('usageLoadError')} onRetry={usageChunk.retry} onClose={closeUsage}>
                    {MyAttachments ? (
                      <MyAttachments key={user?.id} />
                    ) : usageChunk.status === 'error' ? (
                      <LazyChunkAlert message={t('usageLoadError')} onRetry={usageChunk.retry} onClose={closeUsage} />
                    ) : (
                      <p role="status" className="text-sm text-muted-foreground">{t('loadingEllipsis')}</p>
                    )}
                  </LocalChunkErrorBoundary>
                </StandardModal>
              )}
              {isSsoOpen && (
                <StandardModal isOpen onClose={closeSsoModal} closeDisabled={isSsoLocked} title={t('manageSso')} maxWidth="md">
                  <LocalChunkErrorBoundary resetKey={isSsoOpen} message={t('ssoFormLoadError')} onRetry={ssoChunk.retry} onClose={closeSsoModal}>
                    {SsoLinkSettings ? (
                      <SsoLinkSettings onCloseLockChange={setSsoLocked} />
                    ) : ssoChunk.status === 'error' ? (
                      <LazyChunkAlert message={t('ssoFormLoadError')} onRetry={ssoChunk.retry} onClose={closeSsoModal} />
                    ) : (
                      <p role="status" className="text-sm text-muted-foreground">{t('loadingEllipsis')}</p>
                    )}
                  </LocalChunkErrorBoundary>
                </StandardModal>
              )}
              <StandardModal isOpen={isMfaOpen} onClose={closeMfaModal} closeDisabled={isMfaLocked} title={t('manageMfa')} maxWidth="md">
                {isMfaOpen && (
                  <LocalChunkErrorBoundary
                    resetKey={isMfaOpen}
                    message={t('mfaFormLoadError')}
                    onRetry={mfaChunk.retry}
                    onClose={closeMfaModal}
                  >
                    {MfaSettings ? (
                      <MfaSettings onCloseLockChange={setMfaLocked} />
                    ) : mfaChunk.status === 'error' ? (
                      <LazyChunkAlert
                        message={t('mfaFormLoadError')}
                        onRetry={mfaChunk.retry}
                        onClose={closeMfaModal}
                      />
                    ) : (
                      <p role="status" className="text-sm text-muted-foreground">
                        {t('mfaFormLoading')}
                      </p>
                    )}
                  </LocalChunkErrorBoundary>
                )}
              </StandardModal>
            </>
          )}
        </LocalChunkErrorBoundary>
      )}
    </header>
  );
}
