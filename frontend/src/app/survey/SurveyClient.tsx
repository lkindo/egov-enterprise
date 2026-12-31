'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Calendar } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
import { Badge } from '@/components/ui/badge';
import { surveyKeys } from '@/queries/survey-keys';
import { surveyListOptions } from '@/queries/survey-query-options';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { cn } from '@/lib/utils';
import type { Survey } from '@/types/business/survey';
import { useSurveyToday } from './use-survey-today';
import { SURVEY_STATUS_LABEL, displaySurveyYmd, getSurveyStatus } from '@/lib/survey-status';

type SurveyStatusFilter = 'ALL' | 'ACTIVE' | 'SCHEDULED' | 'CLOSED' | 'DRAFT';

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 10;
const SURVEY_LIST_DEFAULTS = { keyword: '', status: 'ALL', unrespondedOnly: 0, pageSize: DEFAULT_PAGE_SIZE };
const STATUS_LABELS: Record<Exclude<SurveyStatusFilter, 'ALL'>, string> = {
  ACTIVE: '진행중',
  SCHEDULED: '예정',
  CLOSED: '종료',
  DRAFT: '작성 중',
};
const VALID_STATUSES = new Set<string>(['ALL', 'ACTIVE', 'SCHEDULED', 'CLOSED', 'DRAFT']);

function StatusChipButton({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'h-[var(--control-h)] whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      {label}
    </button>
  );
}

