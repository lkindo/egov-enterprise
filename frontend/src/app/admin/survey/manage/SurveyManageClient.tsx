'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCcw } from 'lucide-react';
import { pollListKeys, pollStatusDay, surveyKeys } from '@/queries/survey-keys';
import { Button } from '@/components/ui/button';
import { SurveyFormDialog } from './SurveyFormDialog';
import { getPollList } from '@/services/business/user/poll/PollUserService';
import type { OnlinePollManageVO } from '@/types/business/poll';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { toDisplayYmd } from '@/lib/format-date';
import { useSurveyToday } from '@/app/survey/use-survey-today';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { getPollStatus, POLL_STATUS_LABEL } from '@/lib/poll-status';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';
import { canManagePoll } from '../poll-permissions';

type PollStatusFilter = 'ALL' | 'ACTIVE' | 'SCHEDULED' | 'CLOSED' | 'SUSPENDED';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
const MANAGE_DEFAULTS = { keyword: '', status: 'ALL', size: DEFAULT_PAGE_SIZE };
const STATUS_OPTIONS: ReadonlyArray<{ value: PollStatusFilter; label: string }> = [
  { value: 'ALL', label: '전체' },
  { value: 'ACTIVE', label: '진행중' },
  { value: 'SCHEDULED', label: '예정' },
  { value: 'CLOSED', label: '종료' },
  { value: 'SUSPENDED', label: '중지' },
];
const STATUS_LABEL_MAP: Record<Exclude<PollStatusFilter, 'ALL'>, string> = {
  ACTIVE: '진행중',
  SCHEDULED: '예정',
  CLOSED: '종료',
  SUSPENDED: '중지',
};
const VALID_STATUSES = new Set<string>(STATUS_OPTIONS.map((item) => item.value));

