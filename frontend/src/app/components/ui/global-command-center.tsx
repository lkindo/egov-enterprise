import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { Search, 
  ArrowRight, 
  LogOut, 
  ShieldCheck, 
  LayoutDashboard, 
  Star,
  History,
  Zap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useShortcut } from './global-shortcut-provider';
import { useAuth } from '@/contexts/AuthContext';
import { useCommandMenuData } from '@/hooks/api/use-command-menu-data';
import { readRecentMenuNos } from '@/lib/navigation/recent-menus';
import { COMMAND_CENTER_OPEN_EVENT } from '@/lib/navigation/command-center-bridge';
import { walkMenuTree } from '@/lib/navigation/active-menu';
import { workSections } from '@/lib/navigation/menu-sections';
import { searchCommands } from '@/lib/navigation/command-menu-search';
import { SEARCH_URL_STATE, parseSearchUrlState, serializeSearchQuery } from '@/lib/navigation/search-url-state';
import {
  normalizeInternalRoute,
  resolveMenuInternalRoute,
} from '@/lib/navigation/internal-route';
import { visibleEntries, type ShellLink } from '@/extensions/slots';
import { shellLinks } from '@/extensions/generated-shell-links';
import { contentLang } from '@/i18n/content-lang';

/** 명령 센터의 바로가기는 기능의 shell-links 기여(command-center 배치)다 — 이 파일은 기능 경로를 적지 않는다(허브 분해 H1). */
const isCommandCenterLink = (link: ShellLink) => link.placement === 'command-center';

interface CommandItem {
  id: string;
  name: string;
  displayName?: string;
  section?: string;
  parentPath?: string;
  url?: string;
  action?: () => void | Promise<void>;
  category: (typeof CATEGORY_ORDER)[number];
  icon?: React.ReactNode;
  description?: string;
}

/**
 * 결과를 묶어 그리는 분류 순서. 방향키가 고르는 순서도 이 순서다 — 그리는 순서와 고르는 순서가 다르면 '다음 항목' 이
 * 화면의 다음 항목이 아니게 된다(2026-10-10: 메뉴가 있으면 협업 허브 다음이 맨 아래 로그아웃이었다).
 */
const CATEGORY_ORDER = ['favorites', 'recents', 'menus', 'actions', 'system', 'search'] as const;
type CommandCategory = (typeof CATEGORY_ORDER)[number];

/** 항목을 분류 순서로 다시 늘어놓는다. 같은 분류 안의 순서는 그대로 둔다. */
function inDisplayOrder<T extends { category: CommandItem['category'] }>(items: readonly T[]): T[] {
  return CATEGORY_ORDER.flatMap(category => items.filter(item => item.category === category));
}

