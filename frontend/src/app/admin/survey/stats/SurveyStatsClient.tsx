'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ReportPage } from '@/app/components/patterns/report-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { pollUserService } from '@/services/business/user/poll/PollUserService';
import type { OnlinePollDto } from '@/types/business/poll';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { toDisplayYmd } from '@/lib/format-date';
import { useSurveyToday } from '@/app/survey/use-survey-today';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { getPollStatus, POLL_STATUS_LABEL } from '@/lib/poll-status';
import { cn } from '@/lib/utils';
import { surveyKeys } from '@/queries/survey-keys';

type PollStatusFilter = 'ALL' | 'ACTIVE' | 'SCHEDULED' | 'CLOSED' | 'SUSPENDED';

const PAGE_SIZE = 10;
const STATS_DEFAULTS = { keyword: '', status: 'ALL' };
const STATUS_OPTIONS: ReadonlyArray<{ value: PollStatusFilter; label: string }> = [
  { value: 'ALL', label: '전체' },
  { value: 'ACTIVE', label: '진행중' },
  { value: 'SCHEDULED', label: '예정' },
  { value: 'CLOSED', label: '종료' },
  { value: 'SUSPENDED', label: '중지' },
];
const VALID_STATUSES = new Set<string>(STATUS_OPTIONS.map((item) => item.value));

/** 비공개 항목이 하나라도 있으면 부분 합계를 전체 응답 수로 표시할 수 없다. */
function sumVisibleCounts(counts: readonly (number | null | undefined)[]): number | null {
  let total = 0;
  for (const count of counts) {
    if (count == null) return null;
    total += count;
  }
  return total;
}

function totalResponses(poll: OnlinePollDto): number | null {
  return poll.pollArticles ? sumVisibleCounts(poll.pollArticles.map((item) => item.pollIemCo)) : null;
}

