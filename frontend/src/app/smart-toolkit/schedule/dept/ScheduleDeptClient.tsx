'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResultSort } from '@/app/components/patterns/result-sort';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { useToast } from '@/app/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { todayStorageYmd, toDisplayYmd } from '@/lib/format-date';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { getDeptScheduleList } from '@/services/business/schedule/deptScheduleService';
import type { DeptSchedule } from '@/types/business/schedule';
import { ScheduleCreateDialog } from '@/components/business/schedule/ScheduleCreateDialog';
import { ScheduleDeleteDialog, ScheduleEditDialog, useScheduleEditor } from '@/components/business/schedule/ScheduleEditor';
import { ScheduleWhen } from '@/components/business/schedule/ScheduleDetail';
import { SCHEDULE_LIST_ROOT, invalidateSchedules } from '../schedule-query-keys';

const SCHEDULE_DEPT_DEFAULTS = {
  schdlNm: '',
  startDate: '',
  endDate: '',
  sortDir: 'asc',
  page: 1,
  pageUnit: 10,
};

const ymdToDateInput = (ymd: string) =>
  ymd.length === 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : '';
const dateInputToYmd = (value: string) => value.replace(/-/g, '');

export default function ScheduleDeptClient() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user, loading: permissionPending } = useAuth();
  const canReadSchedules = canPermission(user, 'SCHEDULE_READ');
  const canCreateSchedule = canPermission(user, 'SCHEDULE_CREATE');
  const authKey = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canReadSchedules ? '1' : '0'}`;

  const keywordInputRef = useRef<HTMLInputElement>(null);
  const startDateInputId = useId();
  const endDateInputId = useId();
  const rangeErrorId = useId();
  const [resetToken, setResetToken] = useState(0);

  const [listState, updateListState] = useSessionListState('schedule-dept-list', SCHEDULE_DEPT_DEFAULTS);
  const appliedKeyword = listState.schdlNm;
  const appliedStartDate = listState.startDate;
  const appliedEndDate = listState.endDate;
  const appliedSortDir: 'asc' | 'desc' = listState.sortDir === 'desc' ? 'desc' : 'asc';
  const page = listState.page;
  const pageUnit = listState.pageUnit;

  const { draft, isDirty: isDraftDirty, updateDraft, resetDraft } = useFilterDraft({
    startDate: appliedStartDate,
    endDate: appliedEndDate,
  });

  const scheduleQuery = useQuery({
    queryKey: [...SCHEDULE_LIST_ROOT, 'dept', authKey, appliedKeyword, appliedStartDate, appliedEndDate, appliedSortDir, page, pageUnit],
    enabled: !permissionPending && canReadSchedules,
    // 같은 권한 버전 안의 페이지 전환만 직전 데이터를 자리표시로 남긴다.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey?.[2] === authKey ? prev : undefined),
    queryFn: () =>
      getDeptScheduleList({
        page,
        size: pageUnit,
        schdlNm: appliedKeyword,
        ...(appliedStartDate ? { startDate: appliedStartDate } : {}),
        ...(appliedEndDate ? { endDate: appliedEndDate } : {}),
        ...(appliedSortDir === 'desc' ? { sortBy: 'schdlBgngYmd', sortDir: 'desc' } : {}),
      }),
  });
  const {
    data: schedulePageData,
    isPending,
    isError,
    error: queryError,
    refetch,
    isPlaceholderData,
    isFetching,
  } = scheduleQuery;
  const effectiveSize = schedulePageData && schedulePageData.size > 0 ? schedulePageData.size : pageUnit;
  const recovering = useQueryPageClamp({
    query: scheduleQuery,
    page,
    size: effectiveSize,
    enabled: !permissionPending && canReadSchedules && !isError,
    keyForPage: (nextPage) => [...SCHEDULE_LIST_ROOT, 'dept', authKey, appliedKeyword, appliedStartDate, appliedEndDate, appliedSortDir, nextPage, pageUnit],
    onPageChange: (nextPage) => updateListState({ page: nextPage }),
  });

  const schedules: DeptSchedule[] = canReadSchedules ? (schedulePageData?.list ?? []) : [];
  const total = schedulePageData?.total ?? 0;
  const totalPages = Math.max(1, schedulePageData?.totalPage ?? Math.ceil(total / effectiveSize));

  const handleSubmitFilters = (keyword: string) => {
    if (!canReadSchedules) return;
    if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) {
      toast('종료일은 시작일보다 빠를 수 없습니다.', 'error');
      return;
    }
    updateListState({
      schdlNm: keyword,
      startDate: draft.startDate,
      endDate: draft.endDate,
      page: 1,
    });
  };

  const handleResetFilters = () => {
    updateListState({
      schdlNm: '',
      startDate: '',
      endDate: '',
      sortDir: 'asc',
      page: 1,
    });
    resetDraft({ startDate: '', endDate: '' });
    setResetToken((prev) => prev + 1);
  };

  const refresh = () => invalidateSchedules(queryClient);
  const editor = useScheduleEditor({ departmentOnly: true, onChanged: refresh });
  const [createYmd, setCreateYmd] = useState<string | null>(null);
  const isBusy = editor.pendingAction !== null || editor.editing !== null || editor.removing !== null || createYmd !== null;

  // 403 은 다시 시도해도 풀리지 않으므로 ErrorStateDisplay 가 재시도 단추를 숨기게 한다.
  const fetchForbidden = isError && getHttpStatus(queryError) === 403;

  const advancedAppliedCount = (appliedStartDate ? 1 : 0) + (appliedEndDate ? 1 : 0);
  const periodApplied = Boolean(appliedStartDate || appliedEndDate);
  const isDraftRangeInvalid = Boolean(draft.startDate && draft.endDate && draft.endDate < draft.startDate);

  const activeFilterChips: ActiveFilterChip[] = [];
  if (appliedKeyword.trim()) {
    activeFilterChips.push({
      id: 'keyword',
      label: `일정명: ${appliedKeyword.trim()}`,
      onClear: () => updateListState({ schdlNm: '', page: 1 }),
    });
  }
  if (appliedStartDate) {
    activeFilterChips.push({
      id: 'startDate',
      label: `조회 시작일: ${toDisplayYmd(appliedStartDate)}`,
      onClear: () => updateListState({ startDate: '', page: 1 }),
    });
  }
  if (appliedEndDate) {
    activeFilterChips.push({
      id: 'endDate',
      label: `조회 종료일: ${toDisplayYmd(appliedEndDate)}`,
      onClear: () => updateListState({ endDate: '', page: 1 }),
    });
  }

  const columns: Column<DeptSchedule>[] = [
    {
      header: '일정명',
      accessor: (schedule) => (
        <Link
          href={`/smart-toolkit/schedule/${schedule.schdlSn}`}
          className="font-bold text-foreground transition-colors hover:text-primary hover:underline"
        >
          {schedule.psnSeCd === '2' && <span className="mr-2 text-xs text-muted-foreground">부서 공식 일정</span>}
          {schedule.schdlNm}
        </Link>
      ),
      className: 'min-w-36',
    },
    {
      header: '일시',
      accessor: (schedule) => (
        <span className="font-medium">
          <ScheduleWhen schedule={schedule} />
        </span>
      ),
    },
    {
      header: '장소',
      accessor: (schedule) => (
        <span className="text-sm font-medium text-muted-foreground">{schedule.schdlPlcNm || '-'}</span>
      ),
    },
    {
      header: '관리',
      accessor: (schedule) => {
        const isDeleting = editor.pendingAction?.type === 'delete' && editor.pendingAction.id === schedule.schdlSn;
        return (
          <div className="flex justify-center gap-1">
            {editor.canEdit(schedule) && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => { void editor.openEdit(schedule); }}
                disabled={isBusy}
                aria-busy={editor.pendingAction?.type === 'open' && editor.pendingAction.id === schedule.schdlSn || undefined}
                aria-label={`${schedule.schdlNm || '일정'} 수정`}
                className="rounded-lg hover:bg-primary/10"
              >
                <Pencil className="h-4 w-4 text-primary" />
              </Button>
            )}
            {editor.canRemove(schedule) && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => { void editor.handleRemove(schedule); }}
                disabled={isBusy}
                aria-busy={isDeleting || undefined}
                aria-label={isDeleting ? `${schedule.schdlNm || '일정'} 삭제 중` : `${schedule.schdlNm || '일정'} 삭제`}
                className="rounded-lg hover:bg-destructive/10"
              >
                {isDeleting
                  ? <Loader2 className="h-4 w-4 animate-spin text-destructive-emphasis" aria-hidden="true" />
                  : <Trash2 className="h-4 w-4 text-destructive-emphasis" aria-hidden="true" />}
              </Button>
            )}
          </div>
        );
      },
      className: 'w-28 text-center',
    },
  ];

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (periodApplied) {
    recoveryActions.push({
      id: 'clear-period',
      label: '기간 제한 해제',
      onClick: () => {
        updateDraft({ startDate: '', endDate: '' });
        updateListState({ startDate: '', endDate: '', page: 1 });
      },
    });
  }
  const hasAnyFilter = Boolean(appliedKeyword.trim()) || periodApplied;
  const isEmptyRefreshing = isPlaceholderData && isFetching && schedules.length === 0;
  const showEmptyRecovery = !permissionPending && canReadSchedules && !isPending && !isEmptyRefreshing && !recovering && !isError
    && schedules.length === 0 && hasAnyFilter;

  return (
    <>
      <WorkListPage
        title="부서 일정 관리"
        description="소속 부서에 공유된 일정을 조회·관리합니다."
        breadcrumbItems={[{ label: '일정', href: '/smart-toolkit/schedule' }, { label: '부서 일정 관리' }]}
        filterStateKey="schedule-dept"
        activeFilters={canReadSchedules ? activeFilterChips : undefined}
        totalCount={!canReadSchedules || isError || schedulePageData === undefined ? undefined : total}
        actions={canCreateSchedule ? (
          <Button
            size="sm"
            onClick={() => setCreateYmd(todayStorageYmd())}
            disabled={isBusy}
          >
            <Plus className="size-4" aria-hidden="true" />
            일정 등록
          </Button>
        ) : undefined}
        filter={canReadSchedules ? (
          <KeywordFilter
            label="일정명"
            landmarkLabel="부서 일정 조회 조건"
            placeholder="일정명으로 검색하세요"
            value={appliedKeyword}
            resetToken={resetToken}
            inputRef={keywordInputRef}
            onSearch={handleSubmitFilters}
            onReset={handleResetFilters}
            clearable
            resetOnEscape
            showDraftNotice
            isDirty={isDraftDirty}
            advancedAppliedCount={advancedAppliedCount}
            advanced={
              <>
                <div className="flex items-center gap-2">
                  <label htmlFor={startDateInputId} className="whitespace-nowrap text-xs font-semibold text-foreground">
                    조회 시작일
                  </label>
                  <Input
                    id={startDateInputId}
                    type="date"
                    aria-invalid={isDraftRangeInvalid || undefined}
                    aria-describedby={isDraftRangeInvalid ? rangeErrorId : undefined}
                    value={ymdToDateInput(draft.startDate)}
                    onChange={(event) => updateDraft({ startDate: dateInputToYmd(event.target.value) })}
                    className="h-[var(--control-h)] w-40"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label htmlFor={endDateInputId} className="whitespace-nowrap text-xs font-semibold text-foreground">
                    조회 종료일
                  </label>
                  <Input
                    id={endDateInputId}
                    type="date"
                    aria-invalid={isDraftRangeInvalid || undefined}
                    aria-describedby={isDraftRangeInvalid ? rangeErrorId : undefined}
                    value={ymdToDateInput(draft.endDate)}
                    onChange={(event) => updateDraft({ endDate: dateInputToYmd(event.target.value) })}
                    className="h-[var(--control-h)] w-40"
                  />
                </div>
                {isDraftRangeInvalid && (
                  <p id={rangeErrorId} role="alert" className="text-xs font-medium text-destructive-emphasis">
                    종료일은 시작일보다 빠를 수 없습니다.
                  </p>
                )}
              </>
            }
          />
        ) : undefined}
        toolbarActions={canReadSchedules ? (
          <ResultSort
            label="정렬 기준"
            value={appliedSortDir}
            options={[
              { value: 'asc', label: '시작일 빠른 순' },
              { value: 'desc', label: '시작일 최신 순' },
            ]}
            onChange={(sortDir) => updateListState({ sortDir, page: 1 })}
          />
        ) : undefined}
      >
        {!permissionPending && !canReadSchedules ? (
          <p role="status" className="rounded-md border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
            부서 일정 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
          </p>
        ) : (
          <div className="space-y-3">
            <StandardDataTable
              columns={columns}
              data={schedules}
              accessibleLabel="부서 일정 목록"
              keyField="schdlSn"
              loading={permissionPending || isPending || isEmptyRefreshing || recovering}
              refreshing={isPlaceholderData && isFetching}
              emptyMessage={emptyResultMessage(appliedKeyword, '등록된 부서 일정이 존재하지 않습니다.', periodApplied)}
              error={isError ? queryError : null}
              onRetry={fetchForbidden ? undefined : () => void refetch()}
              pagination={{
                currentPage: page,
                totalPages,
                onPageChange: (nextPage) => updateListState({ page: nextPage }),
                pageSize: pageUnit,
                onPageSizeChange: (nextSize) => updateListState({ pageUnit: nextSize, page: 1 }),
              }}
            />
            {showEmptyRecovery && (
              <EmptyRecoveryBar
                actions={recoveryActions}
                onResetAll={handleResetFilters}
                focusTargetRef={keywordInputRef}
              />
            )}
          </div>
        )}
      </WorkListPage>

      <ScheduleEditDialog editor={editor} />
      <ScheduleDeleteDialog editor={editor} />
      <ScheduleCreateDialog defaultYmd={createYmd} departmentOnly onClose={() => setCreateYmd(null)} onCreated={refresh} />
    </>
  );
}
