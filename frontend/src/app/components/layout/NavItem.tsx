'use client';

import { Fragment, useState, useMemo, createContext, useContext, useEffect } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useLayout } from '@/contexts/LayoutContext';
import { MenuInfo } from '@/types/foundation/menu';
import { resolveMenuInternalRoute } from '@/lib/navigation/internal-route';
import { findActiveMenu, type ActiveMenuMatch } from '@/lib/navigation/active-menu';
import { recordRecentMenu } from '@/lib/navigation/recent-menus';
import { logSections } from '@/lib/navigation/menu-sections';
import { useNavGroupCollapsed } from '@/lib/navigation/nav-group-collapse';
import { contentLang } from '@/i18n/content-lang';
import { navIconForMenu } from './nav-icon-map';

/**
 * 하위 메뉴 셰브론의 회전(0.2초). [2026-10-19] 사이드바는 모든 라우트에 실리므로 애니메이션 라이브러리 대신 CSS 전환으로 돌린다.
 * 동작 줄이기를 고르면 globals.css 의 reduced-motion 규칙이 전환을 즉시 끝낸다(종전 MotionConfig reducedMotion="user" 와 같다).
 */
function chevronRotation(isOpen: boolean | undefined): string {
  return cn('transition-transform duration-200', isOpen && 'rotate-180');
}

/** 상단과 같은 판정으로 정본 한 개만 선택하고, 조상은 펼침·강조에만 사용한다. */
const ActiveMenuContext = createContext<ActiveMenuMatch | null | undefined>(undefined);

/**
 * 말단 메뉴 옆 즐겨찾기 버튼을 그리는 슬롯(2026-09-26 DIP B5 F2). 사이드바가 채우고, 채우지 않으면(단위 테스트·
 * 다른 목록) 버튼을 그리지 않는다.
 */
const NavBookmarkSlotContext = createContext<((item: MenuInfo) => ReactNode) | null>(null);
export const NavBookmarkSlot = NavBookmarkSlotContext.Provider;

/** 지금 화면에 해당하는 메뉴를 최근 방문으로 기록한다(이 브라우저·이 사용자에게만). */
export function RecentMenuRecorder({ userKey }: { userKey: string | null | undefined }) {
  const match = useContext(ActiveMenuContext);
  const menuNo = match?.menuNo;
  useEffect(() => {
    recordRecentMenu(userKey, menuNo);
  }, [userKey, menuNo]);
  return null;
}