export default function SurveyStatsClient({ embedded = false }: { embedded?: boolean }) {
  const [listState, updateListState] = useSessionListState('survey-stats', STATS_DEFAULTS);
  const [page, setPage] = useState(1); // 1부터 (표·서버 page 와 같은 번호, ADR-0036)
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const keyword = listState.keyword;
  const status: PollStatusFilter = VALID_STATUSES.has(listState.status) ? (listState.status as PollStatusFilter) : 'ALL';
  const statusParam = status === 'ALL' ? undefined : status;

  // 상태 판정 기준일은 저장 포맷과 같은 'yyyyMMdd' 8자.
  const todayYmd = useSurveyToday();

  const statsQuery = useQuery({
    queryKey: surveyKeys.adminSurveyStats(page, keyword, status, todayYmd),
    // 여론조사 통계는 여론조사(유형 001·002)만 센다.
    queryFn: () => pollUserService.getPollList({ searchKeyword: keyword, page, size: PAGE_SIZE, kind: 'SATISFACTION', status: statusParam }),
  });
  const { data, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = statsQuery;
  const isClamping = useQueryPageClamp({
    query: statsQuery,
    page,
    size: PAGE_SIZE,
    keyForPage: (targetPage) => surveyKeys.adminSurveyStats(targetPage, keyword, status, todayYmd),
    onPageChange: setPage,
  });

  const polls: OnlinePollDto[] = data?.list || [];
  const totalCount = data?.total ?? 0;
  const showSummary = data?.total != null && !isError && !isPlaceholderData;
  const pageResponseSum = sumVisibleCounts(polls.map(totalResponses));

  const handleKeywordChange = (value: string) => {
    updateListState({ keyword: value });
    setPage(1);
  };
  const clearStatus = () => {
    updateListState({ status: 'ALL' });
    setPage(1);
  };
  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', status: 'ALL' });
    setPage(1);
  };
  const hasActiveFilter = keyword !== '' || status !== 'ALL';
  const showRecovery = !isListPending && !isClamping && !isPlaceholderData && !isError
    && data !== undefined && polls.length === 0 && hasActiveFilter;
  const recoveryActions = keyword !== '' && status !== 'ALL'
    ? [
        { id: 'clear-keyword', label: '검색어 없이 찾기', onClick: () => { setResetToken((token) => token + 1); updateListState({ keyword: '' }); setPage(1); } },
        { id: 'all-status', label: '전체 상태로 보기', onClick: clearStatus },
      ]
    : [];

  const columns: Column<OnlinePollDto>[] = [
    {
      header: '여론조사 주제',
      accessor: (poll) => (
        <span className="text-sm font-bold text-foreground transition-colors group-hover:text-primary">
          {poll.pollNm}
        </span>
      ),
    },
    {
      header: '응답 수',
      accessor: (poll) => (
        <span className="font-mono font-bold tabular-nums text-foreground">
          {totalResponses(poll)?.toLocaleString('ko-KR') ?? '집계 비공개'}
        </span>
      ),
      className: 'w-32 text-center',
    },
    {
      header: '조사 기간',
      accessor: (poll) => (
        <span className="text-xs font-medium tabular-nums text-muted-foreground">
          {toDisplayYmd(poll.pollBgngYmd)} ~ {toDisplayYmd(poll.pollEndYmd)}
        </span>
      ),
      className: 'w-56 text-center',
    },
    {
      header: '진행 상태',
      accessor: (poll) => {
        const pollStatus = getPollStatus(poll, todayYmd);
        const tone =
          pollStatus === 'active'
            ? 'border-success/40 bg-success/15 text-success-emphasis'
            : pollStatus === 'scheduled'
              ? 'border-warning/40 bg-warning/15 text-foreground'
              : 'border-border bg-muted text-muted-foreground';
        return (
          <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${tone}`}>
            {POLL_STATUS_LABEL[pollStatus]}
          </span>
        );
      },
      className: 'w-28 text-center',
    },
  ];

  return (
    <ReportPage
      title="여론조사 통계"
      headingLevel={embedded ? 2 : 1}
      showBreadcrumb={!embedded}
      description="등록된 여론조사별 응답 수와 진행 상태를 확인합니다."
      breadcrumbItems={[{ label: '설문관리' }, { label: '여론조사 통계' }]}
      basis={showSummary
        ? `집계 기준: ${hasActiveFilter ? '조건에 맞는' : '등록된'} 여론조사 ${totalCount.toLocaleString('ko-KR')}건 · 응답 합계는 현재 페이지 ${polls.length}건 기준 · 출처: 여론조사 응답 집계 API`
        : '집계 기준: 현재 페이지의 여론조사 응답 합계 · 출처: 여론조사 응답 집계 API'}
      filter={
        <KeywordFilter
          label="여론조사명"
          searchHint="여론조사명에서 대소문자 구분 없이 검색합니다."
          placeholder="여론조사명 검색"
          value={keyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          leading={
            <div role="group" aria-label="여론조사 상태" className="flex flex-wrap items-center gap-1">
              {STATUS_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={status === option.value}
                  onClick={() => {
                    updateListState({ status: option.value });
                    setPage(1);
                  }}
                  className={cn(
                    'h-[var(--control-h)] whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
                    status === option.value
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          }
          onSearch={handleKeywordChange}
          onReset={handleResetAll}
        />
      }
      summary={showSummary && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-md border border-border bg-card px-4 py-3">
            <p className="text-[length:var(--font-size-body)] text-muted-foreground">
              {hasActiveFilter ? '조건에 맞는 여론조사' : '전체 여론조사'}
            </p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">{totalCount.toLocaleString('ko-KR')}건</p>
          </div>
          <div className="rounded-md border border-border bg-card px-4 py-3">
            <p className="text-[length:var(--font-size-body)] text-muted-foreground">현재 페이지 응답 합계</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">
              {pageResponseSum == null ? '집계 비공개' : `${pageResponseSum.toLocaleString('ko-KR')}건`}
            </p>
          </div>
        </div>
      )}
      tableTitle="여론조사별 응답 집계"
    >
      <StandardDataTable
        accessibleLabel="여론조사별 응답 집계"
        columns={columns}
        data={polls}
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && isFetching}
        error={isError ? error : null}
        onRetry={() => void refetch()}
        keyField="pollSn"
        emptyMessage={emptyResultMessage(
          keyword,
          status !== 'ALL' ? '선택한 상태의 여론조사가 없습니다.' : '집계할 여론조사가 없습니다.',
        )}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(totalCount / PAGE_SIZE),
          onPageChange: (p) => setPage(p),
          pageSize: PAGE_SIZE,
        }}
      />
      {showRecovery && (
        <EmptyRecoveryBar
          className="mt-3"
          focusTargetRef={searchInputRef}
          actions={recoveryActions}
          onResetAll={handleResetAll}
        />
      )}
    </ReportPage>
  );
}
