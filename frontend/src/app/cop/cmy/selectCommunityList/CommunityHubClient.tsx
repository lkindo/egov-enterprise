'use client';

import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { Button } from '@/components/ui/button';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { RefreshCcw, Calendar, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { communityUserService } from '@/services/business/user/community/CommunityUserService';
import { CommunityVO } from '@/types/business/community';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { PageResponse } from '@/types/foundation/system';
import { communityKeys } from '@/queries/community-keys';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';

type CommunityScopeFilter = 'all' | 'managed' | 'joined';
type CommunitySearchCnd = '0' | '1';

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
const SEARCH_CONDITION_OPTIONS: readonly { value: CommunitySearchCnd; label: string }[] = [
  { value: '0', label: '커뮤니티명' },
  { value: '1', label: '소개' },
];
const SCOPE_FILTER_OPTIONS: readonly { value: CommunityScopeFilter; label: string }[] = [
  { value: 'all', label: '전체 목록' },
  { value: 'managed', label: '관리 중인 공간' },
  { value: 'joined', label: '내 가입 커뮤니티' },
];
// pageSize 식별자는 page-size-adoption-census 의 리터럴 정규식과 충돌하므로 pageUnit 으로 둔다.
const COMMUNITY_LIST_DEFAULTS = {
  page: 1,
  pageUnit: 10,
  searchWrd: '',
  searchCnd: '0',
  filter: 'all',
};

const asSearchCnd = (value: string): CommunitySearchCnd => (value === '1' ? '1' : '0');
const asScopeFilter = (value: string): CommunityScopeFilter => (
  value === 'managed' || value === 'joined' ? value : 'all'
);

export default function CommunityHubClient({
  initialData
}: {
  initialData: PageResponse<CommunityVO>;
}) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [listState, updateListState] = useSessionListState('cop-community-list', COMMUNITY_LIST_DEFAULTS);
  const page = Number.isSafeInteger(listState.page) && listState.page > 0 ? listState.page : 1;
  /** 페이지당 건수(A1 필수). URL 에는 싣지 않는다. */
  const pageSize = (PAGE_SIZE_OPTIONS as readonly number[]).includes(listState.pageUnit)
    ? listState.pageUnit
    : COMMUNITY_LIST_DEFAULTS.pageUnit;
  const searchWrd = listState.searchWrd;
  const searchCnd = asSearchCnd(listState.searchCnd);
  const filter = asScopeFilter(listState.filter);
  const { draft, isDirty, updateDraft, resetDraft } = useFilterDraft({ searchCnd });
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const authorizationScope = `${user?.id ?? ''}:${user?.esntlId ?? ''}:${user?.authorizationVersion ?? ''}`;
  const [initialAuthorizationScope] = useState(authorizationScope);

  const listQuery = useQuery({
    queryKey: [...communityKeys.listRoot, authorizationScope, searchCnd, searchWrd, page, pageSize, filter] as const,
    queryFn: () => communityUserService.getCommunityList({
      page,
      size: pageSize,
      searchCnd,
      searchWrd,
      ...(filter === 'joined' ? { joined: true } : {}),
      ...(filter === 'managed' ? { managed: true } : {}),
    }),
    initialData: (authorizationScope === initialAuthorizationScope && page === 1 && !searchWrd && searchCnd === '0' && pageSize === 10 && filter === 'all') ? initialData : undefined,
    // 앱 기본값 함수 하나만 쓰면 쪽 이동 중 계정 전환 시 이전 계정의 행이 남고, 범위 전환 시 다른 범위의 행이 잠시 섞인다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === authorizationScope && previousQuery?.queryKey[6] === filter
        ? keepCachedPreviousPageData(queryClient, previous, previousQuery)
        : undefined,
  });
  const { data, isPending: isListPending, isPlaceholderData, isFetching, error, refetch } = listQuery;
  const isClamping = useQueryPageClamp({
    query: listQuery,
    page,
    size: pageSize,
    keyForPage: (targetPage) => [...communityKeys.listRoot, authorizationScope, searchCnd, searchWrd, targetPage, pageSize, filter] as const,
    onPageChange: (nextPage) => updateListState({ page: nextPage }),
  });

  const communities = (data?.list ?? []) as CommunityVO[];
  const searchLabel = SEARCH_CONDITION_OPTIONS.find((option) => option.value === draft.searchCnd)?.label ?? '커뮤니티명';
  const appliedSearchLabel = SEARCH_CONDITION_OPTIONS.find((option) => option.value === searchCnd)?.label ?? '커뮤니티명';

  const handleResetAll = () => {
    resetDraft({ searchCnd: '0' });
    setResetToken((token) => token + 1);
    updateListState({ page: 1, searchWrd: '', searchCnd: '0', filter: 'all' });
  };

  const activeFilters: ActiveFilterChip[] = [
    ...(filter !== 'all'
      ? [{
          id: 'filter',
          label: `범위: ${SCOPE_FILTER_OPTIONS.find((option) => option.value === filter)?.label ?? filter}`,
          onClear: () => updateListState({ page: 1, filter: 'all' }),
        }]
      : []),
    ...(searchWrd
      ? [{
          id: 'keyword',
          label: `${appliedSearchLabel}: ${searchWrd}`,
          onClear: () => {
            updateListState({ page: 1, searchWrd: '' });
            setResetToken((token) => token + 1);
          },
        }]
      : []),
  ];
  const hasAppliedFilter = filter !== 'all' || searchWrd !== '';
  const showRecovery = !isListPending && !isClamping && !error && data !== undefined && communities.length === 0 && hasAppliedFilter;

  const columns: Column<CommunityVO>[] = [
    {
      header: '커뮤니티',
      accessor: (item) => (
        <div className="min-w-0 space-y-0.5 py-1 text-left">
          <Link
            href={`/cop/cmy/selectCommunityDetail/${item.cmntySn}`}
            className="block truncate font-medium text-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {item.cmntyNm || '커뮤니티'}
          </Link>
          <p className="text-xs font-mono text-muted-foreground">
            SN_{item.cmntySn}
          </p>
        </div>
      )
    },
    {
      header: '소개',
      accessor: (item) => (
        <p className="max-w-md line-clamp-1 text-sm text-muted-foreground">
          {item.cmntyIntroCn || '등록된 소개 정보가 없습니다.'}
        </p>
      )
    },
    // 서버가 제공하지 않는 관리자 표시명은 추측하지 않는다. 개설자/운영자 필터는 managed=true 로 서버가 판정한다.
    {
      header: '개설일',
      accessor: (item) => (
        <div className="flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
          <Calendar size={14} aria-hidden="true" /> {item.crtDt?.substring(0, 10)}
        </div>
      )
    },
    {
      header: '이동',
      accessor: (item) => (
        <Button asChild size="icon" className="rounded-[var(--radius-hub-item)] bg-muted border border-border/60 text-foreground hover:bg-surface-inverse hover:text-surface-inverse-foreground transition-all group">
          <Link href={`/cop/cmy/selectCommunityDetail/${item.cmntySn}`} aria-label={`${item.cmntyNm || '커뮤니티'} 상세 보기`}>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        </Button>
      )
    }
  ];

  return (
    <WorkListPage
      title="커뮤니티 목록"
      description="전사 소모임과 지식 공유 커뮤니티를 조회합니다."
      breadcrumbItems={[{ label: '협업 서비스' }, { label: '커뮤니티 공간' }]}
      filterStateKey="cop-community-list"
      activeFilters={activeFilters}
      totalCount={error || data === undefined ? undefined : data.total}
      actions={
        <Button
          variant="outline"
          size="sm"
          aria-label="커뮤니티 목록 새로고침"
          onClick={() => queryClient.invalidateQueries({ queryKey: communityKeys.listRoot })}
          className="gap-2"
        >
          <RefreshCcw size={16} className={cn(isListPending && "animate-spin")} aria-hidden="true" />
          새로고침
        </Button>
      }
      filter={
        <KeywordFilter
          label={searchLabel}
          placeholder="커뮤니티 검색"
          value={searchWrd}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          isDirty={isDirty}
          searchConditions={{
            value: draft.searchCnd,
            options: SEARCH_CONDITION_OPTIONS,
            onChange: (value) => updateDraft({ searchCnd: asSearchCnd(value) }),
            ariaLabel: '검색 기준',
          }}
          leading={
            <div role="group" aria-label="조회 범위" className={SEGMENT_LIST_CLASS}>
              {SCOPE_FILTER_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={filter === option.value}
                  onClick={() => updateListState({ filter: option.value, page: 1 })}
                  className={segmentItemClass(filter === option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          }
          onSearch={(keyword) => updateListState({ searchWrd: keyword, searchCnd: draft.searchCnd, page: 1 })}
          onReset={handleResetAll}
        />
      }
    >
      <StandardDataTable<CommunityVO>
        accessibleLabel="커뮤니티 목록"
        columns={columns}
        data={communities}
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && isFetching}
        error={error as Error | null}
        onRetry={() => refetch()}
        keyField="cmntySn"
        emptyMessage={filter === 'managed'
          ? emptyResultMessage(searchWrd, '관리 중인 커뮤니티가 없습니다.')
          : filter === 'joined'
            ? emptyResultMessage(searchWrd, '가입한 커뮤니티가 없습니다.')
            : emptyResultMessage(searchWrd, '등록된 커뮤니티가 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: data?.totalPage || 1,
          pageSize,
          pageSizeOptions: [...PAGE_SIZE_OPTIONS],
          onPageSizeChange: (nextSize) => updateListState({ pageUnit: nextSize, page: 1 }),
          onPageChange: (nextPage) => updateListState({ page: nextPage }),
        }}
      />
      {showRecovery && (
        <EmptyRecoveryBar
          className="mt-3"
          focusTargetRef={searchInputRef}
          onResetAll={handleResetAll}
          actions={[
            ...(filter !== 'all'
              ? [{ id: 'all-scope', label: '전체 목록에서 찾기', onClick: () => updateListState({ page: 1, filter: 'all' }) }]
              : []),
            ...(searchWrd && searchCnd === '0'
              ? [{ id: 'search-intro', label: '소개에서 찾기', onClick: () => updateListState({ page: 1, searchCnd: '1' }) }]
              : []),
            ...(searchWrd
              ? [{
                  id: 'clear-keyword',
                  label: '검색어 없이 찾기',
                  onClick: () => {
                    updateListState({ page: 1, searchWrd: '' });
                    setResetToken((token) => token + 1);
                  },
                }]
              : []),
          ]}
        />
      )}
    </WorkListPage>
  );
}