export default function SurveyClient() {
  const router = useRouter();
  const { user } = useAuth();
  const canEditSurveys = canPermission(user, 'SURVEY_UPDATE_ALL');
  const [listState, updateListState] = useSessionListState('survey-list', SURVEY_LIST_DEFAULTS);
  const [page, setPage] = useState(1); // 1부터 (표·서버 page 와 같은 번호, ADR-0036)
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const keyword = listState.keyword;
  const rawStatus = VALID_STATUSES.has(listState.status) ? (listState.status as SurveyStatusFilter) : 'ALL';
  // 작성 중 탭은 편집 권한이 있을 때만 유효하다 — 권한 회수 뒤 세션에 남은 DRAFT 조건은 전체로 되돌린다.
  const status: SurveyStatusFilter = rawStatus === 'DRAFT' && !canEditSurveys ? 'ALL' : rawStatus;
  const unrespondedOnly = listState.unrespondedOnly === 1;
  const respondedFilter = unrespondedOnly ? false : undefined;
  const pageSize = (PAGE_SIZE_OPTIONS as readonly number[]).includes(listState.pageSize)
    ? listState.pageSize
    : DEFAULT_PAGE_SIZE;

  const today = useSurveyToday();
  const surveyQuery = useQuery(surveyListOptions(page, pageSize, keyword, status, respondedFilter, today));
  const { data, isPending, isFetching, isPlaceholderData, isError, error, refetch } = surveyQuery;
  const isClamping = useQueryPageClamp({
    query: surveyQuery,
    page,
    size: pageSize,
    keyForPage: (targetPage) => surveyKeys.list(targetPage, pageSize, keyword.trim(), status, respondedFilter, today),
    onPageChange: setPage,
  });
  const rows = data?.list ?? [];

  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', status: 'ALL', unrespondedOnly: 0 });
    setPage(1);
  };
  const clearKeyword = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '' });
    setPage(1);
  };
  const clearStatus = () => {
    updateListState({ status: 'ALL' });
    setPage(1);
  };
  const clearUnresponded = () => {
    updateListState({ unrespondedOnly: 0 });
    setPage(1);
  };
  const activeFilters: ActiveFilterChip[] = [
    ...(keyword ? [{ id: 'keyword', label: `설문 제목: ${keyword}`, onClear: clearKeyword }] : []),
    ...(status !== 'ALL' ? [{ id: 'status', label: `상태: ${STATUS_LABELS[status]}`, onClear: clearStatus }] : []),
    ...(unrespondedOnly ? [{ id: 'unresponded', label: '응답 여부: 미응답만', onClear: clearUnresponded }] : []),
  ];
  const hasActiveFilter = activeFilters.length > 0;
  const showRecovery = !isPending && !isClamping && !isPlaceholderData && !isError
    && data !== undefined && rows.length === 0 && hasActiveFilter;
  const statusOptions: ReadonlyArray<{ value: SurveyStatusFilter; label: string }> = [
    { value: 'ALL', label: '전체' },
    { value: 'ACTIVE', label: '진행중' },
    { value: 'SCHEDULED', label: '예정' },
    { value: 'CLOSED', label: '종료' },
    ...(canEditSurveys ? [{ value: 'DRAFT' as const, label: '작성 중' }] : []),
  ];

  // 행 동작의 보이는 글자와 접근 이름이 같은 판정을 쓰게 한 곳에서 정한다.
  const rowAction = (item: Survey) => {
    const itemStatus = getSurveyStatus(item, today);
    if (itemStatus === 'draft' || (itemStatus === 'active' && item.responded !== true)) return '상세 보기';
    return '결과 보기';
  };

  const columns = [
    {
      header: '설문 제목',
      accessor: (item: Survey) => (
        <div className="font-bold text-foreground transition-colors group-hover:text-primary">
          {item.srvyTtl}
        </div>
      ),
    },
    {
      header: '참여 기간',
      accessor: (item: Survey) => (
        <div className="flex items-center gap-2 text-sm tabular-nums text-muted-foreground">
          <Calendar size={12} aria-hidden="true" />
          {displaySurveyYmd(item.srvyBgngYmd) || '시작일 없음'} ~ {displaySurveyYmd(item.srvyEndYmd) || '종료일 없음'}
        </div>
      ),
    },
    {
      header: '상태',
      accessor: (item: Survey) => {
        const itemStatus = getSurveyStatus(item, today);
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant={itemStatus === 'active' ? 'success-soft' : itemStatus === 'closed' ? 'secondary' : 'outline'}
              className="text-xs font-bold"
            >
              {SURVEY_STATUS_LABEL[itemStatus]}
            </Badge>
            {item.responded === true && (
              <Badge variant="outline" className="text-xs font-bold">응답 완료</Badge>
            )}
          </div>
        );
      },
    },
    {
      header: '상세',
      hideHeader: true,
      className: 'text-right',
      accessor: (item: Survey) => (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            router.push(`/survey/${item.srvySn}`);
          }}
          aria-label={`${item.srvyTtl || `${item.srvySn}번 설문`} 상세 이동`}
          className="rounded-lg p-2 text-primary transition-all hover:bg-primary/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      ),
    },
  ];

  const recoveryActions = activeFilters.length >= 2
    ? [
        ...(keyword ? [{ id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearKeyword }] : []),
        ...(status !== 'ALL' ? [{ id: 'all-status', label: '전체 상태로 보기', onClick: clearStatus }] : []),
        ...(unrespondedOnly ? [{ id: 'all-responded', label: '응답 완료 포함해서 보기', onClick: clearUnresponded }] : []),
      ]
    : [];

  return (
    <WorkListPage
      title="온라인 설문 조사"
      description="설문 상세에서 응답 가능 여부를 확인하고, 종료된 설문은 결과 통계를 볼 수 있습니다."
      breadcrumbItems={[{ label: '업무지원' }, { label: '설문조사' }]}
      filterStateKey="survey-list"
      activeFilters={activeFilters}
      totalCount={isError || data === undefined ? undefined : data.total}
      filter={
        <KeywordFilter
          label="설문 제목"
          searchHint="설문 제목에서 대소문자를 구분해 검색합니다."
          placeholder="설문 제목으로 검색"
          value={keyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          leading={
            <div className="flex flex-wrap items-center gap-1.5">
              <div role="group" aria-label="설문 상태" className="flex flex-wrap items-center gap-1">
                {statusOptions.map((option) => (
                  <StatusChipButton
                    key={option.value}
                    active={status === option.value}
                    label={option.label}
                    onClick={() => {
                      updateListState({ status: option.value });
                      setPage(1);
                    }}
                  />
                ))}
              </div>
              <StatusChipButton
                active={unrespondedOnly}
                label="미응답만"
                onClick={() => {
                  updateListState({ unrespondedOnly: unrespondedOnly ? 0 : 1 });
                  setPage(1);
                }}
              />
            </div>
          }
          onSearch={(next) => {
            updateListState({ keyword: next });
            setPage(1);
          }}
          onReset={handleResetAll}
        />
      }
    >
      <StandardDataTable<Survey>
        accessibleLabel="설문 조사 목록"
        columns={columns}
        keyField="srvySn"
        data={rows}
        loading={isPending || isClamping}
        refreshing={isPlaceholderData && isFetching}
        error={isError ? error : null}
        onRetry={() => void refetch()}
        onRowClick={(item) => router.push(`/survey/${item.srvySn}`)}
        rowActionLabel={(item) => `${item.srvyTtl || `${item.srvySn}번`} 설문 ${rowAction(item)}`}
        rowActionText={rowAction}
        emptyMessage={emptyResultMessage(
          keyword,
          status !== 'ALL' || unrespondedOnly ? '선택한 조건에 맞는 설문 조사가 없습니다.' : '등록된 설문 조사가 없습니다.',
        )}
        pagination={{
          currentPage: page,
          totalPages: data?.totalPage ?? 0,
          pageSize,
          pageSizeOptions: [...PAGE_SIZE_OPTIONS],
          onPageChange: (next) => setPage(next),
          onPageSizeChange: (size) => {
            updateListState({ pageSize: size });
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
    </WorkListPage>
  );
}