export default function SurveyManageClient({ embedded = false }: { embedded?: boolean }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // 상세 라우트는 목록보다 좁다(SURVEY_READ_ALL). 응답 열람 권한만 있는 사람에게 행 이동을 걸면 홈으로 튕긴다.
  const { user } = useAuth();
  const canOpenDetail = canOpenPage(user, '/admin/survey/manage/[id]');
  const rowNavigation = canOpenDetail
    ? {
        onRowClick: (poll: OnlinePollManageVO) => router.push(`/admin/survey/manage/${poll.pollSn}`),
        rowActionLabel: (poll: OnlinePollManageVO) => `${poll.pollNm || `${poll.pollSn}번`} 여론조사 관리 열기`,
        rowActionText: '관리 열기',
      }
    : { onRowClick: undefined };
  const canCreatePoll = canManagePoll(user, 'POLL_CREATE');
  const [createOpen, setCreateOpen] = useState(false);
  const todayYmd = useSurveyToday();

  const [listState, updateListState] = useSessionListState('survey-manage', MANAGE_DEFAULTS);
  const [page, setPage] = useState(1);
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const keyword = listState.keyword;
  const status: PollStatusFilter = VALID_STATUSES.has(listState.status) ? (listState.status as PollStatusFilter) : 'ALL';
  const statusParam = status === 'ALL' ? undefined : status;
  const statusDay = pollStatusDay(status, todayYmd);
  const pageSize = (PAGE_SIZE_OPTIONS as readonly number[]).includes(listState.size)
    ? listState.size
    : DEFAULT_PAGE_SIZE;

  const pollQuery = useQuery({
    queryKey: [...surveyKeys.adminPollsRoot, page, keyword, pageSize, status, ...statusDay] as const,
    // 여론조사(유형 001·002)만 — 온라인 투표는 투표 관리 화면이 소유한다.
    queryFn: () => getPollList({ page, size: pageSize, searchKeyword: keyword, kind: 'SATISFACTION', status: statusParam }),
  });
  const { data, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = pollQuery;
  const isClamping = useQueryPageClamp({
    query: pollQuery,
    page,
    size: pageSize,
    keyForPage: (targetPage) => [...surveyKeys.adminPollsRoot, targetPage, keyword, pageSize, status, ...statusDay] as const,
    onPageChange: setPage,
  });

  const polls: OnlinePollManageVO[] = data?.list || [];
  const total = data?.total || 0;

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
  const activeFilters: ActiveFilterChip[] = [
    ...(keyword ? [{ id: 'keyword', label: `여론조사 제목: ${keyword}`, onClear: () => { setResetToken((token) => token + 1); updateListState({ keyword: '' }); setPage(1); } }] : []),
    ...(status !== 'ALL' ? [{ id: 'status', label: `상태: ${STATUS_LABEL_MAP[status]}`, onClear: clearStatus }] : []),
  ];
  const hasActiveFilter = activeFilters.length > 0;
  const showRecovery = !isListPending && !isClamping && !isPlaceholderData && !isError
    && data !== undefined && polls.length === 0 && hasActiveFilter;
  const recoveryActions = activeFilters.length >= 2
    ? [
        ...(keyword ? [{ id: 'clear-keyword', label: '검색어 없이 찾기', onClick: () => { setResetToken((token) => token + 1); updateListState({ keyword: '' }); setPage(1); } }] : []),
        ...(status !== 'ALL' ? [{ id: 'all-status', label: '전체 상태로 보기', onClick: clearStatus }] : []),
      ]
    : [];

  const columns: Column<OnlinePollManageVO>[] = [
    {
      header: '여론조사 명칭',
      accessor: (poll) => (
        <div className="flex flex-col gap-0.5 py-0.5">
          <span className="text-sm font-bold text-foreground transition-colors group-hover:text-primary">
            {poll.pollNm}
          </span>
          <span className="text-xs font-medium tabular-nums text-muted-foreground">
            번호: {poll.pollSn}
          </span>
        </div>
      ),
    },
    {
      header: '여론조사 기간',
      accessor: (poll) => (
        <span className="text-xs font-medium tabular-nums text-muted-foreground">
          {toDisplayYmd(poll.pollBgngYmd)} ~ {toDisplayYmd(poll.pollEndYmd)}
        </span>
      ),
      className: 'w-48',
    },
    {
      header: '상태',
      accessor: (poll) => {
        const pollStatus = getPollStatus(poll, todayYmd);
        const tone =
          pollStatus === 'active'
            ? 'border border-success/40 bg-success/15 text-success-emphasis'
            : pollStatus === 'scheduled'
              ? 'border border-warning/40 bg-warning/15 text-foreground'
              : 'border border-border bg-muted text-muted-foreground';
        return (
          <div className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-bold ${tone}`}>
            {POLL_STATUS_LABEL[pollStatus]}
          </div>
        );
      },
      className: 'w-28 text-center',
    },
    {
      header: '등록자',
      accessor: (poll) => (
        <span className="text-xs font-medium text-muted-foreground">{poll.frstRgtrId}</span>
      ),
      className: 'w-32 text-center',
    },
    {
      header: '등록일',
      accessor: (poll) => (
        <span className="text-xs font-medium tabular-nums text-muted-foreground">
          {toDisplayYmd(poll.crtDt?.slice(0, 10), '-')}
        </span>
      ),
      className: 'w-32 text-right pr-4',
    },
  ];

  return (
    <WorkListPage
      title="여론조사 관리"
      headingLevel={embedded ? 2 : 1}
      showBreadcrumb={!embedded}
      description="조직 내 의견 수렴·투표를 조회하고 등록합니다."
      breadcrumbItems={[{ label: '설문관리' }, { label: '여론조사' }]}
      filterStateKey="survey-manage"
      activeFilters={activeFilters}
      totalCount={isError || data === undefined ? undefined : total}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            aria-label="여론조사 목록 새로고침"
            className="gap-2"
          >
            <RefreshCcw size={16} className={isListPending ? 'animate-spin' : undefined} aria-hidden="true" />
            새로고침
          </Button>
          {canCreatePoll && (
            <Button size="sm" onClick={() => setCreateOpen(true)} className="gap-2">
              <Plus size={16} aria-hidden="true" /> 여론조사 등록
            </Button>
          )}
        </>
      }
      filter={
        <KeywordFilter
          label="여론조사 제목"
          searchHint="여론조사 제목에서 대소문자 구분 없이 검색합니다."
          placeholder="여론조사 제목으로 검색"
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
    >
      <StandardDataTable
        accessibleLabel="여론조사 목록"
        columns={columns}
        data={polls}
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && isFetching}
        error={isError ? error : null}
        onRetry={() => void refetch()}
        {...rowNavigation}
        emptyMessage={emptyResultMessage(
          keyword,
          status !== 'ALL' ? '선택한 상태의 여론조사가 없습니다.' : '등록된 여론조사가 없습니다.',
        )}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / pageSize),
          onPageChange: (p) => setPage(p),
          pageSize,
          pageSizeOptions: [...PAGE_SIZE_OPTIONS],
          onPageSizeChange: (nextSize) => {
            updateListState({ size: nextSize });
            setPage(1);
          },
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
      {createOpen ? (
        <SurveyFormDialog
          isOpen
          mode="create"
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            for (const queryKey of pollListKeys('SATISFACTION')) void queryClient.invalidateQueries({ queryKey });
          }}
        />
      ) : null}
    </WorkListPage>
  );
}
