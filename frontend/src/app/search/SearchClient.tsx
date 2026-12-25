'use client';

import { useMemo, useState, type ReactNode } from 'react';
// ⚠ `useSearchParams` 를 여기서 쓰지 않는다 — 검색어는 서버가 prop 으로 준다(아래 주석 참조).
import Link from 'next/link';
import { useQueries, useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, ChevronRight, Compass, Layout, Search, User as UserIcon, type LucideIcon } from 'lucide-react';
import { AbsenceBadge } from '@/app/components/ui/absence-badge';
import { StandardTabs, TabPanel, standardTabId } from '@/app/components/ui/standard-tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { searchSources } from '@/extensions/generated-search-sources';
import { isContributionVisible, type SearchHit, type SearchSource } from '@/extensions/slots';
import { useSlotEntries } from '@/extensions/use-slot-entries';
import { canOpenPage } from '@/lib/auth/page-access';
import { walkMenuTree } from '@/lib/navigation/active-menu';
import { resolveMenuInternalRoute } from '@/lib/navigation/internal-route';
import { SEARCH_URL_STATE } from '@/lib/navigation/search-url-state';
import { menuService } from '@/services/business/user/MenuService';
import { userSearchService, type UserSearchResult } from '@/services/business/user/UserSearchService';
import { WORK_SEARCH_SOURCE } from './work-search-source';

interface SearchResultsContentProps {
    query: string;
    queryError?: string;
}

/** 메뉴를 뺀 모든 칸이 받아들이는 최소 글자 수. 서버가 이보다 짧으면 빈 목록을 주므로 부르지 않는다. */
const MIN_REMOTE_QUERY_LENGTH = 2;
/** '전체 결과' 탭이 칸마다 보이는 건수. 나머지는 그 칸의 탭에서 본다. */
const PREVIEW_ROWS = 5;
const MAX_USERS = 10;
const SEARCH_RESULTS_PANEL_ID = 'search-results-panel';
const TAB_PREFIX = 'search';
/** 검색은 매번 지금의 자료를 묻는다. 실패는 그 칸에만 알리므로 오류 경계로 올리지 않고, 다시 시도는 사용자가 고른다. */
const SEARCH_QUERY = { staleTime: 0, gcTime: 0, retry: false, throwOnError: false, placeholderData: undefined } as const;

/** 결과 한 칸. 확장 자리의 칸, 임직원, 메뉴를 같은 모양으로 다룬다. */
interface SearchAxis {
    id: string;
    /** 탭과 오류 문장에 쓰는 이름. */
    label: string;
    /** 묶음 제목. */
    heading: string;
    icon: LucideIcon;
    pending: boolean;
    failed: boolean;
    retry: () => void;
    rows: readonly ReactNode[];
    grid?: boolean;
    /** 더 있을 수 있을 때 여는 목록 화면. */
    moreHref?: string;
}

/** 이름 끝 글자의 받침에 맞춰 '은'·'는' 을 붙인다. */
function withTopicParticle(name: string): string {
    return `${name}${(name.charCodeAt(name.length - 1) - 0xac00) % 28 > 0 ? '은' : '는'}`;
}

/** 찾는 범위를 한 문장으로 말한다. 같은 값을 찾는 칸은 묶는다. */
export function searchScopeSentence(sources: readonly Pick<SearchSource, 'label' | 'field'>[]): string {
    const byField = new Map<string, string[]>();
    for (const { label, field } of [...sources, { label: '임직원', field: '성명' }, { label: '메뉴', field: '이름' }]) {
        byField.set(field, [...(byField.get(field) ?? []), label]);
    }
    const parts = [...byField].map(([field, labels]) => `${withTopicParticle(labels.join('·'))} ${field}에서`);
    return `${parts.join(', ')} 찾습니다.`;
}

