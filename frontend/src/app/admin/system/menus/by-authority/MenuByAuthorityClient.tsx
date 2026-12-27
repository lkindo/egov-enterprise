'use client';

import { useState, useMemo, use, useEffect, useRef, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { ChevronRight, File, Folder, Loader2, Network, RefreshCcw, Search, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { authorAdminService, AuthorInfo } from '@/services/foundation/system/AuthorAdminService';
import { menuAdminService } from '@/services/foundation/system/MenuAdminService';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { fetchAllPages } from '@/lib/api/fetch-all-pages';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useOverflowRegion } from '@/components/ui/table';
import { MenuByAuthority } from '@/types/foundation/security';
import { menuKeys } from '@/queries/menu-keys';
import { FilterSelectFrame } from '@/app/components/patterns/filter-select';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { failureMessage } from '@/lib/safe-error-log';

/**
 * 배정된 메뉴를 계층으로 묶는다.
 *
 * ⚠ 최상위 판정은 `== null` 과 `0` 을 **둘 다** 받아야 한다. V2_100 이 최상위 4개를
 *   `up_menu_sn = NULL` 로 고정했고(그 마이그레이션이 `count(*) WHERE up_menu_sn IS NULL <> 4` 를
 *   예외로 검사한다) 백엔드는 그 값을 그대로 싣는다(MenuService.getAllMenus → MenuDto.upMenuSn).
 *   종전 판정이 `=== 0` 하나였던 탓에 최상위가 한 건도 잡히지 않아 **모든 권한 그룹에서 트리가
 *   비었고**, 화면은 툴바가 배정 건수를 세는 바로 옆에서 "할당된 메뉴 없음" 을 보여 줬다.
 *
 * ⚠ 부모가 배정 집합에 없으면 그 자식을 버리지 않고 최상위로 올린다. 이 화면이 답하는 질문은
 *   "이 그룹이 무엇을 보는가" 인데, 상위 메뉴가 배정되지 않았다는 이유로 배정된 하위 메뉴를
 *   숨기면 화면이 사실보다 적게 말한다.
 */
export function buildMenuTree(menuList: MenuByAuthority[]): MenuByAuthority[] {
  const menuMap = new Map<number, MenuByAuthority>();
  const rootMenus: MenuByAuthority[] = [];

  menuList.forEach(menu => {
    menuMap.set(menu.menuNo, { ...menu, children: [] });
  });

  menuList.forEach(menu => {
    const currentMenu = menuMap.get(menu.menuNo)!;
    const parentId = menu.upperMenuId;
    const parent = parentId == null || parentId === 0 ? undefined : menuMap.get(parentId);
    if (parent) {
      parent.children = parent.children || [];
      parent.children.push(currentMenu);
    } else {
      rootMenus.push(currentMenu);
    }
  });

  return rootMenus;
}

function collectBranchIds(menus: MenuByAuthority[]): number[] {
  const ids: number[] = [];
  const walk = (list: MenuByAuthority[]) => {
    for (const menu of list) {
      if (menu.children && menu.children.length > 0) {
        ids.push(menu.menuNo);
        walk(menu.children);
      }
    }
  };
  walk(menus);
  return ids;
}

function filterMenuTree(
  menus: MenuByAuthority[],
  query: string,
): { items: MenuByAuthority[]; expandedIds: Set<number> } {
  const normalized = query.trim().toLowerCase();
  const expandedIds = new Set<number>();
  if (!normalized) return { items: menus, expandedIds };
  const walk = (list: MenuByAuthority[]): MenuByAuthority[] => {
    const matched: MenuByAuthority[] = [];
    for (const menu of list) {
      const selfMatch = menu.menuNm.toLowerCase().includes(normalized)
        || String(menu.menuNo).includes(normalized);
      const childMatches = menu.children && menu.children.length > 0 ? walk(menu.children) : [];
      if (selfMatch || childMatches.length > 0) {
        if (childMatches.length > 0) expandedIds.add(menu.menuNo);
        matched.push({
          ...menu,
          children: childMatches.length > 0 ? childMatches : (selfMatch ? menu.children : []),
        });
      }
    }
    return matched;
  };
  return { items: walk(menus), expandedIds };
}

function MenuTreeScrollRegion({ children }: { children: ReactNode }) {
  const scrollRegionProps = useOverflowRegion<HTMLDivElement>('메뉴 계층 스크롤 영역');
  return (
    <div {...scrollRegionProps} className="relative max-h-[70vh] overflow-y-auto">
      {children}
    </div>
  );
}

/**
 * 서버 조회 결과 봉투.
 * 실패를 빈 배열로 삼켜 "데이터 0건"으로 위장하지 않기 위해, 사유를 함께 실어 나른다.
 */
export type FetchResult<T> = { data: T; error: string | null };

interface MenuByAuthorityClientProps {
  authorsPromise: Promise<FetchResult<AuthorInfo[]>>;
}

export default function MenuByAuthorityClient({ authorsPromise }: MenuByAuthorityClientProps) {
  // [P1: Waterfall Elimination] Resolve authors data via use()
  const initialAuthors = use(authorsPromise);

  const queryClient = useQueryClient();
  const router = useRouter();
  const menuSearchInputRef = useRef<HTMLInputElement>(null);
  const { user, loading: authLoading } = useAuth();
  const canReadMenus = canPermission(user, 'MENU_READ');

  const [listState, updateListState] = useSessionListState('system-menus-by-authority', {
    selectedAuthority: '',
    keyword: '',
  });
  const selectedAuthority = listState.selectedAuthority;
  const menuKeyword = listState.keyword;
  const trimmedMenuKeyword = menuKeyword.trim();
  const [expandedMenus, setExpandedMenus] = useState<Set<number>>(new Set());
  const [searchExpandedState, setSearchExpandedState] = useState<{ query: string; overrides: Record<number, boolean> }>({
    query: '',
    overrides: {},
  });

  const {
    data: authorities = [],
    isFetching: isAuthorFetching,
    isFetchedAfterMount: isAuthorFetchedAfterMount,
    isError: isAuthorError,
    error: authorError,
    refetch: refetchAuthorities,
  } = useQuery({
    queryKey: menuKeys.authoritiesAll,
    queryFn: () => fetchAllPages(
      (page, size) => authorAdminService.getAuthorList({ page, size, searchCondition: '1', searchKeyword: '' }),
    ),
    initialData: initialAuthors.data,
    // 서버 조회가 실패했다면 캐시를 즉시 stale 로 두어 클라이언트 재조회가 가능하게 한다.
    staleTime: initialAuthors.error ? 0 : 5 * 60 * 1000,
  });

  /**
   * 클라이언트 재조회 실패, 또는 마운트 뒤 재조회가 아직 끝나지 않은 동안의 서버(SSR) 실패를 드러낸다.
   * SSR 봉투는 렌더마다 같은 값이라, 마운트 뒤 재조회가 성공하면 그 사유를 버려야 배너가 회복을 따라간다.
   */
  const authorityErrorMessage = isAuthorError
    ? failureMessage(authorError, '네트워크 상태를 확인한 뒤 다시 시도해 주세요.')
    : isAuthorFetchedAfterMount ? null : initialAuthors.error;

  const {
    data: rawMenus,
    isLoading: isMenuLoading,
    isFetching: isMenuFetching,
    isError: isMenuError,
    error: menuError,
    refetch: refetchMenus,
  } = useQuery({
    queryKey: menuKeys.menuTree(selectedAuthority),
    queryFn: () => authorAdminService.getAuthorMenus(selectedAuthority),
    enabled: !!selectedAuthority,
  });

  /**
   * 메뉴 계층은 별도 API 에서 가져온다.
   *
   * [2026-08-29] 권한별 메뉴 응답에는 **메뉴 번호도 상위 메뉴도 없다** — MenuCreateDto 는
   * menuSn·authrtCd·authrtNm·chkYeoBu 만 담는다(서버 projection 에는 menuNm·upperMenuSn 이
   * 있지만 MenuService.selectMenuCreatList 가 DTO 로 옮기지 않는다). 그래서 종전
   * buildMenuTree 는 `menu.upperMenuId === 0` 을 `undefined === 0` 으로 비교해 루트를 하나도
   * 만들지 못했고, **모든 권한에서 트리가 영구히 비어 '할당된 메뉴 없음' 이 떴다** — 지표
   * 카드가 0 이 아닌 수를 찍는 바로 옆에서.
   *
   * 계층·이름은 /menus/all 이 이미 내려주므로(권한 관리 화면이 쓰는 것과 같은 조합) 두 응답을
   * 합친다. 서버 계약 변경 없이 화면만으로 해소된다.
   */
  const {
    data: allMenus = [],
    isLoading: isAllMenusLoading,
    isFetching: isAllMenusFetching,
    isError: isAllMenusError,
    error: allMenusError,
    refetch: refetchAllMenus,
  } = useQuery({
    queryKey: [...menuKeys.adminMenusAll, canReadMenus ? 'menu-all' : 'authz-catalog'],
    enabled: !authLoading && Boolean(user),
    queryFn: async () => {
      if (canReadMenus) {
        return menuAdminService.getAllMenus();
      }
      const { authorizationAdminService } = await import('@/services/foundation/system/AuthorizationAdminService');
      const catalog = await authorizationAdminService.getCatalog();
      return catalog.navigation
        .map((item, index) => ({
          menuNo: Number(item.code),
          menuNm: item.name,
          upMenuSn: item.parentCode !== null ? Number(item.parentCode) : 0,
          menuOrdr: index + 1,
        }))
        .filter((item) => Number.isFinite(item.menuNo));
    },
  });

  /** 선택 권한에 실제로 부여된 메뉴 번호. 응답은 '메뉴 전체 + 할당 플래그' 라 플래그로 거른다. */
  const assignedMenuSns = useMemo(
    () => new Set(
      (rawMenus ?? [])
        .filter(m => m.chkYeoBu === 1)
        .map(m => m.menuSn)
        .filter((sn): sn is number => typeof sn === 'number'),
    ),
    [rawMenus],
  );

  const menuTree = useMemo(
    () => buildMenuTree(
      allMenus
        .filter(m => assignedMenuSns.has(m.menuNo))
        .map(m => ({
          menuNo: m.menuNo,
          menuNm: m.menuNm,
          upperMenuId: m.upMenuSn,
          menuOrdr: m.menuOrdr,
        })),
    ),
    [allMenus, assignedMenuSns],
  );

  useEffect(() => {
    if (
      !isAuthorFetching
      && !authorityErrorMessage
      && authorities.length > 0
      && selectedAuthority
      && !authorities.some((auth) => auth.authrtCd === selectedAuthority)
    ) {
      updateListState({ selectedAuthority: '', keyword: '' });
    }
  }, [authorities, authorityErrorMessage, isAuthorFetching, selectedAuthority, updateListState]);

  const branchIds = useMemo(() => collectBranchIds(menuTree), [menuTree]);
  const filteredTree = useMemo(
    () => filterMenuTree(menuTree, trimmedMenuKeyword),
    [menuTree, trimmedMenuKeyword],
  );

  /** 실제 트리에서 계산한 최대 계층 깊이(선택 전에는 0). */
  const treeDepth = useMemo(() => {
    const walk = (items: MenuByAuthority[], depth: number): number =>
      items.reduce(
        (max, item) => Math.max(max, item.children && item.children.length > 0 ? walk(item.children, depth + 1) : depth),
        depth,
      );
    return menuTree.length > 0 ? walk(menuTree, 1) : 0;
  }, [menuTree]);

  const isRefreshing = isAuthorFetching || isMenuFetching || isAllMenusFetching;

  // 새로고침은 이 화면이 소비하는 세 질의(권한 목록 · 선택 권한의 메뉴 할당 · 전체 메뉴 계층)를 모두 무효화한다.
  // 메뉴 트리는 selectedAuthority 를 키에 포함하므로 접두 키로 일괄 무효화한다.
  const handleRefresh = () => {
    queryClient.invalidateQueries({ queryKey: menuKeys.authoritiesAll });
    queryClient.invalidateQueries({ queryKey: menuKeys.menuTreeRoot });
    queryClient.invalidateQueries({ queryKey: menuKeys.adminMenusAll });
  };

  const toggleExpand = (menuNo: number, currentlyExpanded?: boolean) => {
    if (trimmedMenuKeyword) {
      setSearchExpandedState((prev) => ({
        query: trimmedMenuKeyword,
        overrides: {
          ...(prev.query === trimmedMenuKeyword ? prev.overrides : {}),
          [menuNo]: !currentlyExpanded,
        },
      }));
      return;
    }
    setExpandedMenus(prev => {
      const newSet = new Set(prev);
      if (newSet.has(menuNo)) {
        newSet.delete(menuNo);
      } else {
        newSet.add(menuNo);
      }
      return newSet;
    });
  };

  const currentAuth = authorities.find((a) => a.authrtCd === selectedAuthority);
  const activeFilters: ActiveFilterChip[] = [
    ...(selectedAuthority
      ? [{
          id: 'authority',
          label: `권한 그룹: ${currentAuth ? `${currentAuth.authrtNm} (${currentAuth.authrtCd})` : selectedAuthority}`,
          onClear: () => updateListState({ selectedAuthority: '', keyword: '' }),
        }]
      : []),
    ...(trimmedMenuKeyword
      ? [{
          id: 'keyword',
          label: `메뉴 검색: ${trimmedMenuKeyword}`,
          onClear: () => updateListState({ keyword: '' }),
        }]
      : []),
  ];

  const renderMenuTree = (menus: MenuByAuthority[], depth: number = 0) => (
    <ul className="space-y-0.5">
      {menus.map((menu) => {
        const hasChildren = menu.children && menu.children.length > 0;
        const isExpanded = trimmedMenuKeyword
          ? (searchExpandedState.query === trimmedMenuKeyword && Object.hasOwn(searchExpandedState.overrides, menu.menuNo)
            ? searchExpandedState.overrides[menu.menuNo]!
            : filteredTree.expandedIds.has(menu.menuNo))
          : expandedMenus.has(menu.menuNo);

        return (
          <li key={menu.menuNo}>
            {hasChildren ? (
              <button
                type="button"
                aria-expanded={isExpanded}
                aria-label={`${menu.menuNm} 하위 메뉴 ${isExpanded ? '접기' : '펼치기'}`}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                style={{ paddingLeft: `${depth * 20 + 8}px` }}
                onClick={() => toggleExpand(menu.menuNo, isExpanded)}
              >
                {/* 펼침 표시는 자리를 고정한다 — 있을 때만 그리면 잎과 가지의 들여쓰기가 어긋난다. */}
                <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                  <ChevronRight size={14} aria-hidden="true" className={cn('transition-transform', isExpanded && 'rotate-90')} />
                </span>
                {/* e2e(06-ops-governance)는 lucide-folder·lucide-file 클래스로 메뉴 항목이 그려졌는지 확인한다. */}
                <Folder size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate text-[length:var(--font-size-body)] text-foreground">{menu.menuNm}</span>
                <span className="ml-auto flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                  <span className="tabular-nums">{menu.menuNo}</span>
                </span>
              </button>
            ) : (
              <div
                className="flex items-center gap-2 rounded px-2 py-1.5 cursor-default"
                style={{ paddingLeft: `${depth * 20 + 8}px` }}
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground" />
                <File size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate text-[length:var(--font-size-body)] text-foreground">{menu.menuNm}</span>
                <span className="ml-auto flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                  <span className="tabular-nums">{menu.menuNo}</span>
                </span>
              </div>
            )}
            {hasChildren && isExpanded && renderMenuTree(menu.children!, depth + 1)}
          </li>
        );
      })}
    </ul>
  );

  return (
    <WorkListPage
      title="그룹별 메뉴 현황"
      description="권한 그룹을 고르면 그 그룹에 배정된 메뉴 계층을 보여 줍니다. 배정은 권한 그룹 관리 화면에서 바꿉니다."
      breadcrumbItems={[{ label: '권한 보안' }, { label: '그룹별 메뉴 현황' }]}
      filterStateKey="system-menus-by-authority"
      activeFilters={activeFilters}
      // 배정 조회의 응답을 받기 전(그룹을 고른 직후)이나 조회가 실패한 동안의 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={selectedAuthority && rawMenus !== undefined && !isMenuError && !isAllMenusError ? assignedMenuSns.size : undefined}
      actions={(
        <Button type="button" variant="outline" size="sm" onClick={() => router.push('/admin/security/authority')} className="gap-1.5">
          <ShieldCheck size={14} aria-hidden="true" /> 권한 그룹 관리
        </Button>
      )}
      filter={(
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelectFrame htmlFor="authority-select" label="권한 그룹" className="w-full sm:w-80">
            <Select value={selectedAuthority} onValueChange={(next) => updateListState({ selectedAuthority: next })}>
              <SelectTrigger id="authority-select" className="min-w-0 flex-1 rounded-none border-0 px-2 text-[length:var(--font-size-body)] shadow-none focus-visible:ring-0 focus-visible:-outline-offset-2 data-[size=default]:h-full">
                <SelectValue placeholder="권한 그룹을 선택하세요" />
              </SelectTrigger>
              <SelectContent>
                {authorities.map((auth) => (
                  <SelectItem key={auth.authrtCd} value={auth.authrtCd} className="text-[length:var(--font-size-body)]">
                    {auth.authrtNm} ({auth.authrtCd})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FilterSelectFrame>
          <div className="relative min-w-[min(15rem,100%)] flex-1 sm:max-w-xs">
            <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={menuSearchInputRef}
              aria-label="메뉴 이름 또는 번호 검색"
              placeholder="메뉴 이름·번호 검색"
              value={menuKeyword}
              disabled={!selectedAuthority}
              onChange={(event) => updateListState({ keyword: event.target.value })}
              onKeyDown={(event) => {
                if (
                  event.key === 'Escape'
                  && !event.defaultPrevented
                  && !event.nativeEvent.isComposing
                  && event.nativeEvent.keyCode !== 229
                  && menuKeyword
                ) {
                  event.preventDefault();
                  updateListState({ keyword: '' });
                }
              }}
              className={cn('h-[var(--control-h)] pl-9', menuKeyword && 'pr-9')}
            />
            {menuKeyword && (
              <button
                type="button"
                aria-label="메뉴 검색어 지우기"
                onClick={() => {
                  updateListState({ keyword: '' });
                  menuSearchInputRef.current?.focus();
                }}
                className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          {/* 권한 목록 조회가 실패한 동안의 개수는 0 이 아니라 '알 수 없음'이다 — 사유는 아래 경고가 말한다. */}
          {!authorityErrorMessage && (
            <p className="basis-full text-xs text-muted-foreground">
              조회된 권한 그룹 {authorities.length}개
              {selectedAuthority && treeDepth > 0 ? ` · 선택한 그룹의 메뉴 계층 ${treeDepth}단계` : ''}
            </p>
          )}
        </div>
      )}
      toolbarActions={(
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleRefresh}
          disabled={isRefreshing}
          aria-label="권한 목록과 메뉴 트리 새로고침"
          className="gap-1.5"
        >
          <RefreshCcw size={14} aria-hidden="true" className={cn(isRefreshing && 'animate-spin')} />
          새로고침
        </Button>
      )}
    >
      {/* 권한 목록 조회 실패는 역할 0건으로 위장하지 않고 사유와 재시도 수단을 노출한다. */}
      {authorityErrorMessage && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
          <ShieldAlert size={14} className="shrink-0 text-destructive-emphasis" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-[length:var(--font-size-body)] text-destructive-emphasis">
            권한 목록을 불러오지 못했습니다. {authorityErrorMessage}
          </p>
          <Button variant="outline" size="sm" onClick={() => refetchAuthorities()} className="shrink-0 gap-1.5">
            <RefreshCcw size={14} aria-hidden="true" /> 다시 시도
          </Button>
        </div>
      )}

      <section aria-labelledby="menu-hierarchy-title" className="rounded-md border border-border bg-card">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-[var(--filter-pad)] py-2">
          <Network size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          {/* e2e 가 이 제목을 메뉴 계층 접미로 찾는다 — 접미를 유지한다. */}
          <h2 id="menu-hierarchy-title" className="truncate text-[length:var(--font-size-body)] font-semibold text-foreground">
            {currentAuth ? `[${currentAuth.authrtNm}] 메뉴 계층` : '메뉴 계층'}
          </h2>
          {selectedAuthority && branchIds.length > 0 && !trimmedMenuKeyword && (
            <div className="ml-auto flex items-center gap-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setExpandedMenus(new Set(branchIds))}>
                모두 펼치기
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setExpandedMenus(new Set())}>
                모두 접기
              </Button>
            </div>
          )}
          {(isMenuLoading || isAllMenusLoading || authLoading) && <Loader2 size={14} aria-hidden="true" className={cn('shrink-0 animate-spin text-muted-foreground', !(selectedAuthority && branchIds.length > 0 && !trimmedMenuKeyword) && 'ml-auto')} />}
        </header>
        <div className="p-[var(--filter-pad)]">
          {!selectedAuthority ? (
            <p role="status" className="py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">
              메뉴를 확인할 권한 그룹을 먼저 선택하세요.
            </p>
          ) : isMenuLoading || isAllMenusLoading || authLoading ? (
            <p role="status" className="py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">
              선택한 권한 그룹의 메뉴를 불러오는 중입니다.
            </p>
          ) : isMenuError || isAllMenusError ? (
            // 할당 조회뿐 아니라 전체 메뉴(/menus/all, MENU_READ) 실패도 "할당된 메뉴 없음"으로 위장하지 않는다.
            <ErrorStateDisplay
              error={isMenuError ? menuError : allMenusError}
              onRetry={() => {
                if (isMenuError) void refetchMenus();
                if (isAllMenusError) void refetchAllMenus();
              }}
            />
          ) : menuTree.length === 0 ? (
            <p role="status" className="py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">
              할당된 메뉴 없음
            </p>
          ) : filteredTree.items.length === 0 ? (
            <div className="space-y-3 py-6 text-center">
              <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
                {emptyResultMessage(trimmedMenuKeyword, '할당된 메뉴 없음')}
              </p>
              <EmptyRecoveryBar
                onResetAll={() => updateListState({ keyword: '' })}
                resetLabel="검색어 지우기"
                focusTargetRef={menuSearchInputRef}
              />
            </div>
          ) : (
            <MenuTreeScrollRegion>{renderMenuTree(filteredTree.items)}</MenuTreeScrollRegion>
          )}
        </div>
      </section>
    </WorkListPage>
  );
}