export function NavQueryScope({ menus, children }: { menus: readonly MenuInfo[]; children: ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const match = useMemo(() => findActiveMenu(menus, pathname, searchParams), [menus, pathname, searchParams]);
  return (
    <ActiveMenuContext.Provider value={match}>
      {children}
    </ActiveMenuContext.Provider>
  );
}

interface NavItemProps {
  item: MenuInfo;
  depth?: number;
  /** 하위 메뉴를 펼친 채로 시작하고, 사용자가 접으면 이 브라우저에 기억한다. */
  startsOpen?: boolean;
}

export function NavItem({ item, depth = 0, startsOpen = false }: NavItemProps) {
  const t = useTranslations('shell');
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const scopedMatch = useContext(ActiveMenuContext);
  const renderBookmark = useContext(NavBookmarkSlotContext);
  const { setSidebarOpen } = useLayout();
  const hasChildren = item.children && item.children.length > 0;
  const sections = logSections(item);

  // URL normalization and mapping
  const href = resolveMenuInternalRoute(item);

  const match = useMemo(() => scopedMatch === undefined ? findActiveMenu([item], pathname, searchParams) : scopedMatch,
    [scopedMatch, item, pathname, searchParams]);
  const isCurrentPage = match?.menuNo === item.menuNo;
  const isActive = isCurrentPage || !!match?.ancestorMenuNos.includes(item.menuNo);
  // 현재 위치를 품거나 사용자가 펼친 묶음. 접어 둔 묶음도 그 안의 화면을 열면 펼쳐 지금 위치를 보인다.
  const [isRevealed, setIsRevealed] = useState(isActive && hasChildren);
  const [isCollapsed, setIsCollapsed] = useNavGroupCollapsed(item.menuNo);
  const isOpen = isRevealed || (startsOpen && !isCollapsed);
  const toggleOpen = () => {
    setIsRevealed(!isOpen);
    if (startsOpen) setIsCollapsed(isOpen);
  };

  // 같은 묶음의 다른 화면으로 옮겨도 다시 펼치도록 활성 여부가 아니라 지금 메뉴의 번호를 견준다.
  const activeMenuNo = isActive ? match?.menuNo : undefined;
  const [prevActiveMenuNo, setPrevActiveMenuNo] = useState(activeMenuNo);
  if (activeMenuNo !== prevActiveMenuNo) {
    setPrevActiveMenuNo(activeMenuNo);
    if (isActive && hasChildren) {
      setIsRevealed(true);
    }
  }

  
  const isRestricted = !href && !hasChildren;

  const handleLinkClick = () => {
    setSidebarOpen(false);
  };

  const isNonNavigable = href === null;

  // 현재 위치만 연한 primary 틴트 면 + 굵은 글자로 두고, 펼친 조상은 면 없이 글자만 진하게 한다 — 부모·자식이 함께 채워지면 위계가 흐려진다.
  //   틴트 면은 바탕과 1.1:1 남짓이라 굵기와 primary 표식(아이콘·점)이 현재 위치를 말한다. 두 모드가 같은 토큰이라 다크 짝을 두지 않는다.
  const innerContent = (
    <div className={cn(
      "flex items-center justify-between gap-3 px-3 py-2.5 text-[13px] tracking-tight rounded-[var(--radius-hub-item)] transition-colors w-full group focus-visible:outline-none relative",
      isCurrentPage
        ? "bg-primary/10 font-bold text-foreground"
        : isActive
          ? "font-medium text-foreground hover:bg-muted"
          : "font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
      isRestricted && "opacity-40 cursor-not-allowed grayscale",
      hasChildren && !isNonNavigable && "pr-12",
      depth === 1 && "pl-10",
      depth === 2 && "pl-14",
      depth >= 3 && "pl-16"
    )}>
      <div className="flex min-w-0 items-center gap-3">
        {depth === 0 && navIconForMenu(
          item,
          // 현재 위치의 아이콘은 primary 표식이다(틴트 면 위 비텍스트 3:1 이상). 조상은 글자와 같은 색, 나머지는 호버 때 글자를 따른다.
          isCurrentPage ? "text-primary" : isActive ? "text-foreground" : "text-muted-foreground group-hover:text-foreground",
        )}
        {depth > 0 && (
          <div className={cn(
            "absolute left-4 w-1.5 h-1.5 rounded-full border border-current opacity-80",
            isCurrentPage && "bg-primary border-primary opacity-100"
          )}
          style={{ left: `${(depth * 12) + 12}px` }}
          />
        )}
        <span lang={contentLang(item.menuNm)} className={cn("truncate", depth > 0 && "text-[13px]")}>{item.menuNm}</span>
      </div>
      {/* [a11y] isDummyLink 인 경우 바깥 래퍼가 이미 <button>(하위 메뉴 토글)이다. 그 안에 다시 토글
          <button> 을 두면 **버튼 중첩**이 되어 axe `nested-interactive` 위반이자 유효하지 않은 HTML 이며,
          React 도 개발 모드에서 "<button> cannot contain a nested <button>" 경고를 냈다(2026-07-27 확인).
          게다가 두 버튼은 같은 동작(setIsOpen)이라 기능적으로도 중복이다.
          → 래퍼가 버튼인 경우 셰브론은 **장식**으로만 렌더하고, 링크인 경우에만 독립 토글 버튼을 둔다
            (링크는 이동, 버튼은 펼침으로 역할이 갈리므로 그때는 중첩이 아니다). */}
      {hasChildren && isNonNavigable && (
        <span aria-hidden="true" className="p-1">
          <div className={chevronRotation(isOpen)}>
            <ChevronDown size={14} />
          </div>
        </span>
      )}
    </div>
  );

  return (
    <ActiveMenuContext.Provider value={match}>
      <div className="w-full">
        {/* 상대 위치 기준을 부모 행에만 묶어 펼친 하위 메뉴가 토글 버튼의 세로 중앙 정렬을 밀어내거나 가리지 않게 한다. */}
        <div className="w-full relative group/nav">
          {isNonNavigable ? (
            <button
              type="button"
              disabled={!hasChildren}
              aria-disabled={!hasChildren ? true : undefined}
              aria-expanded={hasChildren ? isOpen : undefined}
              className="block w-full text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary rounded-[var(--radius-hub-item)]"
              onClick={hasChildren ? toggleOpen : undefined}
            >
              {innerContent}
              <span className="sr-only">{` ${hasChildren ? t('navToggleSubmenuSuffix') : t('unavailableSuffix')}`}</span>
            </button>
          ) : (
            <>
              <Link
                href={href}
                aria-current={isCurrentPage ? 'page' : undefined}
                className="peer block w-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary rounded-[var(--radius-hub-item)]"
                onClick={handleLinkClick}
              >
                {innerContent}
              </Link>
              {!hasChildren && renderBookmark?.(item)}
              {hasChildren && (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  className={cn(
                    'absolute right-2 top-1/2 flex min-h-7 min-w-7 -translate-y-1/2 items-center justify-center rounded-md transition-colors hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary',
                    // 행 면이 틴트(현재)이거나 없어(조상·나머지) 셰브론은 행 글자와 같은 색을 쓴다.
                    isActive
                      ? 'text-foreground'
                      : 'text-muted-foreground hover:text-foreground peer-hover:text-foreground',
                  )}
                  onClick={toggleOpen}
                >
                  <span className="sr-only">
                    <span lang={contentLang(item.menuNm)}>{item.menuNm}</span>{' '}
                    {isOpen ? t('navCollapseSuffix') : t('navExpandSuffix')}
                  </span>
                  <div className={chevronRotation(isOpen)}>
                    <ChevronDown size={14} aria-hidden="true" />
                  </div>
                </button>
              )}
            </>
          )}
        </div>

        {hasChildren && isOpen && (
          <div className={cn(
            "mt-1 space-y-0.5 relative",
            depth === 0 && "ml-5 border-l border-border/40"
          )}>
            {item.children?.map((child, idx) => (
              <Fragment key={child.menuNo || `child-${idx}`}>
                {idx > 0 && sections[idx] !== sections[idx - 1] && <hr className="mx-4 my-2 border-border" />}
                <NavItem item={child} depth={depth + 1} />
              </Fragment>
            ))}
          </div>
        )}
      </div>
    </ActiveMenuContext.Provider>
  );
}