/**
 * 통합 검색의 본문.
 *
 * 검색어는 서버(SearchResultsSlot)가 해석해 prop 으로 준다. 이 라우트는 정적 셸이 검색어 없이 미리 그려지므로, 렌더 도중 `useSearchParams()` 로
 * 검색어를 다시 만들면 서버 HTML 과 첫 렌더가 어긋난다(회귀 방어: `__tests__/SearchClient.hydration.test.tsx`).
 *
 * 칸마다 다른 API 를 따로 부른다. 하나가 실패하거나 늦어도 나머지를 먼저 보이고, 실패를 0건으로 말하지 않는다. 조회 키에 검색어와 사용자가 들어
 * 있어 늦게 온 답이 다른 검색어나 다른 계정의 결과를 덮지 않는다.
 */
export const SearchResultsContent = ({ query = '', queryError }: SearchResultsContentProps) => {
    const [selectedTab, setSelectedTab] = useState('all');
    const auth = useOptionalAuth();
    const user = auth?.user;
    // 권한을 확인하기 전에는 어떤 칸이 있을지 모른다 — 그동안 '결과 없음' 이라고 하지 않는다.
    const sourcesUnknown = auth?.loading === true && !user;
    const contributed = useSlotEntries(searchSources);
    const sources = useMemo(
        () => [...contributed, ...(isContributionVisible(user, WORK_SEARCH_SOURCE.visibleWhen) ? [WORK_SEARCH_SOURCE] : [])]
            .sort((left, right) => left.order - right.order),
        [contributed, user],
    );

    const keyword = query.trim();
    const shortQuery = keyword.length > 0 && keyword.length < MIN_REMOTE_QUERY_LENGTH;
    const remote = keyword.length >= MIN_REMOTE_QUERY_LENGTH;
    const owner = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}`;

    const sourceQueries = useQueries({
        queries: sources.map((source) => ({
            ...SEARCH_QUERY,
            queryKey: ['integrated-search', owner, source.id, keyword],
            queryFn: () => source.search(keyword),
            enabled: remote,
        })),
    });
    // 모든 인증 사용자가 부르므로 연락처·주소가 없는 최소정보 API 만 쓴다.
    const users = useQuery({
        ...SEARCH_QUERY,
        queryKey: ['integrated-search', owner, 'users', keyword],
        queryFn: () => userSearchService.searchAssignableUsers(keyword),
        enabled: remote,
    });
    const headMenus = useQuery({
        ...SEARCH_QUERY,
        queryKey: ['integrated-search', owner, 'menus'],
        queryFn: () => menuService.getHeadMenus(),
        enabled: keyword.length > 0,
    });
    const menus = useMemo(() => {
        const needle = keyword.toLocaleLowerCase();
        return [...walkMenuTree(headMenus.data ?? [])].flatMap(({ item, ancestors }) => {
            const path = resolveMenuInternalRoute(item);
            if (!path || !needle || !item.menuNm?.toLocaleLowerCase().includes(needle)) return [];
            // 라우트 게이트와 같은 판정으로 보인다 — 들어갈 수 없는 메뉴를 내면 누를 때마다 홈으로 되돌려진다. 권한을 아직 모르면 거르지 않는다.
            if (user?.authorizationVersion && !canOpenPage(user, path)) return [];
            return [{ name: item.menuNm, path, category: ancestors.map(menu => menu.menuNm).join(' > ') || '메뉴' }];
        });
    }, [headMenus.data, keyword, user]);

    const axes: SearchAxis[] = [
        ...sources.map((source, index) => {
            const result = sourceQueries[index]!;
            const hits = remote ? result.data?.hits ?? [] : [];
            return {
                id: source.id,
                label: source.label,
                heading: source.label,
                icon: source.icon,
                pending: remote && result.isPending,
                failed: remote && result.isError,
                retry: () => { void result.refetch(); },
                rows: hits.map((hit) => <HitCard key={hit.key} hit={hit} />),
                ...(result.data?.more ? { moreHref: source.listHref } : {}),
            };
        }),
        {
            id: 'users',
            label: '임직원',
            heading: '임직원',
            icon: UserIcon,
            pending: remote && users.isPending,
            failed: remote && users.isError,
            retry: () => { void users.refetch(); },
            rows: (remote ? users.data ?? [] : []).slice(0, MAX_USERS)
                .map((item, index) => <UserCard key={item.esntlId ?? `${item.userNm ?? 'user'}-${index}`} item={item} />),
            grid: true,
        },
        {
            id: 'menus',
            label: '메뉴 바로가기',
            heading: '바로가기',
            icon: Compass,
            pending: keyword.length > 0 && headMenus.isPending,
            failed: keyword.length > 0 && headMenus.isError,
            retry: () => { void headMenus.refetch(); },
            rows: menus.map((item) => <MenuCard key={item.path} {...item} />),
        },
    ];
    const activeTab = axes.some((axis) => axis.id === selectedTab) ? selectedTab : 'all';
    const showsAll = activeTab === 'all';
    const visibleAxes = showsAll ? axes : axes.filter((axis) => axis.id === activeTab);
    const failures = visibleAxes.filter((axis) => axis.failed);
    const pending = visibleAxes.some((axis) => axis.pending) || (showsAll && sourcesUnknown && remote);
    const empty = visibleAxes.every((axis) => axis.rows.length === 0);

    const tabs = [
        { id: 'all', label: '전체 결과', icon: <Layout size={16} aria-hidden="true" /> },
        ...axes.map(({ id, label, icon: Icon, failed, pending: waiting, rows }) => ({
            id,
            label: failed ? `${label} (조회 실패)` : label,
            count: failed || waiting ? undefined : rows.length,
            icon: <Icon size={16} aria-hidden="true" />,
        })),
    ];
    const openTab = (id: string) => {
        setSelectedTab(id);
        // 누른 단추가 사라지므로 포커스를 고른 탭으로 옮긴다.
        document.getElementById(standardTabId(TAB_PREFIX, id))?.focus();
    };

    return (
        <div className="space-y-4">
            <header className="min-w-0">
                <h1 className="text-xl font-bold tracking-tight text-foreground">통합 검색</h1>
                <p className="mt-1 text-[length:var(--font-size-body)] text-muted-foreground">{searchScopeSentence(sources)}</p>
            </header>

            {/*
                검색은 표준 GET 폼으로 제출한다. 사용자가 하이드레이션 전에 입력할 수 있는 화면이라 `router.push` 로 옮기면 첫 하이드레이션과
                겹친다. 폼은 JS 전에도 동작하고, 제출된 주소를 서버가 다시 그려 첫 HTML 과 클라이언트가 같은 검색어로 시작한다.
            */}
            <form action="/search" method="get" className="max-w-2xl">
                <div className="relative group/input">
                    <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within/input:text-primary" aria-hidden="true" />
                    <Input
                        name="q"
                        maxLength={SEARCH_URL_STATE.maxLength}
                        aria-label="통합검색어"
                        aria-invalid={Boolean(queryError) || undefined}
                        aria-describedby={queryError ? 'search-query-error' : undefined}
                        defaultValue={query}
                        placeholder="찾을 말을 두 글자 이상 입력하세요"
                        className="h-[var(--control-h)] rounded-md border border-input bg-card pl-9 pr-28 text-[length:var(--font-size-body)] placeholder:text-muted-foreground"
                    />
                    <Button
                        type="submit"
                        size="sm"
                        className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md text-[length:var(--font-size-body)]"
                    >
                        검색 실행
                    </Button>
                </div>
            </form>

            {queryError ? <p id="search-query-error" role="alert" className="text-[length:var(--font-size-body)] text-destructive-emphasis">{queryError}</p> : null}
            {shortQuery && !queryError ? (
                <p role="status" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-[length:var(--font-size-body)] text-foreground">
                    메뉴 말고는 {MIN_REMOTE_QUERY_LENGTH}자 이상 입력해야 찾습니다. 지금은 메뉴 이름만 찾았습니다.
                </p>
            ) : null}

            <div className="flex flex-col gap-4 md:flex-row">
                <aside className="w-full shrink-0 space-y-3 md:w-56">
                    {/* Ctrl+K 는 빠른 이동(GlobalCommandCenter)을 연다 — 안내의 이름은 머리글 입구·대화상자 이름(shell.quickNav·commandCenterDialogLabel)과 같게 둔다. */}
                    <div className="space-y-1 rounded-md border border-border bg-muted/30 p-4">
                        <h2 className="text-[length:var(--font-size-body)] font-bold text-foreground">도움말</h2>
                        <p className="text-[length:var(--font-size-body)] leading-relaxed text-muted-foreground">
                            <kbd className="mx-0.5 rounded border border-border bg-card px-1.5 py-0.5 text-xs">Ctrl + K</kbd>를 누르면 어디서든 빠른 이동을 열 수 있습니다.
                        </p>
                    </div>
                </aside>

                <div className="min-w-0 flex-1 space-y-4">
                    <StandardTabs
                        items={tabs}
                        activeTab={activeTab}
                        onChange={setSelectedTab}
                        label="검색 결과 구분"
                        idPrefix={TAB_PREFIX}
                        panelId={SEARCH_RESULTS_PANEL_ID}
                    />

                    {/* 탭이 거르는 것은 아래 오류와 결과 전체다 — 둘을 한 탭 패널로 묶는다(간격은 바깥과 같은 space-y-4). */}
                    <TabPanel id={SEARCH_RESULTS_PANEL_ID} aria-labelledby={standardTabId(TAB_PREFIX, activeTab)} aria-busy={pending || undefined} className="space-y-4">
                        {failures.map(({ id, label, retry }) => (
                            <div key={id} role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-4 py-3">
                                <p className="text-[length:var(--font-size-body)] font-bold text-foreground">{label} 검색 결과를 불러오지 못했습니다.</p>
                                <Button type="button" size="sm" variant="outline" onClick={retry}>{label} 다시 찾기</Button>
                            </div>
                        ))}

                        {queryError ? null : (
                            <div className="space-y-6">
                                {visibleAxes.filter((axis) => axis.rows.length > 0).map((axis) => (
                                    <ResultSection key={axis.id} axis={axis} preview={showsAll} onShowAll={() => openTab(axis.id)} />
                                ))}
                                {pending ? (
                                    <div className="space-y-3">
                                        {Array.from({ length: empty ? 4 : 1 }, (_, index) => (
                                            <div key={index} className="h-16 animate-pulse rounded-md bg-muted/40" />
                                        ))}
                                    </div>
                                ) : empty ? <EmptyResults failed={failures.length > 0} searched={keyword.length > 0} /> : null}
                            </div>
                        )}
                    </TabPanel>
                </div>
            </div>
        </div>
    );
};

function EmptyResults({ failed, searched }: { failed: boolean; searched: boolean }) {
    if (failed) {
        return (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <AlertTriangle size={20} className="text-warning" aria-hidden="true" />
                <p className="text-[length:var(--font-size-body)] text-muted-foreground">현재 표시할 수 있는 정상 응답 결과가 없습니다.</p>
            </div>
        );
    }
    if (!searched) {
        // 검색어 없이 들어온 화면은 결과 없음이 아니다 — 할 일만 알린다.
        return (
            <p className="py-12 text-center text-[length:var(--font-size-body)] text-muted-foreground">
                검색어를 입력하고 검색 실행을 눌러 주세요.
            </p>
        );
    }
    return (
        <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <div className="flex size-12 items-center justify-center rounded-md bg-muted/40">
                <Search size={20} className="text-muted-foreground/60" aria-hidden="true" />
            </div>
            <div className="space-y-1">
                <h3 className="text-base font-bold text-foreground">일치하는 결과가 없습니다.</h3>
                <p className="text-[length:var(--font-size-body)] text-muted-foreground">검색어를 다시 확인하거나 다른 키워드로 시도해 보세요.</p>
            </div>
        </div>
    );
}

function ResultSection({ axis, preview, onShowAll }: { axis: SearchAxis; preview: boolean; onShowAll: () => void }) {
    const { heading, rows, grid, label, moreHref } = axis;
    const shown = preview ? rows.slice(0, PREVIEW_ROWS) : rows;
    return (
        <section className="space-y-3">
            <div className="flex items-center gap-2">
                <h3 className="text-base font-bold tracking-tight text-foreground">{heading}</h3>
                <Badge variant="outline" className="rounded-md border-primary/20 font-bold text-primary">{rows.length}</Badge>
                <div className="h-px flex-1 bg-border" />
            </div>
            <div className={grid ? 'grid grid-cols-1 gap-2 md:grid-cols-2' : 'space-y-2'}>{shown}</div>
            {shown.length < rows.length ? (
                <Button type="button" size="sm" variant="ghost" onClick={onShowAll}>{label} {rows.length}건 모두 보기</Button>
            ) : !preview && moreHref ? (
                <p className="text-[length:var(--font-size-body)] text-muted-foreground">
                    여기서는 {rows.length}건까지만 보입니다.{' '}
                    <Link href={moreHref} className="font-semibold text-primary underline underline-offset-4">{label} 화면에서 더 찾기</Link>
                </p>
            ) : null}
        </section>
    );
}

function HitCard({ hit }: { hit: SearchHit }) {
    return (
        <Link href={hit.href} className="group block rounded-md border border-border bg-card p-4 transition-colors hover:border-primary/30 hover:bg-muted/30">
            <div className="flex min-w-0 items-center gap-2">
                {hit.badge ? (
                    <Badge variant="secondary" title={hit.badge.label} className="max-w-[12rem] shrink-0 rounded-md text-xs font-bold">
                        {/* 화면 낭독기는 링크 이름을 '게시판 {이름} {제목}…' 으로 읽는다. 사이 공백은 flex 안이라 보이지 않는다. */}
                        <span className="sr-only">{hit.badge.kind}</span>{' '}
                        <span className="truncate">{hit.badge.label}</span>
                    </Badge>
                ) : null}
                <h4 className="line-clamp-1 min-w-0 flex-1 text-[length:var(--font-size-body)] font-bold transition-colors group-hover:text-primary">{hit.title}</h4>
                <ArrowRight size={16} className="shrink-0 text-primary opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
            </div>
            {hit.excerpt ? <p className="mt-2 line-clamp-2 text-[length:var(--font-size-body)] text-foreground wrap-anywhere">{hit.excerpt}</p> : null}
            <p className="mt-2 flex flex-wrap gap-x-3 text-xs tabular-nums text-muted-foreground">
                {hit.facts.map((fact) => <span key={fact}>{fact}</span>)}
            </p>
        </Link>
    );
}

function UserCard({ item }: { item: UserSearchResult }) {
    return (
        <div className="flex items-center gap-3 rounded-md border border-border bg-card p-3 transition-colors hover:border-primary/30">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <UserIcon size={16} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
                <h4 className="flex min-w-0 items-center gap-1.5 text-[length:var(--font-size-body)] font-bold tracking-tight"><span className="truncate">{item.userNm}</span><AbsenceBadge absent={item.absent} /></h4>
                <p className="truncate text-[length:var(--font-size-body)] text-muted-foreground">{item.deptNm || '부서 정보 없음'}</p>
            </div>
            <Badge variant="secondary" className="shrink-0 rounded-md text-xs font-bold">직원</Badge>
        </div>
    );
}

function MenuCard({ name, path, category }: { name: string; path: string; category: string }) {
    return (
        <Link href={path} className="group flex items-center justify-between rounded-md border border-border bg-card p-3 transition-colors hover:border-primary/30 hover:bg-muted/30">
            <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-primary">
                    <Layout size={16} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                    <h4 className="truncate text-[length:var(--font-size-body)] font-bold">{name}</h4>
                    <span className="text-xs text-muted-foreground">{category} 모듈</span>
                </div>
            </div>
            <ChevronRight size={16} className="shrink-0 text-muted-foreground transition-colors group-hover:text-primary" aria-hidden="true" />
        </Link>
    );
}
