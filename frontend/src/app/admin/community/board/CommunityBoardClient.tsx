'use client';

import { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Eye,
  ChevronRight, MessageSquare,
  User, Layers, AlertTriangle, RefreshCcw
} from 'lucide-react';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import { BoardPost } from '@/types/business/board';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { PageHeader } from '@/app/components/layout/page-header';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { FilterToggle } from '@/app/components/patterns/filter-toggle';
import { ResultSort } from '@/app/components/patterns/result-sort';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { PostStateBadges } from '@/app/admin/community/boards/select-board-list/components/BoardTemplates';
import { HubListSkeleton } from '@/components/ui/hub/HubSkeleton';
import { PagePagination } from '@/components/common/PagePagination';
import { NOTICE_BOARD_ID } from '@/config/board-ids';
import { useBoardOptions } from '@/hooks/api/use-board-options';
import { normalizeRouteKey } from '@/lib/navigation/url-state-values';
import { usePageClamp } from '@/lib/hooks/use-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { communityKeys } from '@/queries/community-keys';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';

const DEFAULT_BBS_ID = NOTICE_BOARD_ID; // 공지사항 기본값
const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
const COMMUNITY_BOARD_DEFAULTS = {
  bbsId: '',
  searchWrd: '',
  searchCnd: '0',
  orderBy: 'date',
  pinned: 'all',
  page: 1,
  size: 10,
};
const SEARCH_CONDITION_OPTIONS = [
  { value: '0', label: '제목' },
  { value: '1', label: '내용' },
  { value: '2', label: '작성자' },
] as const;
const SORT_OPTIONS = [
  { value: 'date', label: '최신순' },
  { value: 'views', label: '조회수순' },
  { value: 'comments', label: '댓글순' },
] as const;

type CommunityOrderBy = 'date' | 'views' | 'comments';

function CommunityBoardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canCreatePost = canPermission(user, 'BOARD_CREATE');
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [listState, updateListState] = useSessionListState('community-board-all', COMMUNITY_BOARD_DEFAULTS);
  const [resetToken, setResetToken] = useState(0);
  // 주소의 게시판 ID 는 형식이 맞을 때만 쓰고, 다시 실을 때는 인코딩한다(URL 상태 소급 확인).
  const urlBbsId = normalizeRouteKey(searchParams.get('bbsId'));
  const sessionBbsId = normalizeRouteKey(listState.bbsId);
  const [selectedBbsId, setSelectedBbsId] = useState<string | null>(urlBbsId);
  const [prevUrlBbsId, setPrevUrlBbsId] = useState<string | null>(urlBbsId);
  const [resettingUrlBoardPage, setResettingUrlBoardPage] = useState(false);
  if (urlBbsId !== prevUrlBbsId) {
    setPrevUrlBbsId(urlBbsId);
    setSelectedBbsId(urlBbsId);
    if (listState.page !== 1) setResettingUrlBoardPage(true);
  }
  if (resettingUrlBoardPage && listState.page === 1) {
    setResettingUrlBoardPage(false);
  }
  useEffect(() => {
    if (!resettingUrlBoardPage) return;
    updateListState({ page: 1 });
  }, [resettingUrlBoardPage, updateListState]);
  const bbsId = selectedBbsId ?? sessionBbsId ?? DEFAULT_BBS_ID;
  // 선택지는 서버의 사용자 선택지 API 에서 채운다(ADR-0040 결정 11 — 사용 중이고 내가 열 수 있는 게시판만).
  const {
    options: boardOptions,
    isLoading: boardOptionsLoading,
    error: boardOptionsError,
    refetch: refetchBoardOptions,
  } = useBoardOptions();
  const page = resettingUrlBoardPage ? 1 : (Number.isSafeInteger(listState.page) && listState.page > 0 ? listState.page : 1);
  const setPage = (next: number) => {
    setResettingUrlBoardPage(false);
    updateListState({ page: next });
  };

  const searchWrd = listState.searchWrd;
  const searchCnd = listState.searchCnd === '1' || listState.searchCnd === '2' ? listState.searchCnd : '0';
  const [draftSearchCnd, setDraftSearchCnd] = useState(searchCnd);
  const [prevAppliedSearchCnd, setPrevAppliedSearchCnd] = useState(searchCnd);
  if (searchCnd !== prevAppliedSearchCnd) {
    setPrevAppliedSearchCnd(searchCnd);
    setDraftSearchCnd(searchCnd);
  }
  const orderBy: CommunityOrderBy = listState.orderBy === 'views' || listState.orderBy === 'comments' ? listState.orderBy : 'date';
  const pinnedOnly = listState.pinned === 'pinned';
  const pageSize = PAGE_SIZE_OPTIONS.includes(listState.size as (typeof PAGE_SIZE_OPTIONS)[number]) ? listState.size : 10;

  const searchLabel = draftSearchCnd === '1' ? '내용' : draftSearchCnd === '2' ? '작성자' : '제목';
  const searchPlaceholder = draftSearchCnd === '1'
    ? '내용으로 게시글 검색'
    : draftSearchCnd === '2'
      ? '작성자로 게시글 검색'
      : '제목으로 게시글 검색';

  // 조회 시점은 `조회` 또는 Enter 다(카탈로그 G2).
  const { data: boardData, isPending: boardPending, isError, error, refetch, isFetching } = useQuery({
    queryKey: [...communityKeys.boardPostsRoot, bbsId, searchWrd, searchCnd, orderBy, pinnedOnly, page, pageSize],
    queryFn: () => boardUserService.getPosts(bbsId, {
      page,
      size: pageSize,
      searchWrd,
      searchCnd,
      orderBy,
      ...(pinnedOnly ? { pinned: true } : {}),
    }),
    // 같은 게시판·같은 조회 조건의 쪽 이동에서만 이전 목록을 유지한다.
    placeholderData: (previous, previousQuery) => {
      const rootLen = communityKeys.boardPostsRoot.length;
      return previousQuery?.queryKey[rootLen] === bbsId
        && previousQuery?.queryKey[rootLen + 1] === searchWrd
        && previousQuery?.queryKey[rootLen + 2] === searchCnd
        && previousQuery?.queryKey[rootLen + 3] === orderBy
        && previousQuery?.queryKey[rootLen + 4] === pinnedOnly
        && previousQuery?.queryKey[rootLen + 6] === pageSize
        ? keepCachedPreviousPageData(queryClient, previous, previousQuery)
        : undefined;
    },
  });

  const posts = boardData?.list || [];
  const totalCount = boardData?.total || 0;
  usePageClamp({
    page,
    totalPages: Math.ceil(totalCount / pageSize),
    ready: boardData !== undefined && !isFetching && !isError,
    onPageChange: setPage,
  });

  const handleRowClick = (item: BoardPost) => {
    router.push(`/admin/community/boards/detail?bbsId=${encodeURIComponent(item.bbsId || bbsId)}&pstSn=${item.pstSn}`);
  };

  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    setDraftSearchCnd('0');
    updateListState({ searchWrd: '', searchCnd: '0', orderBy: 'date', pinned: 'all', page: 1 });
  };
  const clearKeyword = () => {
    setResetToken((token) => token + 1);
    updateListState({ searchWrd: '', page: 1 });
  };
  const clearPinned = () => {
    updateListState({ pinned: 'all', page: 1 });
  };
  const hasActiveFilter = searchWrd !== '' || pinnedOnly;
  const recoveryActions = searchWrd !== '' && pinnedOnly
    ? [
        { id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearKeyword },
        { id: 'clear-pinned', label: '전체 글 보기', onClick: clearPinned },
      ]
    : [];

  return (
    <div className="space-y-4 pb-8">
      <PageHeader
        title="게시글 모아보기"
        breadcrumbs={[{ label: '커뮤니티 및 콘텐츠' }, { label: '게시글 모아보기' }]}
        actions={canCreatePost ? (
          <Button
            type="button"
            size="sm"
            onClick={() => router.push(`/admin/community/boards/insert-board-article?bbsId=${encodeURIComponent(bbsId)}`)}
            className="gap-1.5"
          >
            <Plus size={16} aria-hidden="true" /> 새 게시글
          </Button>
        ) : undefined}
      />
      <p className="-mt-2 text-[length:var(--font-size-body)] text-muted-foreground">
        게시판을 선택해 조직 내 공지와 게시글을 한 곳에서 확인합니다.
      </p>

      <div className="rounded-md border border-border bg-card px-query-x py-query-y">
        <KeywordFilter
          label={searchLabel}
          placeholder={searchPlaceholder}
          value={searchWrd}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          isDirty={draftSearchCnd !== searchCnd}
          searchConditions={{
            value: draftSearchCnd,
            options: SEARCH_CONDITION_OPTIONS,
            ariaLabel: '검색 기준',
            onChange: (next) => {
              setDraftSearchCnd(next === '1' || next === '2' ? next : '0');
            },
          }}
          leading={
            <FilterToggle
              label="상단 고정만"
              checked={pinnedOnly}
              ariaRole="button"
              onCheckedChange={(next) => {
                updateListState({ pinned: next ? 'pinned' : 'all', page: 1 });
              }}
            />
          }
          onSearch={(keyword) => {
            updateListState({ searchWrd: keyword, searchCnd: draftSearchCnd, page: 1 });
          }}
          onReset={handleResetAll}
        >
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <NativeSelect
              value={bbsId}
              onChange={(e) => {
                const nextBbsId = e.target.value;
                setSelectedBbsId(nextBbsId);
                updateListState({ bbsId: nextBbsId, page: 1 });
              }}
              className="max-w-full rounded-md bg-background px-3 text-sm"
              aria-label="게시판 선택"
            >
              {/* 현재 선택값(주소의 bbsId·기본값)이 선택지에 없으면 선택이 풀린 것처럼 보이므로 그 값을 남겨 둔다. */}
              {!boardOptions.some((option) => option.value === bbsId) && (
                <option value={bbsId}>{bbsId}</option>
              )}
              {boardOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </NativeSelect>
            <Button
              type="button"
              variant="outline"
              onClick={() => void refetch()}
              disabled={isFetching}
              size="icon"
              aria-label="목록 새로고침"
              title="목록 새로고침"
            >
              <RefreshCcw size={16} className={cn(isFetching && 'animate-spin')} aria-hidden="true" />
            </Button>
          </div>
        </KeywordFilter>
        {/* [2026-10-23 ADR-0040 결정 11] 선택지가 비었거나 실패하면 폴백으로 덮지 않고 사실대로 알린다. */}
        {!boardOptionsLoading && boardOptionsError ? (
          <p role="status" className="mt-2 flex items-center gap-2 text-sm text-destructive-emphasis">
            게시판 목록을 불러오지 못했습니다.
            <Button type="button" variant="link" className="h-auto p-0" onClick={() => void refetchBoardOptions()}>
              다시 불러오기
            </Button>
          </p>
        ) : !boardOptionsLoading && boardOptions.length === 0 ? (
          <p role="status" className="mt-2 text-sm text-muted-foreground">
            지금 이용할 수 있는 게시판이 없습니다.
          </p>
        ) : null}
      </div>

      {/* 결과 도구 줄 — 총 건수(에러 시 알 수 없음, 첫 응답 전 sr-only) + 정렬 + 페이지당 건수 */}
      <div role="group" aria-label="결과 도구" className="flex flex-wrap items-center justify-between gap-2">
        <p aria-live="polite" className={isError || boardData !== undefined ? 'text-xs text-muted-foreground' : 'sr-only'}>
          {isError
            ? '게시글 수를 확인할 수 없습니다.'
            : boardData !== undefined
              ? <>총 <span className="font-semibold tabular-nums text-foreground">{totalCount.toLocaleString()}</span>건</>
              : null}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <ResultSort
            label="게시글 정렬"
            value={orderBy}
            options={SORT_OPTIONS}
            onChange={(next) => {
              updateListState({ orderBy: next, page: 1 });
            }}
          />
          <NativeSelect
            aria-label="페이지당 항목 수"
            value={String(pageSize)}
            onChange={(e) => {
              updateListState({ size: Number(e.target.value), page: 1 });
            }}
            className="w-24 rounded-md text-xs"
          >
            {PAGE_SIZE_OPTIONS.map((option) => (
              <option key={option} value={String(option)}>{option}개씩</option>
            ))}
          </NativeSelect>
        </div>
      </div>

      <div>
        {boardPending ? (
          <HubListSkeleton />
        ) : isError ? (
          <div
            role="alert"
            className="flex flex-col items-center justify-center gap-3 rounded-md border border-destructive/30 bg-card p-8 text-center"
          >
            <AlertTriangle size={24} className="text-destructive-emphasis" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="text-[length:var(--font-size-body)] font-semibold text-foreground">게시글을 불러오지 못했습니다</h2>
              <p className="max-w-md text-xs text-muted-foreground">
                {failureMessage(error, '네트워크 또는 서버 오류로 목록 조회에 실패했습니다.')}
              </p>
            </div>
            <Button type="button" size="sm" onClick={() => void refetch()} className="gap-1.5">
              <RefreshCcw size={14} aria-hidden="true" /> 다시 시도
            </Button>
          </div>
        ) : posts.length === 0 ? (
          <div className="space-y-3">
            <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-dashed border-border bg-card p-10 text-center">
              <Layers size={28} className="text-muted-foreground" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="text-[length:var(--font-size-body)] font-semibold text-foreground">표시할 게시글이 없습니다</h2>
                <p className="text-xs text-muted-foreground">
                  {emptyResultMessage(
                    searchWrd,
                    pinnedOnly ? '선택한 조건에 맞는 게시글이 없습니다.' : '선택한 게시판에 등록된 게시글이 없습니다.',
                  )}
                </p>
              </div>
            </div>
            {hasActiveFilter && !isFetching && (
              <EmptyRecoveryBar
                focusTargetRef={searchInputRef}
                actions={recoveryActions}
                onResetAll={handleResetAll}
              />
            )}
          </div>
        ) : (
          <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
            {posts.map((item) => (
              <div
                key={item.pstSn}
                className="group relative flex items-center justify-between gap-4 p-4 transition-colors hover:bg-muted/40 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="min-w-0 text-[length:var(--font-size-body)] font-semibold text-foreground group-hover:text-primary">
                      <button
                        type="button"
                        aria-label={`${item.pstTtl} 게시글 보기`}
                        onClick={() => handleRowClick(item)}
                        className="cursor-pointer text-left wrap-anywhere after:absolute after:inset-0 after:z-10 focus-visible:outline-none"
                      >
                        {item.pstTtl}
                      </button>
                    </h2>
                    <PostStateBadges item={item} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="tabular-nums">{item.crtDt?.substring(0, 10)}</span>
                    <span className="inline-flex items-center gap-1"><User size={12} className="text-primary" aria-hidden="true" /> {item.userNm}</span>
                    <span className="inline-flex items-center gap-1"><Eye size={12} aria-hidden="true" /> 조회 {item.inqCnt ?? 0}</span>
                    <span className="inline-flex items-center gap-1"><MessageSquare size={12} aria-hidden="true" /> 댓글 {item.commentCnt ?? 0}</span>
                  </div>
                </div>
                <ChevronRight size={18} className="shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
              </div>
            ))}
          </div>
        )}
      </div>

      {!boardPending && !isError && totalCount > pageSize ? (
        <PagePagination total={totalCount} page={page} size={pageSize} onPageChange={setPage} />
      ) : null}
    </div>
  );
}

export default function CommunityBoardClient() {
  return (
    <Suspense fallback={
      <div className="space-y-4 py-4 animate-pulse">
        <h1 className="sr-only">게시글을 불러오는 중</h1>
        <div className="flex items-center justify-between border-b border-border pb-4">
          <div className="w-1/3 space-y-2">
            <div className="h-6 w-2/3 rounded bg-muted" />
            <div className="h-4 w-full rounded bg-muted/80" />
          </div>
          <div className="h-9 w-24 rounded bg-muted" />
        </div>
        <div className="h-14 rounded-md border border-border bg-muted/50" />
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-16 rounded-md border border-border bg-muted/40" />
          ))}
        </div>
      </div>
    }>
      <CommunityBoardContent />
    </Suspense>
  );
}
