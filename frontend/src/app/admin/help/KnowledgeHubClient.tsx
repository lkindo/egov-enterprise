'use client';

import React, { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus,
  Library, BookOpen, MessageCircleQuestion,
  TrendingUp, History,
  User, Eye, Settings2, AlertTriangle, RefreshCcw, ChevronRight, List,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { knowledgeService, toKnowledgeActivities, type KnowledgeDto, type KnowledgeActivityItem } from '@/services/business/knowledge/knowledgeService';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import { boardMasterKeys } from '@/queries/board-master-query-options';
import {
  NOTICE_BOARD_ID,
} from '@/config/board-ids';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { canEditConfiguredBoard } from '@/lib/auth/board-edit-permissions';
import { QNA_STATUS_LABELS, isQnaSolved } from '@/lib/board/qna-status';
import type { BoardPost } from '@/types/business/board';
import { PinnedBadge } from '@/app/admin/community/boards/components/PostingStatusBadge';
import { PostStateBadges } from '@/app/admin/community/boards/select-board-list/components/BoardTemplates';
import { Button } from '@/components/ui/button';
import { PagePagination } from '@/components/common/PagePagination';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { visibleEntries, type HubTabViews } from '@/extensions/slots';
import { hubTabsKnowledge } from '@/extensions/generated-hub-tabs-knowledge';
import { userFacingErrorMessage } from '@/lib/safe-error-log';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { FilterToggle } from '@/app/components/patterns/filter-toggle';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { ResultSort } from '@/app/components/patterns/result-sort';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { Tab, TabList, TabPanel } from '@/app/components/ui/standard-tabs';
import { parseKnowledgeTab, type KnowledgeShellTab } from './knowledge-tabs';
import { KNOWLEDGE_SHELL_TAB_BOARDS } from './knowledge-tab-boards';
import { knowledgeKeys } from '@/queries/knowledge-keys';

/** 이 라우트가 URL 에 싣는 쿼리 키 전수(`tab`). `bbsId` 는 진입 전용이라 카테고리 변경 시 버린다. */
const HUB_PARAM_KEYS = ['tab'] as const;

// 탭 목록과 `?tab=` 해석은 knowledge-tabs.ts 에 있다(탭 목적지 계약이 메뉴·별칭과 대조한다).
/**
 * 탭 하나. 셸 고유 탭(위키·FAQ·Q&A)은 이 파일이 정하고, 다른 기능의 탭(커뮤니티)은 hub-tabs-knowledge 기여의 뷰에서 온다(허브 분해 H2).
 * 셸이 그 게시판(bbsId)의 글 목록을 그리고, 탭이 열렸을 때 기여의 머리 동작(Actions)을 더한다.
 */
type KnowledgeTab = { readonly id: string; readonly label: string } & HubTabViews['knowledge'];
// 첫 탭(위키)은 열 탭을 찾지 못했을 때의 기본 탭이라, 비지 않은 튜플로 적어 SHELL_TABS[0] 이 늘 있음을 타입에 드러낸다.
const SHELL_TABS: readonly [KnowledgeTab, ...KnowledgeTab[]] = [
  // 탭 → 게시판 대응은 게시판 운영 화면의 메뉴 연결 판정과 공유한다(knowledge-tab-boards.ts, ADR-0040 결정 8).
  { id: 'WIKI', label: '엔터프라이즈 위키', description: '기술 사양', icon: Library, bbsId: KNOWLEDGE_SHELL_TAB_BOARDS.WIKI },
  { id: 'FAQ', label: '자주 묻는 질문', description: '빠른 답변', icon: BookOpen, bbsId: KNOWLEDGE_SHELL_TAB_BOARDS.FAQ },
  { id: 'QNA', label: '질의응답', description: '질문과 답변', icon: MessageCircleQuestion, bbsId: KNOWLEDGE_SHELL_TAB_BOARDS.QNA },
];

/** 열린 탭의 머리 동작. 기여 뷰의 컴포넌트를 그대로 그린다. */
function ContributedActions({ view: { Actions } }: { view: HubTabViews['knowledge'] }) {
  return Actions ? <Actions /> : null;
}

const PAGE_SIZE = 20;
const KNOWLEDGE_LIST_DEFAULTS = { category: '', searchQuery: '', sortBy: 'latest', unsolvedOnly: 0, page: 1 };

/** 이용 화면 경로(게시판 전체 화면). 허브 탭 하나는 그 게시판의 제목 목록만 보인다. */
const BOARD_LIST_ROUTE = '/admin/community/boards/select-board-list';

/**
 * 허브 목록의 한 행. 서버 응답(BoardDto)은 비밀글 여부(scrtYn)도 싣는데 KnowledgeDto 가 그 이름을 적지 않아 여기서 더한다 — 값은
 * 서버가 준 그대로다.
 */
type KnowledgeRow = KnowledgeDto & Pick<BoardPost, 'scrtYn'>;

/** 메타 조회 실패는 화면 안(글쓰기 단추를 열지 않음·일반 설명)으로 드러난다 — 전역 실패 토스트를 띄우지 않는다. */
const QUIET = { suppressErrorToast: true } as const;

export default function KnowledgeHubClient({ defaultTab }: { defaultTab?: KnowledgeShellTab }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  // 리터럴 비교는 SYSTEM·ROLE_SYSTEM 을 빠뜨려 권한 있는 관리자에게 버튼이 사라지고 proxy 의 /admin 게이트와
  //   비대칭이 된다 — 다른 화면으로 가는 버튼은 라우트 게이트와 같은 판정(canOpenPage)을 쓴다.
  const canReadBoardMasters = canOpenPage(user, '/admin/community/boards/master');
  // [허브 분해 H2] 셸 고유 탭 뒤에 이 구성에서 보이는 기여 탭을 order 순으로 붙인다. 커뮤니티 관리 버튼·대화상자는 커뮤니티 기여의
  //   머리 동작이 소유한다(커뮤니티 탭에서, COMMUNITY_READ_ALL 보유자에게만).
  //   레지스트리는 지식 허브 전용이다(hub-tabs-knowledge, GAP-SLOT-001) — 다른 허브의 탭 뷰는 이 화면의 번들에 실리지 않는다.
  const contributedTabs = useMemo(() => visibleEntries(user, hubTabsKnowledge), [user]);
  const tabs: readonly KnowledgeTab[] = useMemo(
    () => [...SHELL_TABS, ...contributedTabs.map(({ id, label, view }) => ({ id, label, ...view }))],
    [contributedTabs],
  );
  const [listState, updateListState] = useSessionListState('knowledge-hub', KNOWLEDGE_LIST_DEFAULTS);
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const bbsId = searchParams.get('bbsId');

  const resolveCategory = (): string => {
    // `?bbsId=` 진입은 그 게시판을 보여 주는 탭을 연다(탭 값보다 먼저 본다). 이 구성에 그 탭이 없으면 탭 값으로 간다.
    const byBoard = tabs.find((tab) => tab.bbsId === bbsId);
    if (byBoard) return byBoard.id;

    // 메뉴(tb_menu_info)가 위키·FAQ·Q&A 를 모두 /admin/help/faq?tab=* 로 보내는데
    // 이 값을 읽지 않아 서로 다른 3개 메뉴가 전부 FAQ 화면으로 착지했다. 이 구성에 없는 기여 탭이면 기본 탭으로 간다.
    return parseKnowledgeTab(searchParams.get('tab'), contributedTabs.map((tab) => tab.id)) ?? defaultTab ?? 'WIKI';
  };

  // 카테고리는 URL 파생값이다. 상태를 따로 두면 공유·새로고침·뒤로가기에서 복원되지 않는다.
  const activeCategory = resolveCategory();
  const activeTab = tabs.find((tab) => tab.id === activeCategory) ?? SHELL_TABS[0];
  // 세션 조건은 같은 탭으로 복귀할 때만 복원하고, 다른 탭 진입·전환에서는 기본값으로 연다.
  const isStateForTab = listState.category === activeCategory;
  const searchQuery = isStateForTab ? listState.searchQuery : '';
  const sortBy: 'latest' | 'views' = isStateForTab && listState.sortBy === 'views' ? 'views' : 'latest';
  const unsolvedOnly = activeCategory === 'QNA' && isStateForTab && listState.unsolvedOnly === 1;
  const page = isStateForTab && Number.isSafeInteger(listState.page) && listState.page > 0 ? listState.page : 1;
  const qnaStatus = activeCategory === 'QNA' && unsolvedOnly ? 'OPEN' as const : undefined;

  const updateTabState = (patch: Partial<typeof KNOWLEDGE_LIST_DEFAULTS>) => {
    updateListState({
      category: activeCategory,
      searchQuery,
      sortBy,
      unsolvedOnly: unsolvedOnly ? 1 : 0,
      page,
      ...patch,
    });
  };
  const setSearchQuery = (nextQuery: string) => updateTabState({ searchQuery: nextQuery, page: 1 });
  const setSortBy = (nextSort: 'latest' | 'views') => updateTabState({ sortBy: nextSort, page: 1 });
  const toggleUnsolvedOnly = () => updateTabState({ unsolvedOnly: unsolvedOnly ? 0 : 1, page: 1 });
  const clearUnsolvedOnly = () => updateTabState({ unsolvedOnly: 0, page: 1 });
  const handleResetFilters = () => {
    setResetToken((token) => token + 1);
    updateTabState({ searchQuery: '', unsolvedOnly: 0, page: 1 });
  };
  const handleClearKeyword = () => {
    setResetToken((token) => token + 1);
    updateTabState({ searchQuery: '', page: 1 });
  };

  const selectCategory = (next: string) => {
    if (next === activeCategory && isStateForTab && !bbsId) return;
    setResetToken((token) => token + 1);
    updateListState({ category: next, searchQuery: '', sortBy: 'latest', unsolvedOnly: 0, page: 1 });
    const params = pickAllowedParams(searchParams, HUB_PARAM_KEYS);
    params.set('tab', next);
    // bbsId 로 진입했어도 카테고리를 바꾸면 버린다 — tab 이 우선 해석되지만 둘이 함께 남으면 링크가 혼란스럽다.
    //   allowlist 에 bbsId 가 없으므로 재조립 단계에서 이미 빠진다(종전 delete 와 같은 결과).
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  /*
   * 종전 폴백 KNOWLEDGE_FALLBACK_BOARD_ID('BBSMSTR_NNNNNNNNNNNN')는 Flyway 시드에도
   * sql/seed_knowledge_boards.sql 에도 없다(전량 grep 실측 — 등장처가 테스트 목뿐이다).
   * DEFAULT/NOTICE 라는 주석의 의도대로 실재하는 공지 게시판을 쓴다.
   */
  const currentBbsId = activeTab.bbsId ?? NOTICE_BOARD_ID;

  /*
    [ADR-0043 NAV-03·UX-10] 열린 탭 게시판의 사용자용 메타. 글쓰기는 BOARD_CREATE ∧ canEditConfiguredBoard ∧ 사용 중일 때만 연다
    (메타 미수신 시 닫힘). 같은 메타의 게시판 이름으로 실제 연결 게시판(NAV-01 A안)을 알린다.
  */
  const {
    data: boardMeta,
    isPending: isBoardMetaPending,
    isLoading: isBoardMetaLoading,
  } = useQuery({
    // 키는 이용 목록·상세·작성 화면의 메타(boardMasterQueryOptions.meta)와 같다 — 설정 저장 뒤 invalidateBoardCaches 가 함께 다시 읽는다.
    queryKey: boardMasterKeys.meta(currentBbsId),
    queryFn: () => boardUserService.getBoardMeta(currentBbsId, QUIET),
    enabled: currentBbsId.length > 0,
  });
  const canWriteHere = canPermission(user, 'BOARD_CREATE')
    && canEditConfiguredBoard(user, boardMeta)
    && boardMeta?.inUse !== false;
  const boardName = boardMeta?.bbsTtl?.trim() || null;
  // 이름이 이미 '게시판' 으로 끝나면(업무게시판·Q&A 게시판) 덧붙이지 않는다.
  const boardLabel = boardName && (boardName.endsWith('게시판') ? boardName : `${boardName} 게시판`);
  const canOpenBoardList = boardName !== null && canOpenPage(user, BOARD_LIST_ROUTE);

  /*
    WIKI·FAQ 전용 관리자 제한은 두지 않는다 — 서버에 그런 역할 제한이 없고 선택지도 사용 중·열람 가능 게시판으로
    거른다(ADR-0040 결정 11). 클라이언트 차단만으로는 집행력이 없고 커뮤니티 탭은 일반 사용자 착지 화면이다
    (서버 ACL 도입 시 authorization-claim-honesty 계약이 재판정을 요구).
  */

  // --- Data Fetching ---
  const keyForPage = (next: number) => [...knowledgeKeys.articlesRoot, activeCategory, searchQuery, sortBy, next, qnaStatus ?? 'ALL'] as const;
  const changePage = (next: number) => updateTabState({ page: next });
  const articles = useQuery({
    queryKey: keyForPage(page),
    queryFn: () => knowledgeService.getArticles({
      bbsId: currentBbsId,
      category: activeCategory,
      page,
      size: PAGE_SIZE,
      orderBy: sortBy === 'views' ? 'views' : 'date',
      searchCnd: searchQuery ? '0' : undefined,
      searchWrd: searchQuery || undefined,
      qnaStatus,
    }),
    // 쪽·검색어·정렬을 바꾸는 동안은 이전 목록을 두되, 다른 분류(다른 게시판)의 문서를 이 분류의 것처럼 보이지 않게 한다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[knowledgeKeys.articlesRoot.length] === activeCategory ? keepCachedPreviousPageData(queryClient, previous, previousQuery) : undefined,
  });

  const {
    data: articlesData,
    isPending: articlesPending,
    isFetching,
    isPlaceholderData: isArticlesPlaceholderData,
    isError: isArticlesError,
    error: articlesError,
    refetch: refetchArticles,
  } = articles;
  const recovering = useQueryPageClamp({ query: articles, page, size: PAGE_SIZE, keyForPage, onPageChange: changePage });

  // 인기 문서·통계는 보조 패널이다. 실패는 패널 안('인기 문서를 불러오지 못했습니다'·'조회 실패')이 알리고 그 자리의 '다시 시도'가
  //   그 조회만 다시 부른다 — 첫 조회의 5xx 로 주 목록까지 오류 경계로 바꾸지 않는다.
  const { data: hotData, isError: isHotError, isPending: isHotPending, refetch: refetchHot } = useQuery({
    queryKey: [...knowledgeKeys.hotRoot, activeCategory],
    queryFn: () => knowledgeService.getHotArticles(currentBbsId),
    throwOnError: false,
  });

  // 사용 안 함 게시판의 이용 현황은 서버가 운영자에게도 주지 않는다(404). 메타로 그 사실을 알면 조회를 시작하지 않고 패널이 이유를 말한다 —
  //   '조회 실패'와 늘 실패하는 '다시 시도'를 보이지 않는다. 메타를 받는 동안에는 기다리고, 메타를 받지 못했으면 종전대로 조회한다.
  // 이용 현황은 기본으로 닫힌 패널이고 서버는 조회마다 게시판 전체를 집계한다 — 패널을 연 뒤에만 부른다(탭을 바꿀 때마다 다시 부르지 않게).
  const [statsOpen, setStatsOpen] = useState(false);
  const statsUnavailable = boardMeta?.inUse === false;
  const { data: statsData, isError: isStatsError, isLoading: isStatsQueryLoading, refetch: refetchStats } = useQuery({
    queryKey: [...knowledgeKeys.statsRoot, activeCategory],
    queryFn: () => knowledgeService.getStats(currentBbsId),
    enabled: statsOpen && !isBoardMetaLoading && !statsUnavailable,
    throwOnError: false,
  });
  const isStatsLoading = isStatsQueryLoading || isBoardMetaLoading;

  // 최근 활동은 기본 목록(최신순 1쪽) 조회 키를 공유해 중복 요청을 피하며,
  //   상단 고정 글이 맨 위에 오므로 서버 판정 pinned 표지로 구분한다(ADR-0043).
  const { data: activityData, isError: isActivityError, isPending: isActivityPending } = useQuery({
    queryKey: [...knowledgeKeys.articlesRoot, activeCategory, '', 'latest', 1, 'ALL'],
    queryFn: () => knowledgeService.getArticles({
      bbsId: currentBbsId,
      category: activeCategory,
      page: 1,
      size: PAGE_SIZE,
      orderBy: 'date',
      searchCnd: undefined,
      searchWrd: undefined,
    }),
    // 이 키는 분류로만 바뀐다 — 분류를 옮기면 이전 분류의 활동을 남기지 않는다.
    placeholderData: undefined,
    // 변환은 항목 하나에 활동 하나를 내므로, 그 결과를 펼쳐 고정 표지를 붙인다(종전 `[0]` 과 같은 결과).
    select: (res) => (res.list ?? []).flatMap((item) => toKnowledgeActivities([item]).map((activity) => ({
      ...activity,
      pinned: item.pinned === true,
      pinnedEndYmd: item.upendFixEndYmd ?? null,
    }))),
  });

  const displayItems: KnowledgeRow[] = articlesData?.list || [];
  const hasActiveFilter = searchQuery !== '' || (activeCategory === 'QNA' && unsolvedOnly);
  const showRecovery = !articlesPending && !recovering && !isArticlesPlaceholderData && !isArticlesError
    && articlesData !== undefined && displayItems.length === 0 && hasActiveFilter;
  const activeFilters: ActiveFilterChip[] = [
    ...(searchQuery
      ? [{ id: 'keyword', label: `제목: ${searchQuery}`, onClear: handleClearKeyword }]
      : []),
    ...(activeCategory === 'QNA' && unsolvedOnly
      ? [{ id: 'unsolved', label: '상태: 미해결만', onClear: clearUnsolvedOnly }]
      : []),
  ];

  const hotItems: KnowledgeDto[] = hotData?.list || [];
  const isSearching = isFetching;

  const openArticle = React.useCallback((item: KnowledgeDto) => {
    router.push(`/admin/community/boards/detail?bbsId=${item.bbsId || currentBbsId}&pstSn=${item.pstSn}`);
  }, [router, currentBbsId]);

  /*
   * 열 구성. Q&A 에만 상태 열이 붙는다 — 다른 카테고리에는 저장할 상태 컬럼 자체가 없어
   * 열을 만들면 빈 칸이 '상태 없음' 이 아니라 '상태 모름' 으로 읽힌다(StatusBadge 주석 참조).
   */
  const columns: Column<KnowledgeRow>[] = [
    {
      header: '제목',
      className: 'w-full max-w-0',
      // [ADR-0043 UX-02·03·14] 비밀글·상단 고정·예약·게시 종료 표지를 잘리는 제목 밖에 두고 서버 값만 읽는다.
      accessor: (item: KnowledgeRow) => (
        <div className="flex min-w-0 items-center">
          <button
            type="button"
            onClick={() => openArticle(item)}
            aria-label={`${item.pstTtl} 상세 보기`}
            className="block min-w-0 truncate text-left font-medium text-foreground hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {item.pstTtl}
          </button>
          <PostStateBadges item={item} />
        </div>
      ),
    },
    ...(activeCategory === 'QNA'
      ? ([{
        header: '상태',
        className: 'whitespace-nowrap',
        accessor: (item: KnowledgeDto) => <StatusBadge status={item.qnaSttsCd} type={activeCategory} />,
      }] satisfies Column<KnowledgeDto>[])
      : ([] satisfies Column<KnowledgeDto>[])),
    {
      header: '작성자',
      className: 'whitespace-nowrap',
      accessor: (item: KnowledgeDto) => (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <User size={12} aria-hidden="true" />
          <span className="max-w-[10rem] truncate">{item.userNm || '-'}</span>
        </span>
      ),
    },
    {
      header: '등록일',
      className: 'whitespace-nowrap tabular-nums text-muted-foreground',
      // 서버가 싣는 작성 일시(crtDt)의 날짜 부분이다.
      accessor: (item: KnowledgeDto) => item.crtDt?.slice(0, 10) || '-',
    },
    {
      header: '조회수',
      className: 'whitespace-nowrap text-right tabular-nums',
      accessor: (item: KnowledgeDto) => (item.inqCnt || 0).toLocaleString(),
    },
  ];

  return (
    <>
      <WorkListPage
        title={activeTab.label}
        // [ADR-0043 NAV-01 A안] 탭 이름과 실제 게시판 이름이 다를 수 있어 메타로 확인된 게시판 이름을 함께 말한다(메타를 받지 못하면 종전 설명 유지).
        description={boardLabel
          ? `${boardLabel}의 글을 보여 줍니다. 제목으로 검색할 수 있습니다.`
          : '문서를 검색하고 필요한 내용을 확인하세요.'}
        filterStateKey="knowledge-hub"
        activeFilters={activeFilters}
        // 조회 실패 시에는 총계를 말하지 않는다 — '총 0건' 은 "없다" 라는 사실 주장이 된다.
        totalCount={isArticlesError ? undefined : articlesData?.total}
        actions={
          <>
            {canReadBoardMasters && <Button variant="outline" size="sm" onClick={() => router.push('/admin/community/boards/master')}><Settings2 size={16} aria-hidden="true" /> 게시판 관리</Button>}
            {/* 기여 탭이 열렸으면 그 기여의 머리 동작(커뮤니티: 목록·가입, 관리)을 둔다. 탭을 바꾸면 다시 마운트된다. */}
            <ContributedActions key={activeTab.id} view={activeTab} />
            {/* [ADR-0043 NAV-01 A안] 허브 탭은 제목 목록만 보인다 — 게시판 화면 유형(갤러리·캘린더 등)과 기간·작성자 검색은 전체 화면에 있다. */}
            {canOpenBoardList && (
              <Button asChild variant="outline" size="sm">
                <Link href={`${BOARD_LIST_ROUTE}?bbsId=${currentBbsId}`}>
                  <List size={16} aria-hidden="true" /> 이 게시판 전체 화면으로 보기
                </Link>
              </Button>
            )}
            {canWriteHere && (
              <Button asChild size="sm">
                <Link href={`/admin/community/boards/insert-board-article?bbsId=${currentBbsId}`}>
                  <Plus size={16} aria-hidden="true" /> 글쓰기
                </Link>
              </Button>
            )}
          </>
        }
        navigation={
          <TabList aria-label="지식 카테고리" className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {/* 건수는 집계 API 가 없어 표기하지 않는다(종전 142/28/567/12 는 하드코딩이었다). */}
            {tabs.map((tab) => (
              <CategoryTab key={tab.id} id={knowledgeTabId(tab.id)} title={tab.id === 'WIKI' ? '위키' : tab.label} desc={tab.description} icon={tab.icon} active={activeCategory === tab.id} onClick={() => selectCategory(tab.id)} />
            ))}
          </TabList>
        }
        filter={
          <KeywordFilter
            label="지식 검색어"
            searchHint="제목"
            placeholder="제목 검색..."
            value={searchQuery}
            resetToken={resetToken}
            inputRef={searchInputRef}
            clearable
            resetOnEscape
            showDraftNotice
            onSearch={setSearchQuery}
            onReset={handleResetFilters}
          >
            {activeCategory === 'QNA' && (
              <FilterToggle ariaRole="button" label="미해결만" checked={unsolvedOnly} onCheckedChange={toggleUnsolvedOnly} />
            )}
          </KeywordFilter>
        }
        toolbarActions={
          <div className="flex flex-wrap items-center gap-2">
            <span role="status" className="text-[length:var(--font-size-body)] text-muted-foreground empty:sr-only">
              {isArticlesError ? '조회 실패' : isSearching ? '검색 중…' : ''}
            </span>
            <ResultSort
              label="문서 정렬"
              value={sortBy}
              options={[
                { value: 'latest', label: '최신순' },
                { value: 'views', label: '조회수순' },
              ]}
              onChange={setSortBy}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:size-[var(--control-h-sm)]"
              aria-label="지식 문서 목록 새로고침"
              onClick={() => void refetchArticles()}
            >
              <RefreshCcw size={14} aria-hidden="true" />
              <span className="max-sm:sr-only">새로고침</span>
            </Button>
          </div>
        }
      >
        <TabPanel id={KNOWLEDGE_PANEL_ID} aria-labelledby={knowledgeTabId(activeTab.id)} className="space-y-3">
          {/*
            [ADR-0043 UX-10·NAV-11] FAQ 탭에서 글을 쓸 수 없는 사람에게 질문할 곳(질의응답 탭·1:1 문의)을 알린다.
            허브 URL 은 tab 하나만 싣는다(HUB_PARAM_KEYS).
          */}
          {activeCategory === 'FAQ' && !isBoardMetaPending && !canWriteHere && (
            <p role="note" className="rounded-md border border-border bg-muted/40 px-[var(--filter-pad)] py-2 text-[length:var(--font-size-body)] text-muted-foreground">
              질문은{' '}
              <button type="button" onClick={() => selectCategory('QNA')} className="font-medium text-primary underline underline-offset-2 hover:text-primary/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                질의응답 탭
              </button>
              에 남겨 주세요.
              {/* reusable-base:help:start */}
              {' '}나만 볼 문의는{' '}
              <Link href="/help" className="font-medium text-primary underline underline-offset-2 hover:text-primary/80">도움말 1:1 문의</Link>
              를 이용하세요.
              {/* reusable-base:help:end */}
            </p>
          )}
          {activeCategory === 'QNA' && (
            <p role="note" className="rounded-md border border-border bg-muted/40 px-[var(--filter-pad)] py-2 text-[length:var(--font-size-body)] text-muted-foreground empty:hidden">
              {/* 공개 범위는 게시판의 비밀글 정책(서버 값)으로만 말한다 — 정책을 모르면 말하지 않는다. */}
              {boardMeta?.prvtPstPlcyCd === 'NONE' ? '이 탭에 쓴 질문은 로그인한 모든 사용자가 볼 수 있습니다. ' : null}
              {/* reusable-base:help:start */}
              나만 볼 문의는{' '}
              <Link href="/help" className="font-medium text-primary underline underline-offset-2 hover:text-primary/80">도움말 1:1 문의</Link>
              를 이용하세요.
              {/* reusable-base:help:end */}
            </p>
          )}
          {isArticlesError ? (
            // 조회 실패를 '데이터 없음'으로 위장하지 않는다.
            <div role="alert" className="flex flex-col items-center justify-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-8">
              <AlertTriangle size={24} className="text-destructive-emphasis" aria-hidden="true" />
              <p className="text-[length:var(--font-size-body)] font-semibold text-foreground">지식 목록을 불러오지 못했습니다.</p>
              {/* axios 전송 오류 원문은 보이지 않는다 — 서버가 준 문장이나, axios 오류가 아닌 오류의 문장만 덧붙인다. */}
              {userFacingErrorMessage(articlesError) ? (
                <p className="text-xs text-muted-foreground">{userFacingErrorMessage(articlesError)}</p>
              ) : null}
              <Button variant="outline" size="sm" className="gap-2" onClick={() => void refetchArticles()}>
                <RefreshCcw size={14} aria-hidden="true" /> 다시 시도
              </Button>
            </div>
          ) : (
            <>
              <StandardDataTable<KnowledgeDto>
                columns={columns}
                data={displayItems}
                keyField="pstSn"
                loading={articlesPending || recovering}
                refreshing={isArticlesPlaceholderData && isFetching}
                accessibleLabel={`${activeTab.label} 문서 목록`}
                emptyMessage={emptyResultMessage(
                  searchQuery,
                  activeCategory === 'QNA' && unsolvedOnly ? '미해결 질문이 없습니다.' : '등록된 지식 문서가 없습니다.',
                )}
              />
              {showRecovery && (
                <EmptyRecoveryBar
                  className="mt-3"
                  focusTargetRef={searchInputRef}
                  onResetAll={handleResetFilters}
                  actions={[
                    ...(activeCategory === 'QNA' && unsolvedOnly
                      ? [{ id: 'all-qna', label: '해결된 글 포함해서 보기', onClick: clearUnsolvedOnly }]
                      : []),
                    ...(searchQuery
                      ? [{ id: 'clear-keyword', label: '검색어 없이 찾기', onClick: handleClearKeyword }]
                      : []),
                  ]}
                />
              )}
              <PagePagination total={articlesData?.total ?? 0} page={page} size={PAGE_SIZE} onPageChange={changePage} />
            </>
          )}
        </TabPanel>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <AsideSection title="인기 문서" description="조회수가 높은 문서" icon={TrendingUp}>
            {isHotError ? (
              <div className="flex flex-col items-center gap-2 py-6">
                <p role="alert" className="text-center text-[length:var(--font-size-body)] text-destructive-emphasis">인기 문서를 불러오지 못했습니다.</p>
                <Button type="button" size="sm" variant="outline" onClick={() => void refetchHot()}>
                  다시 시도
                </Button>
              </div>
            ) : isHotPending ? (
              // 첫 응답 전(오프라인 멈춤 포함)에는 문서가 없다고 단정하지 않는다.
              <p role="status" className="py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">인기 문서를 불러오는 중입니다.</p>
            ) : hotItems.length === 0 ? (
              <p className="py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">표시할 문서가 없습니다.</p>
            ) : (
              <ul className="divide-y divide-border">
                {hotItems.map((item, idx) => (
                  <li key={item.pstSn}>
                    {/* 이름은 aria-label 이 아니라 내용(순위·제목·조회수)에서 나온다. aria-label 로 덮으면 보이는 순위·조회수가 이름에
                        없고(axe 4.14 label-content-name-mismatch, WCAG 2.5.3), span 사이의 공백(flex 안이라 그려지지 않는다)이 없으면
                        보이는 글자가 한 낱말로 붙는다. 화면 밖 글자는 숫자의 뜻을 말한다. */}
                    <button
                      type="button"
                      onClick={() => openArticle(item)}
                      className="group flex w-full items-center gap-3 px-1 py-1.5 text-left hover:bg-muted"
                    >
                      <span data-testid="hot-article-rank" className="w-5 shrink-0 text-right text-[length:var(--font-size-body)] font-semibold tabular-nums text-muted-foreground">{idx + 1}</span>
                      <span className="sr-only">위</span>{' '}
                      <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-foreground group-hover:text-primary">{item.pstTtl}</span>{' '}
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
                        <Eye size={12} aria-hidden="true" /><span className="sr-only">조회 </span>{(item.inqCnt || 0).toLocaleString()}
                      </span>
                      <span className="sr-only">, 상세 보기</span>
                      <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </AsideSection>

          <AsideSection title="최근 활동" description="상단 고정 글을 먼저, 그다음 최근 등록 순" icon={History}>
            {isActivityError ? (
              <p role={isArticlesError ? undefined : 'alert'} className="py-6 text-center text-[length:var(--font-size-body)] text-destructive-emphasis">{/* 최근 활동은 기본 목록과 같은 조회라, 목록이 이미 실패를 알렸으면 같은 실패를 한 번 더 알리지 않는다. */}최근 활동을 불러오지 못했습니다.</p>
            ) : isActivityPending ? (
              <p role="status" className="py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">최근 활동을 불러오는 중입니다.</p>
            ) : (activityData || []).length === 0 ? (
              <p className="py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">표시할 활동이 없습니다.</p>
            ) : (
              <ul className="divide-y divide-border">
                {(activityData || []).slice(0, 5).map((activity: KnowledgeActivityItem & { pinned: boolean; pinnedEndYmd: string | null }) => (
                  <li key={activity.id} className="px-1 py-1.5">
                    <div className="flex min-w-0 items-center">
                      <p className="min-w-0 truncate text-[length:var(--font-size-body)] text-foreground">{activity.title}</p>
                      <PinnedBadge pinned={activity.pinned} endYmd={activity.pinnedEndYmd} />
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="truncate">{activity.user}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{activity.time}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </AsideSection>
        </div>

        <details className="rounded-md border border-border bg-card" onToggle={(event) => setStatsOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer px-[var(--filter-pad)] py-2 text-[length:var(--font-size-body)] font-semibold">게시판 이용 현황</summary>
          {statsUnavailable ? (
            <p className="border-t border-border p-[var(--filter-pad)] text-[length:var(--font-size-body)] text-muted-foreground">
              사용 안 함 게시판은 이용 현황을 제공하지 않습니다.
            </p>
          ) : (
          <>
          {/* 백엔드 /boards/{bbsId}/stats 실측값만 표기한다.
   종전의 '+12% Critical' 류 증감 배지는 산출 근거가 없어 제거했다. */}
          <div className="grid grid-cols-1 gap-2 border-t border-border p-[var(--filter-pad)] sm:grid-cols-3">
            {/* 임의 가산식 점수 대신 실제 집계 값(게시글 수 등)을 표시한다. */}
            <StatsCard
              label="게시글 수"
              value={statsCardValue(statsData?.totalArticles, isStatsError, isStatsLoading)}
              desc="이 게시판에 등록된 글"
            />
            <StatsCard
              label="누적 조회수"
              value={statsCardValue(statsData?.totalViews, isStatsError, isStatsLoading)}
              desc="이 게시판의 전체 조회수"
            />
            <StatsCard
              label="최다 기여자"
              value={isStatsError ? '조회 실패' : isStatsLoading ? '불러오는 중…' : (statsData?.topContributor || '-')}
              desc="게시글 등록이 가장 많은 사용자"
            />
          </div>
          {isStatsError ? (
            <div className="flex justify-end border-t border-border px-[var(--filter-pad)] py-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void refetchStats()}>
                다시 시도
              </Button>
            </div>
          ) : null}
          </>
          )}
        </details>
      </WorkListPage>

    </>
  );
}

/**
 * 게시판 이용 현황 수치 칸 — 조회 중이거나 값을 읽을 수 없을 때 0 으로 위장하지 않는다.
 */
function statsCardValue(value: number | null | undefined, isError: boolean, isLoading: boolean): string {
  if (isError) return '조회 실패';
  if (isLoading) return '불러오는 중…';
  return typeof value === 'number' ? value.toLocaleString() : '-';
}

function StatsCard({ label, value, desc }: { label: string, value: string, desc: string }) {
  return (
    <div data-testid="board-stat-card" className="rounded-md border border-border bg-muted/40 px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      {/* 통계 수치는 제목이 아니다. */}
      <p className="text-lg font-semibold tabular-nums text-foreground">{value}</p>
      <p className="text-xs text-muted-foreground">{desc}</p>
    </div>
  );
}

/**
 * 문서 상태 배지 — 실제 상태 컬럼(`qnaSttsCd`)이 있는 Q&A 에만 SSOT `isQnaSolved` 로 붙인다.
 * 위키·FAQ·커뮤니티는 별도 상태 컬럼이 없으므로 없는 상태를 지어내지 않는다.
 */
function StatusBadge({ status, type }: { status?: string, type: string }) {
  if (type !== 'QNA') return null;

  const isSolved = isQnaSolved(status);
  return (
    <span className={cn(
      "inline-flex items-center rounded border px-1.5 py-0.5 text-xs",
      isSolved ? "border-success/40 bg-success/15 text-foreground" : "border-warning/40 bg-warning/15 text-foreground"
    )}>
      {isSolved ? QNA_STATUS_LABELS.SOLVED : QNA_STATUS_LABELS.OPEN}
    </span>
  );
}

/** 탭이 고르는 목록 패널(하나)과 탭 id. */
const KNOWLEDGE_PANEL_ID = 'knowledge-stream-panel';
const knowledgeTabId = (tabId: string) => `knowledge-tab-${tabId}`;

function CategoryTab({ id, title, desc, icon: Icon, active, onClick }: {
  id: string;
  title: string;
  desc: string;
  icon: React.ElementType;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <Tab
      id={id}
      selected={active}
      aria-controls={KNOWLEDGE_PANEL_ID}
      onClick={onClick}
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-md border px-3 py-2 text-left transition-colors",
        // 설명을 함께 싣는 탭이라 분절형으로 줄이지 않는다 — 고른 표현(틴트·굵기)과 호버 면만 분절형과 같은 어휘를 쓴다.
        active
          ? "border-primary bg-primary/10"
          : "border-border bg-card hover:bg-muted"
      )}
    >
      <Icon size={16} aria-hidden="true" className={cn("shrink-0", active ? "text-primary" : "text-muted-foreground")} />
      <span className="min-w-0">
        {/* 탭 이름이지 절 제목이 아니다. 탭 안의 h3 는 h1 뒤 단계를 건너뛰어 heading-order 위반이었다(axe). */}
        <span className={cn("block truncate text-[length:var(--font-size-body)] text-foreground", active ? "font-bold" : "font-medium")}>{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{desc}</span>
      </span>
    </Tab>
  );
}

function AsideSection({ title, description, icon: Icon, children }: {
  title: string;
  description: string;
  icon: React.ElementType;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-md border border-border bg-card p-3">
      <div className="mb-2 flex items-center gap-2 border-b border-border pb-2">
        <Icon size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          {/* 화면 h1 바로 아래 절이다 — 제목 계층은 h1 → 절(h2) → 문서 제목(h3). */}
          <h2 className="truncate text-[length:var(--font-size-body)] font-semibold text-foreground">{title}</h2>
          <p className="truncate text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}