/** 결과 항목의 DOM id — combobox 의 aria-activedescendant 가 가리킨다. */
function commandOptionId(item: { id: string }): string {
  return `command-option-${item.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** 열린 모달 — Radix 대화상자는 aria-modal 없이 data-state 로 열림을 표시한다. */
const OPEN_MODAL_SELECTOR = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [aria-modal="true"]';

/**
 * 커맨드 센터(self) 밖에 열린 모달이 있는가. 비모달 Radix Popover(머리글 계정 메뉴)도 role="dialog"·data-state="open" 을
 * 내므로, Radix popper 래퍼 안의 요소는 모달로 보지 않는다.
 */
function hasOtherOpenModal(self: HTMLElement | null): boolean {
  return Array.from(document.querySelectorAll(OPEN_MODAL_SELECTOR)).some(element =>
    !self?.contains(element) && !element.closest('[data-radix-popper-content-wrapper]'));
}

export function GlobalCommandCenter() {
  const t = useTranslations('shell');
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const parsedSearch = parseSearchUrlState({ q: search });
  const searchQueryError = parsedSearch.ok
    ? null
    : parsedSearch.error === 'duplicate-query'
      ? t('commandSearchErrorDuplicate')
      : parsedSearch.error === 'query-too-long'
        ? t('commandSearchErrorTooLong', { maxLength: SEARCH_URL_STATE.maxLength })
        : t('commandSearchErrorInvalid');
  const [selectedIndex, setSelectedIndex] = useState(0);
  // [2026-09-26 DIP B5 F2] 검색어가 비었을 때 먼저 보일 즐겨찾기·최근 방문. 메뉴 번호만 들고, 보일 때 지금 볼 수
  //   있는 메뉴 목록과 맞춰 본다 — 배정이 회수된 메뉴는 기록에 있어도 보이지 않는다.
  const [recentSnapshot, setRecentSnapshot] = useState<{ userKey?: string; menuNos: number[] }>({ menuNos: [] });

  const router = useRouter();
  const { logout, user } = useAuth();
  const userKey = user?.id;
  const { headMenus, bookmarkNos } = useCommandMenuData(isOpen, user);
  const recentNos = useMemo(() => recentSnapshot.userKey === userKey ? recentSnapshot.menuNos : [], [recentSnapshot, userKey]);
  const { menus, menuByNo } = useMemo(() => {
    const byNo = new Map<number, CommandItem>();
    const allHead: CommandItem[] = [];
    const subItems: CommandItem[] = [];
    const sectionLabels = new Map<number, string>();
    for (const head of headMenus) {
      const children = head.children ?? [];
      const sections = workSections(head, children);
      children.forEach((child, index) => {
        const key = sections[index];
        if (key) sectionLabels.set(child.menuNo, t(key));
      });
    }
    for (const { item: node, ancestors } of walkMenuTree(headMenus)) {
      const url = resolveMenuInternalRoute(node);
      if (!url) continue;
      const isHead = ancestors.length === 0;
      const item: CommandItem = {
        id: isHead ? `cmd-head-${node.menuNo}` : `cmd-left-${[...ancestors, node].map(menu => menu.menuNo).join('-')}`,
        name: [...ancestors, node].map(menu => menu.menuNm).join(' > '),
        displayName: node.menuNm,
        section: sectionLabels.get(node.menuNo),
        parentPath: ancestors.length > 0 ? ancestors.map(menu => menu.menuNm).join(' > ') : undefined,
        url,
        category: 'menus',
        icon: isHead ? <LayoutDashboard size={16} /> : <ArrowRight size={14} />,
      };
      byNo.set(node.menuNo, item);
      (isHead ? allHead : subItems).push(item);
    }
    return { menus: [...allHead, ...subItems], menuByNo: byNo };
  }, [headMenus, t]);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedElementRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const restorePreviousFocus = useCallback(() => {
    const previouslyFocusedElement = previouslyFocusedElementRef.current;
    previouslyFocusedElementRef.current = null;

    if (previouslyFocusedElement?.isConnected) {
      previouslyFocusedElement.focus();
    }
  }, []);

  const openCommandCenter = useCallback(() => {
    if (document.activeElement instanceof HTMLElement) {
      previouslyFocusedElementRef.current = document.activeElement;
    }
    setSelectedIndex(0);
    setSearch('');
    // 여는 순간의 최근 방문을 읽는다(effect 안 setState 를 두지 않는다).
    setRecentSnapshot({ userKey, menuNos: readRecentMenuNos(userKey) });
    setIsOpen(true);
  }, [userKey]);

  const closeCommandCenter = useCallback(() => {
    setIsOpen(false);
    setSearch('');
  }, []);

  // 헤더의 '빠른 이동' 버튼이 보내는 열기 요청(단축키를 모르는 사용자의 입구).
  useEffect(() => {
    const open = () => openCommandCenter();
    window.addEventListener(COMMAND_CENTER_OPEN_EVENT, open);
    return () => window.removeEventListener(COMMAND_CENTER_OPEN_EVENT, open);
  }, [openCommandCenter]);

  // 1. 단축키 등록 (CMD/Ctrl+K)
  useShortcut('k', true, () => {
    if (isOpen) {
      closeCommandCenter();
      return;
    }
    // 다른 모달 위로 열면 그 모달을 inert 로 덮어 버린다 — 열지 않고, 처리하지 않은 키로 돌려 기본 동작도 막지 않는다.
    if (hasOtherOpenModal(dialogRef.current)) return false;
    openCommandCenter();
  });

  // 3. 고정 액션 정의
  // 관리자 mutation이나 구현 상태가 섞인 화면을 여기서 추정해 노출하지 않는다.
  // 권한별 업무 메뉴는 backend가 현재 authority로 필터링한 menuService 응답만 사용한다.
  const logoutAndLeaveAuthenticatedSurface = useCallback(async () => {
    try {
      await logout();
    } catch {
      // 세션 종료 API 실패가 화면 이탈을 막으면 캐시된 민감 화면이 남을 수 있다.
    } finally {
      router.replace('/login');
    }
  }, [logout, router]);

  // 바로가기는 기능이 기여한다(shell-links 의 command-center 배치). 기능이 빠진 구성에서는 그 기여 파일이 함께 지워진다.
  //   목적지는 url 키로 옮긴다 — 이 파일은 /search 검색어 승인 바인딩의 원천이라 새 URL 레코드를 만들지 않는다.
  const shortcutLinks: CommandItem[] = useMemo(() => visibleEntries(user, shellLinks, isCommandCenterLink)
    .map(({ id, label, href, icon: Icon, description }) => ({
      id: `link-${id}`, name: label, url: href, icon: Icon ? <Icon size={16} /> : undefined, category: 'menus' as const, description,
    })), [user]);

  const quickActions: CommandItem[] = useMemo(() => [
    ...shortcutLinks,
    { id: 'sys-logout', name: t('logout'), action: logoutAndLeaveAuthenticatedSurface, icon: <LogOut size={16} />, category: 'system' },
  ], [shortcutLinks, logoutAndLeaveAuthenticatedSurface, t]);

  // 4. 통합 검색 필터링
  const filteredItems = useMemo(() => {
    const combined = [...quickActions, ...menus];

    // 검색어가 있을 경우 필터링
    const results = search
      ? searchCommands(combined, search, item => t(`commandCategory_${item.category}`))
      : combined;

    // [2026-09-26 DIP V9] 통합 검색 제안은 검색어가 있으면 **항상** 마지막에 둔다. 종전에는 일치하는 메뉴가
    //   하나도 없을 때만 나와, 메뉴 이름에 걸리는 검색어로는 게시글·임직원을 찾으러 갈 길이 없었다.
    //   이름도 실제 범위로 말한다 — 통합 검색은 게시글 제목·임직원 성명·메뉴만 찾고 본문은 찾지 않는다.
    if (search && !searchQueryError) {
      const globalSearch: CommandItem = {
        id: 'global-search',
        name: t('commandCenterSearchDescription', { query: search }),
        url: `/search?q=${serializeSearchQuery({ q: search })}`,
        category: 'search',
        icon: <Search size={16} />
      };
      return inDisplayOrder([...results.slice(0, 9), globalSearch]);
    }

    if (!search) {
      const pick = (nos: readonly number[], category: Extract<CommandCategory, 'favorites' | 'recents'>, prefix: string, icon: React.ReactNode) =>
        nos.flatMap(no => {
          const menu = menuByNo.get(no);
          return menu ? [{ ...menu, id: `${prefix}-${no}`, category, icon }] : [];
        }).slice(0, 5);
      const favorites = pick(bookmarkNos, 'favorites', 'fav', <Star size={16} />);
      const recents = pick(recentNos.filter(no => !bookmarkNos.includes(no)), 'recents', 'recent', <History size={16} />);
      return inDisplayOrder([...favorites, ...recents, ...results.slice(0, 10)]);
    }

    return inDisplayOrder(results.slice(0, 10));
  }, [search, searchQueryError, menus, quickActions, menuByNo, bookmarkNos, recentNos, t]);

  // 5. 핸들바 및 포커스 관리
  useEffect(() => {
    if (!isOpen) return;

    const dialog = dialogRef.current;
    const modalLayer = dialog?.parentElement;
    if (!dialog || !modalLayer) return;

    const snapshots = new Map<HTMLElement, {
      ariaHidden: string | null;
      inert: string | null;
    }>();

    const isolateSiblingSubtrees = () => {
      let activeBranch: HTMLElement = modalLayer;

      while (true) {
        const parent: HTMLElement | null = activeBranch.parentElement;
        if (!parent) break;

        for (const sibling of Array.from(parent.children)) {
          if (sibling === activeBranch || !(sibling instanceof HTMLElement)) continue;

          if (!snapshots.has(sibling)) {
            snapshots.set(sibling, {
              ariaHidden: sibling.getAttribute('aria-hidden'),
              inert: sibling.getAttribute('inert'),
            });
          }

          sibling.setAttribute('aria-hidden', 'true');
          sibling.setAttribute('inert', '');
        }

        activeBranch = parent;
        if (parent === document.body) break;
      }
    };

    const isInIsolatedSubtree = (target: EventTarget | null) =>
      target instanceof Node
      && Array.from(snapshots.keys()).some(element => element.contains(target));

    const preventBackgroundClick = (event: MouseEvent) => {
      if (!isInIsolatedSubtree(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const keepFocusInDialog = (event: FocusEvent) => {
      if (!isInIsolatedSubtree(event.target)) return;
      event.preventDefault();
      (inputRef.current ?? dialog).focus();
    };

    isolateSiblingSubtrees();
    const observer = new MutationObserver(isolateSiblingSubtrees);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('click', preventBackgroundClick, true);
    document.addEventListener('focusin', keepFocusInDialog, true);

    return () => {
      observer.disconnect();
      document.removeEventListener('click', preventBackgroundClick, true);
      document.removeEventListener('focusin', keepFocusInDialog, true);

      for (const [element, snapshot] of Array.from(snapshots.entries()).reverse()) {
        if (snapshot.ariaHidden === null) {
          element.removeAttribute('aria-hidden');
        } else {
          element.setAttribute('aria-hidden', snapshot.ariaHidden);
        }

        if (snapshot.inert === null) {
          element.removeAttribute('inert');
        } else {
          element.setAttribute('inert', snapshot.inert);
        }
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      inputRef.current?.focus();
      return;
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      restorePreviousFocus();
    }
  }, [isOpen, restorePreviousFocus]);

  useEffect(() => () => restorePreviousFocus(), [restorePreviousFocus]);

  const handleSelect = useCallback(async (item: CommandItem) => {
    if (!item) return;
    if (item.action) {
      await item.action();
    } else if (item.url) {
      const route = normalizeInternalRoute(item.url);
      if (route) router.push(route);
    }
    closeCommandCenter();
  }, [router, closeCommandCenter]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') {
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusableElements = Array.from(dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter(element => element.getAttribute('aria-hidden') !== 'true'
        // 결과 항목(option)은 tabindex=-1 이다 — 방향키로 고르는 항목을 Tab 순서에 다시 넣지 않는다.
        && element.getAttribute('tabindex') !== '-1');

      // 처음·끝 요소가 없으면(갈 곳 0개) 대화상자 자신에 머문다 — 종전의 길이 0 검사와 같다.
      const firstElement = focusableElements[0];
      const lastElement = focusableElements.at(-1);
      if (!firstElement || !lastElement) {
        e.preventDefault();
        dialog.focus();
        return;
      }

      const activeElement = document.activeElement;

      if (e.shiftKey && (activeElement === firstElement || !dialog.contains(activeElement))) {
        e.preventDefault();
        lastElement.focus();
      } else if (!e.shiftKey && (activeElement === lastElement || !dialog.contains(activeElement))) {
        e.preventDefault();
        firstElement.focus();
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // 결과가 0건(검색어 오류)이면 고를 항목이 없다 — % 0 은 NaN 이다.
      if (filteredItems.length === 0) return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = (selectedIndex + step + filteredItems.length) % filteredItems.length;
      setSelectedIndex(nextIndex);
      // 결과 상자는 높이가 제한돼 있다 — 방향키로 고른 항목이 상자 밖에 남지 않게 끌어온다(마우스 선택은 이미 보이는 항목이다).
      const nextItem = filteredItems[nextIndex];
      if (nextItem) document.getElementById(commandOptionId(nextItem))?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      // 한글 조합을 끝내는 Enter 는 항목 실행이 아니다 — 조합 중인 글자가 검색어에 들어가기 전에 선택 항목이 열린다.
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      // 결과가 비어 고른 항목이 없으면 아무것도 하지 않는다 — handleSelect 의 빈 항목 처리와 같다.
      const selected = filteredItems[selectedIndex];
      if (selected) void handleSelect(selected);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeCommandCenter();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[10000] flex items-start justify-center overflow-y-auto pt-[12vh] px-4 md:px-6">
      <div
        aria-hidden="true"
        data-testid="global-command-backdrop"
        // 다크 모드의 surface-inverse 는 대화상자의 --card 와 같은 값이라 배경과 창이 한 덩어리로 보였다(1.00:1).
        // 다크에서는 card 보다 어두운 background 로 깐다.
        className="fixed inset-0 bg-surface-inverse dark:bg-background animate-in fade-in duration-200"
        onClick={closeCommandCenter}
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('commandCenterDialogLabel')}
        tabIndex={-1}
        className="relative w-full max-w-2xl bg-card border border-border rounded-xl shadow-2xl overflow-hidden"
        onKeyDown={handleKeyDown}
      >
        {/* Search Header */}
        {/* 입력칸이 늘 초점을 가진다(열 때 자동 초점, Tab 도 이 칸에 머문다) — 초점 고리는 테두리 없는 입력 대신 이 줄에 그린다. */}
        <div className="flex items-center px-4 py-3 gap-3 border-b border-border focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
          <div className="p-2 bg-primary/10 rounded-lg text-primary shrink-0">
            <Search size={18} aria-hidden="true" />
          </div>
          {/* [2026-09-26 DIP V9] 입력은 결과 목록을 조종하는 combobox 다. 방향키로 옮긴 항목을
              aria-activedescendant 로 보조기술에 알린다 — 종전에는 강조만 바뀌고 무엇이 골라졌는지 말하지 않았다. */}
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={filteredItems.length > 0}
            aria-controls="command-center-results"
            aria-autocomplete="list"
            aria-activedescendant={filteredItems[selectedIndex] ? commandOptionId(filteredItems[selectedIndex]) : undefined}
            aria-label={t('commandCenterSearchLabel')}
            maxLength={SEARCH_URL_STATE.maxLength}
            aria-invalid={Boolean(searchQueryError) || undefined}
            aria-describedby={searchQueryError ? 'command-search-query-error' : undefined}
            placeholder={t('commandCenterPlaceholder')}
            className="flex-1 min-w-0 bg-transparent border-none focus-visible:outline-hidden text-base sm:text-lg font-semibold placeholder:text-muted-foreground tracking-tight"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setSelectedIndex(0);
            }}
          />
          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <div className="px-2 py-1 bg-muted rounded-md border border-border text-xs font-medium text-muted-foreground tracking-tight">{t('commandCenterEscClose')}</div>
          </div>
        </div>

        {/* Results Container */}
        <div className="max-h-[min(460px,max(10rem,calc(100dvh-16rem)))] overflow-y-auto p-3 scrollbar-hide">
          {searchQueryError ? <p id="command-search-query-error" role="alert" className="text-sm text-destructive-emphasis">{searchQueryError}</p> : null}
          {filteredItems.length > 0 ? (
            <div id="command-center-results" role="listbox" aria-label={t('commandCenterResultsLabel')} className="space-y-3">
              {CATEGORY_ORDER.map(cat => {
                const catItems = filteredItems.filter(item => item.category === cat);
                if (catItems.length === 0) return null;
                const categoryLabel = t(`commandCategory_${cat}`);

                return (
                  <div key={cat} role="group" aria-label={categoryLabel} className="space-y-1">
                    <p className="text-xs font-semibold text-muted-foreground px-2.5 mb-1.5 flex items-center gap-2">
                      <span className="w-3 h-px bg-muted-foreground/30" />
                      {categoryLabel}
                    </p>
                    <div className="grid grid-cols-1 gap-0.5">
                      {catItems.map((item) => {
                        const globalIndex = filteredItems.indexOf(item);
                        const isFocused = globalIndex === selectedIndex;
                        // option 의 자식은 접근 트리에서 표현용이라 설명 글자가 낭독되지 않는다 — 설명으로 따로 잇는다.
                        const descriptionId = item.description ? `${commandOptionId(item)}-description` : undefined;
                        // 메뉴 트리에서 온 항목만 말단 이름과 상위 경로를 구조 필드로 분리한다 — 통합 검색어('A > B') 등이 잘리지 않게 한다(aria-label 은 전체 이름 유지).
                        const leafName = item.displayName ?? item.name;
                        const parentPath = item.parentPath ?? null;

                        return (
                          <button
                            key={item.id}
                            id={commandOptionId(item)}
                            role="option"
                            aria-selected={isFocused}
                            tabIndex={-1}
                            aria-label={item.name}
                            aria-describedby={descriptionId}
                            lang={contentLang(item.name)}
                            className={cn(
                              "w-full min-h-10 flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg transition-colors group text-left",
                              isFocused
                                ? "bg-primary text-primary-foreground shadow-sm z-10"
                                : "hover:bg-primary/5 text-foreground"
                            )}
                            onClick={() => void handleSelect(item)}
                            onMouseEnter={() => setSelectedIndex(globalIndex)}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <div className={cn(
                                "w-7 h-7 shrink-0 rounded-md flex items-center justify-center transition-colors",
                                isFocused ? "bg-primary-foreground/20 text-primary-foreground" : "bg-muted text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary"
                              )}>
                                {item.icon || <ShieldCheck size={16} />}
                              </div>
                              <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <span lang={contentLang(leafName)} className="min-w-0 [overflow-wrap:anywhere] font-semibold text-sm tracking-tight">{leafName}</span>
                                {parentPath && (
                                  <span lang={contentLang(parentPath)} className={cn(
                                    "min-w-0 [overflow-wrap:anywhere] text-xs",
                                    isFocused ? "text-primary-foreground" : "text-muted-foreground"
                                  )}>
                                    {parentPath}
                                  </span>
                                )}
                                {item.description && (
                                  <span id={descriptionId} lang={contentLang(item.description)} className={cn(
                                    "min-w-0 [overflow-wrap:anywhere] text-xs",
                                    isFocused ? "text-primary-foreground" : "text-muted-foreground"
                                  )}>
                                    {item.description}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className={cn(
                              "shrink-0 transition-opacity",
                              isFocused ? "opacity-100" : "opacity-0"
                            )}>
                              <ArrowRight size={16} aria-hidden="true" />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-12 text-center space-y-4">
              <div className="w-16 h-16 bg-muted/30 rounded-lg flex items-center justify-center mx-auto">
                <Zap size={32} className="text-muted-foreground/20" aria-hidden="true" />
              </div>
              <div>
                <p className="text-base font-bold text-foreground">{t('commandCenterEmptyTitle')}</p>
                <p className="text-xs text-muted-foreground font-medium mt-1">{t('commandCenterEmptyHint')}</p>
              </div>
            </div>
          )}
        </div>

        {/* Intelligence Footer */}
        <div className="bg-muted/60 px-4 py-2.5 border-t border-border flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-1.5">
              <kbd className="px-1.5 py-0.5 bg-background border border-border rounded text-xs font-semibold">{t('commandCenterKeyMove')}</kbd>
              <span className="text-xs font-medium text-muted-foreground">{t('commandCenterActionMove')}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <kbd className="px-1.5 py-0.5 bg-background border border-border rounded text-xs font-semibold">{t('commandCenterKeyEnter')}</kbd>
              <span className="text-xs font-medium text-muted-foreground">{t('commandCenterActionSelect')}</span>
            </div>
          </div>

              <span className="text-xs font-medium text-muted-foreground">
                {t('commandCenterPermissionNotice')}
              </span>
        </div>
      </div>
    </div>
  );
}
