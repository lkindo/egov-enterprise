'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Check, ChevronDown, Folder, FolderCog, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import { deptAdminService } from '@/services/foundation/system/DeptAdminService';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { DeptJobForm, PRIORITY_LABEL, type DeptJobFormValues } from '@/components/business/deptJob/DeptJobForm';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { DeptJobBoxManageDialog } from '@/components/business/deptJob/DeptJobBoxManageDialog';
import { useWorkHubTabStrip } from '@/components/business/work-hub/work-hub-tabs';
import {
  DEPT_JOB_STATUS_OPTIONS,
  DeptJobDeadline,
  DeptJobStatusBadge,
} from '@/components/business/deptJob/dept-job-status';
import { DeptJobFilterBar } from '@/components/business/deptJob/DeptJobFilterBar';
import {
  DEPT_JOB_LIST_DEFAULTS,
  DEPT_JOB_SORT_OPTIONS,
  UNASSIGNED_BOX_SN,
  defaultSortLabel,
  isDraftDirty,
  normalizeListStatus,
  normalizePriorityFilter,
  normalizeSearchCondition,
  normalizeTaskStatusFilter,
  parseDeptJobSortKey,
  searchConditionLabel,
  type DeptJobDraftFilters,
} from '@/components/business/deptJob/dept-job-list-state';
import { type DeptJobBxVO, type DeptJobStatusCode, type DeptJobVO } from '@/types/business/deptJob';
import { failureMessage } from '@/lib/safe-error-log';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { cn } from '@/lib/utils';

export interface DeptJobListSectionProps {
  breadcrumbItems?: { label: string }[];
  /** 조회조건 접힘 상태 저장 키(A1 G2). 화면마다 달라야 하므로 소비자가 명시한다. */
  filterStateKey?: string;
}

const DEFAULT_BREADCRUMB_ITEMS = [{ label: '나의 업무' }, { label: '업무 관리' }];

export function DeptJobListSection({
  breadcrumbItems = DEFAULT_BREADCRUMB_ITEMS,
  filterStateKey = 'dept-job',
}: DeptJobListSectionProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const tabs = useWorkHubTabStrip('/smart-toolkit/dept-job');

  const [listState, updateListState] = useSessionListState(`dept-job-list:${filterStateKey}`, DEPT_JOB_LIST_DEFAULTS);
  const searchKeyword = listState.searchKeyword;
  const searchCondition = normalizeSearchCondition(listState.searchCondition);
  const jobPage = listState.jobPage;
  const jobScope: 'mine' | 'dept' = listState.jobScope === 'dept' ? 'dept' : 'mine';
  const jobStatus = normalizeListStatus(listState.jobStatus);
  const pageUnit = listState.pageUnit;
  const deptTaskBoxSn = listState.deptTaskBoxSn;
  const deptId = jobScope === 'dept' ? listState.deptId : '';
  const urgentOnly = listState.urgentOnly === 1;
  const priority = normalizePriorityFilter(listState.priority);
  const taskStatus = normalizeTaskStatusFilter(listState.taskStatus, jobStatus);
  const sortKey = listState.sortKey;
  const parsedSort = parseDeptJobSortKey(sortKey);

  // 입력·선택 초안(명시 제출 전까지 조회를 보내지 않는다).
  const [draft, setDraft] = useState<DeptJobDraftFilters>({
    searchKeyword,
    searchCondition,
    deptTaskBoxSn,
    deptId,
    priority,
    taskStatus,
  });
  // 필드별로 직전 적용값과 비교해 바뀐 축만 초안에 반영한다(칩 하나 해제·범위 전환 시 다른 미제출 초안은 유지).
  const [prevApplied, setPrevApplied] = useState<DeptJobDraftFilters>({
    searchKeyword,
    searchCondition,
    deptTaskBoxSn,
    deptId,
    priority,
    taskStatus,
  });
  if (
    prevApplied.searchKeyword !== searchKeyword
    || prevApplied.searchCondition !== searchCondition
    || prevApplied.deptTaskBoxSn !== deptTaskBoxSn
    || prevApplied.deptId !== deptId
    || prevApplied.priority !== priority
    || prevApplied.taskStatus !== taskStatus
  ) {
    const patch: Partial<DeptJobDraftFilters> = {};
    if (prevApplied.searchKeyword !== searchKeyword) patch.searchKeyword = searchKeyword;
    if (prevApplied.searchCondition !== searchCondition) patch.searchCondition = searchCondition;
    if (prevApplied.deptTaskBoxSn !== deptTaskBoxSn) patch.deptTaskBoxSn = deptTaskBoxSn;
    if (prevApplied.deptId !== deptId) patch.deptId = deptId;
    if (prevApplied.priority !== priority) patch.priority = priority;
    if (prevApplied.taskStatus !== taskStatus) patch.taskStatus = taskStatus;
    setPrevApplied({ searchKeyword, searchCondition, deptTaskBoxSn, deptId, priority, taskStatus });
    setDraft((prev) => ({ ...prev, ...patch }));
  }

  // 선택한 업무함 표시명 캐시(등록 모달 프리필·칩·트리거에서 사용).
  const [boxLabelCache, setBoxLabelCache] = useState<Record<number, string>>({});

  const [isJobModalOpen, setJobModalOpen] = useState(false);
  const [jobDirty, setJobDirty] = useState(false);
  const [jobFormPending, setJobFormPending] = useState(false);
  const [jobAction, setJobAction] = useState<{ type: 'save' | 'delete' | 'status'; id?: number } | null>(null);
  const [statusMenuSn, setStatusMenuSn] = useState<number | null>(null);
  const jobActionPendingRef = React.useRef(false);
  const isJobSavePending = jobAction?.type === 'save' || jobFormPending;
  const confirm = useConfirm();
  const { user } = useAuth();
  const canCreateJob = canPermission(user, 'DEPT_JOB_CREATE');
  const canUpdateJob = canPermission(user, 'DEPT_JOB_UPDATE');
  const canUpdateAll = canPermission(user, 'DEPT_JOB_UPDATE_ALL');
  const canManageBoxes = canPermission(user, 'DEPT_BOX_READ');
  const canReadDepts = canPermission(user, 'DEPT_READ');
  const [boxManageOpen, setBoxManageOpen] = useState(false);
  const { toast } = useToast();

  const closeJobModal = React.useCallback(() => {
    setJobModalOpen(false);
    setJobDirty(false);
    setJobFormPending(false);
  }, []);
  if (!canCreateJob && isJobModalOpen) closeJobModal();

  const confirmCloseJob = useDirtyCloseGuard(jobDirty, closeJobModal);
  const requestCloseJob = React.useCallback(() => {
    if (isJobSavePending) return;
    confirmCloseJob();
  }, [isJobSavePending, confirmCloseJob]);
  const handleJobEditState = React.useCallback((s: { dirty: boolean; pending: boolean }) => {
    setJobDirty(s.dirty);
    setJobFormPending(s.pending);
  }, []);

  // 관리자 부서 필터용 조직도(권한과 부서 전체 범위일 때만 조회).
  const { data: deptTree } = useQuery({
    queryKey: ['dept-tree-for-job-filter'],
    queryFn: ({ signal }) => deptAdminService.getDeptTree(undefined, { signal, suppressErrorToast: true }),
    enabled: canUpdateAll && canReadDepts && jobScope === 'dept',
    staleTime: 5 * 60_000,
  });
  const departments = deptTree ?? [];

  // sessionStorage 에 저장된 업무함 번호가 삭제됐거나 권한이 회수됐으면(404/403) 조용히 0건을 띄우지 않고 해제한다.
  const { data: storedBox, error: storedBoxError } = useQuery({
    queryKey: deptJobKeys.boxDetail(deptTaskBoxSn),
    queryFn: ({ signal }) =>
      deptJobUserService.getDeptJobBox(deptTaskBoxSn, { assignableOnly: true, signal, suppressErrorToast: true }),
    enabled: deptTaskBoxSn > 0 && canManageBoxes,
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (deptTaskBoxSn <= 0 || !storedBoxError) return;
    const status = getHttpStatus(storedBoxError);
    if (status === 404 || status === 403) {
      updateListState({ deptTaskBoxSn: 0, jobPage: 1 });
      toast('선택한 업무함을 찾을 수 없어 조건을 해제했습니다.', 'info');
    }
  }, [deptTaskBoxSn, storedBoxError, toast, updateListState]);

  const effectiveDeptId = canUpdateAll && jobScope === 'dept' ? deptId : '';
  const {
    data: jobData,
    isPending: isJobLoading,
    isError: isJobError,
    error: jobError,
    refetch: refetchJobs,
    isPlaceholderData,
    isFetching,
  } = useQuery({
    queryKey: deptJobKeys.jobs(searchKeyword, jobPage, jobScope, pageUnit, jobStatus, {
      searchCondition,
      deptTaskBoxSn,
      deptId: effectiveDeptId,
      urgentOnly,
      priority,
      taskStatus,
      sortKey,
    }),
    queryFn: () =>
      deptJobUserService.getDeptJobList({
        searchCondition,
        searchWrd: searchKeyword,
        page: jobPage,
        size: pageUnit,
        scope: jobScope,
        status: jobStatus,
        ...(deptTaskBoxSn === UNASSIGNED_BOX_SN ? { unassignedBox: true } : {}),
        ...(deptTaskBoxSn > 0 ? { deptTaskBoxSn } : {}),
        ...(effectiveDeptId && deptTaskBoxSn !== UNASSIGNED_BOX_SN ? { deptId: effectiveDeptId } : {}),
        ...(urgentOnly ? { dueState: 'urgent' } : {}),
        ...(priority ? { priority } : {}),
        ...(taskStatus ? { taskStatus } : {}),
        ...(parsedSort.sortBy ? { sortBy: parsedSort.sortBy, sortDir: parsedSort.sortDir } : {}),
      }),
  });
  const jobs = jobData?.list || [];
  const jobTotalPages = jobData?.totalPage ?? 1;

  const rememberBoxMeta = React.useCallback((meta?: DeptJobBxVO | null) => {
    if (!meta || typeof meta.deptTaskBoxSn !== 'number' || !meta.deptTaskBoxNm) return;
    const sn = meta.deptTaskBoxSn;
    const name = meta.deptTaskBoxNm;
    setBoxLabelCache((prev) => (prev[sn] === name ? prev : { ...prev, [sn]: name }));
  }, []);

  const handleSubmitFilters = () => {
    const nextBoxSn = draft.deptTaskBoxSn;
    const nextDeptId = nextBoxSn === UNASSIGNED_BOX_SN ? '' : (canUpdateAll && jobScope === 'dept' ? draft.deptId : '');
    updateListState({
      searchKeyword: draft.searchKeyword.trim(),
      searchCondition: draft.searchCondition,
      deptTaskBoxSn: nextBoxSn,
      deptId: nextDeptId,
      priority: draft.priority,
      taskStatus: jobStatus === 'done' ? '' : draft.taskStatus,
      jobPage: 1,
    });
  };

  const handleResetAllFilters = () => {
    updateListState({
      searchKeyword: '',
      searchCondition: '0',
      jobPage: 1,
      jobScope: 'mine',
      jobStatus: 'open',
      deptTaskBoxSn: 0,
      deptId: '',
      urgentOnly: 0,
      priority: '',
      taskStatus: '',
      sortKey: '',
    });
    setDraft({
      searchKeyword: '',
      searchCondition: '0',
      deptTaskBoxSn: 0,
      deptId: '',
      priority: '',
      taskStatus: '',
    });
  };

  const handleFilterByBox = React.useCallback((item: DeptJobVO) => {
    if (typeof item.deptTaskBoxSn !== 'number') return;
    if (item.deptTaskBoxNm) {
      setBoxLabelCache((prev) => (prev[item.deptTaskBoxSn!] === item.deptTaskBoxNm ? prev : { ...prev, [item.deptTaskBoxSn!]: item.deptTaskBoxNm! }));
    }
    updateListState({ deptTaskBoxSn: item.deptTaskBoxSn, deptId: '', jobPage: 1 });
    toast(`'${item.deptTaskBoxNm || `업무함 #${item.deptTaskBoxSn}`}' 업무함으로 좁혔습니다.`, 'info');
  }, [toast, updateListState]);

  const handleSubmitJob = async (values: DeptJobFormValues) => {
    // 이 섹션의 write 는 등록·상태 변경·삭제 셋이며 같은 `['work-jobs']` 를 무효화하므로 상호 잠근다.
    if (jobActionPendingRef.current) return;
    jobActionPendingRef.current = true;
    setJobAction({ type: 'save' });
    try {
      await deptJobUserService.createDeptJob(values);
      toast('업무가 등록되었습니다.', 'success');
      closeJobModal();
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      const assignee = values.picId?.trim();
      if (jobScope === 'mine' && assignee && assignee !== user?.esntlId) {
        toast('담당자를 다른 사람으로 지정해 「내 업무」 목록에는 보이지 않습니다. 「부서 전체」로 바꾸면 확인할 수 있습니다.', 'info');
      }
    } catch (error) {
      if (extractFieldErrors(error)) throw error;
      toast(failureMessage(error, '업무 등록에 실패했습니다.'), 'error');
    } finally {
      jobActionPendingRef.current = false;
      setJobAction(null);
    }
  };

  /** 상태 변경(행 단추·인라인 3상태 메뉴 공용). */
  const handleChangeStatus = async (item: DeptJobVO, next: DeptJobStatusCode) => {
    if (jobActionPendingRef.current || item.deptTaskSttsCd === next) {
      setStatusMenuSn(null);
      return;
    }
    setStatusMenuSn(null);
    jobActionPendingRef.current = true;
    setJobAction({ type: 'status', id: item.deptTaskSn });
    try {
      if (item.version == null) throw new Error('업무 정보를 다시 불러옵니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.');
      await deptJobUserService.changeDeptJobStatus(item.deptTaskSn, next, item.version);
      const nextLabel = DEPT_JOB_STATUS_OPTIONS.find((opt) => opt.value === next)?.label ?? next;
      toast(
        next === 'DONE'
          ? `'${item.deptTaskNm || '제목 없음'}' 업무를 완료했습니다. 완료 목록에서 되돌릴 수 있습니다.`
          : `'${item.deptTaskNm || '제목 없음'}' 업무의 상태를 '${nextLabel}'(으)로 바꿨습니다.`,
        'success',
      );
      if (jobStatus !== 'all' && next === 'DONE' && jobStatus === 'open' && jobs.length <= 1 && jobPage > 1) {
        updateListState({ jobPage: jobPage - 1 });
      } else if (jobStatus === 'done' && next !== 'DONE' && jobs.length <= 1 && jobPage > 1) {
        updateListState({ jobPage: jobPage - 1 });
      }
    } catch (error) {
      toast(extractErrorMessage(error, '상태를 바꾸지 못했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.'), 'error');
    } finally {
      void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(item.deptTaskSn) });
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      jobActionPendingRef.current = false;
      setJobAction(null);
    }
  };

  const handleDeleteJob = async (item: { deptTaskSn: number; deptTaskNm?: string | null }) => {
    if (jobActionPendingRef.current) return;
    jobActionPendingRef.current = true;
    setJobAction({ type: 'delete', id: item.deptTaskSn });
    try {
      const ok = await confirm({
        title: '업무 삭제',
        message: `'${item.deptTaskNm || '제목 없음'}' 업무를 삭제하시겠습니까? 댓글도 함께 지워지며, 삭제한 업무는 되돌릴 수 없습니다.`,
        variant: 'destructive',
        confirmText: '삭제',
      });
      if (!ok) return;
      await deptJobUserService.deleteDeptJob(item.deptTaskSn);
      toast('업무가 삭제되었습니다.', 'success');
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
    } catch {
      toast('삭제에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.', 'error');
    } finally {
      jobActionPendingRef.current = false;
      setJobAction(null);
    }
  };

  const appliedBoxLabel =
    deptTaskBoxSn > 0
      ? boxLabelCache[deptTaskBoxSn] ?? storedBox?.deptTaskBoxNm ?? undefined
      : undefined;

  const draftBoxLabel =
    draft.deptTaskBoxSn > 0
      ? boxLabelCache[draft.deptTaskBoxSn]
        ?? (draft.deptTaskBoxSn === deptTaskBoxSn ? storedBox?.deptTaskBoxNm : undefined)
        ?? undefined
      : undefined;

  const activeBoxLabel =
    deptTaskBoxSn === UNASSIGNED_BOX_SN
      ? '업무함 미지정'
      : deptTaskBoxSn > 0
        ? appliedBoxLabel || `업무함 #${deptTaskBoxSn}`
        : '';

  const advancedAppliedCount =
    (effectiveDeptId ? 1 : 0)
    + (deptTaskBoxSn !== 0 ? 1 : 0)
    + (priority ? 1 : 0)
    + (taskStatus ? 1 : 0);

  // 접힌 조회조건 바 아래에 노출되는 요약 칩. 해제 시 결과가 줄어드는 범위·상태는 제외한다.
  const activeFilterChips: ActiveFilterChip[] = [];
  if (effectiveDeptId) {
    const deptName = departments.find((dept) => dept.ognzId === effectiveDeptId)?.ognzNm || effectiveDeptId;
    activeFilterChips.push({
      id: 'dept',
      label: `부서: ${deptName}`,
      onClear: () => updateListState({ deptId: '', jobPage: 1 }),
    });
  }
  if (activeBoxLabel) {
    activeFilterChips.push({
      id: 'box',
      label: `업무함: ${activeBoxLabel}`,
      onClear: () => updateListState({ deptTaskBoxSn: 0, jobPage: 1 }),
    });
  }
  if (urgentOnly) {
    activeFilterChips.push({
      id: 'urgent',
      label: '기한 지남·임박만',
      onClear: () => updateListState({ urgentOnly: 0, jobPage: 1 }),
    });
  }
  if (priority) {
    activeFilterChips.push({
      id: 'priority',
      label: `우선순위: ${PRIORITY_LABEL[priority] ?? priority}`,
      onClear: () => updateListState({ priority: '', jobPage: 1 }),
    });
  }
  if (taskStatus) {
    const label = DEPT_JOB_STATUS_OPTIONS.find((opt) => opt.value === taskStatus)?.label ?? taskStatus;
    activeFilterChips.push({
      id: 'taskStatus',
      label: `세부 상태: ${label}`,
      onClear: () => updateListState({ taskStatus: '', jobPage: 1 }),
    });
  }
  if (searchKeyword.trim()) {
    activeFilterChips.push({
      id: 'keyword',
      label: `${searchConditionLabel(searchCondition)}: ${searchKeyword.trim()}`,
      onClear: () => updateListState({ searchKeyword: '', jobPage: 1 }),
    });
  }

  const jobColumns: Column<DeptJobVO>[] = [
    {
      header: '업무명',
      accessor: (item) => (
        <div className="flex flex-col gap-1 py-1">
          <Link
            href={`/smart-toolkit/dept-job/${item.deptTaskSn}`}
            className="w-fit max-w-full text-sm font-bold tracking-tight text-foreground transition-colors hover:text-primary hover:underline"
          >
            {item.deptTaskNm}
          </Link>
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {typeof item.deptTaskBoxSn === 'number' ? (
              <button
                type="button"
                onClick={() => handleFilterByBox(item)}
                className={cn(
                  'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-semibold transition-colors',
                  'hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
                  deptTaskBoxSn === item.deptTaskBoxSn
                    ? 'border-primary/50 bg-primary/10 font-bold text-foreground'
                    : 'border-border bg-muted/60 text-foreground',
                )}
              >
                <Folder className="size-3 shrink-0" aria-hidden="true" />
                {item.deptTaskBoxNm || `업무함 #${item.deptTaskBoxSn}`}
              </button>
            ) : (
              <span className="font-semibold text-muted-foreground">업무함 미지정</span>
            )}
            {item.prrtyRnk === '1' && (
              <Badge size="sm" variant="destructive-soft" className="font-bold">높음</Badge>
            )}
            {item.prrtyRnk === '3' && (
              <span className="font-medium text-muted-foreground">낮음</span>
            )}
          </span>
        </div>
      ),
      className: 'min-w-44',
    },
    {
      header: '담당자',
      accessor: (item) => <span className="text-xs font-bold tracking-tight text-muted-foreground">{item.picNm || '미지정'}</span>,
      className: 'w-28',
    },
    {
      header: '상태',
      accessor: (item) => {
        if (!(canUpdateJob && item.editable)) {
          return <DeptJobStatusBadge code={item.deptTaskSttsCd} />;
        }
        const currentLabel = DEPT_JOB_STATUS_OPTIONS.find((opt) => opt.value === item.deptTaskSttsCd)?.label ?? '-';
        return (
          <Popover open={statusMenuSn === item.deptTaskSn} onOpenChange={(open) => setStatusMenuSn(open ? item.deptTaskSn : null)}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={jobAction !== null}
                aria-haspopup="menu"
                aria-expanded={statusMenuSn === item.deptTaskSn}
                aria-label={`${item.deptTaskNm || '업무'} 상태 변경 (현재 ${currentLabel})`}
                className="inline-flex items-center gap-0.5 rounded focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <DeptJobStatusBadge code={item.deptTaskSttsCd} />
                <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-36 p-1">
              <div role="menu" aria-label="업무 상태 선택" className="flex flex-col gap-0.5">
                {DEPT_JOB_STATUS_OPTIONS.map((opt) => {
                  const selected = item.deptTaskSttsCd === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => void handleChangeStatus(item, opt.value)}
                      className={cn(
                        'flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted hover:text-foreground',
                        selected ? 'bg-primary/10 font-bold text-foreground' : 'font-medium text-foreground',
                      )}
                    >
                      <span>{opt.label}</span>
                      {selected && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </PopoverContent>
          </Popover>
        );
      },
      className: 'w-28',
    },
    {
      header: '마감일',
      accessor: (item) => <DeptJobDeadline job={item} />,
      className: 'w-44',
    },
    {
      header: '관리',
      accessor: (item) => (
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-[var(--control-h)] font-bold"
            aria-label={`${item.deptTaskNm || '업무'} 상세 보기`}
            disabled={jobAction !== null}
            onClick={() => router.push(`/smart-toolkit/dept-job/${item.deptTaskSn}`)}
          >
            상세
          </Button>
          {canUpdateJob && item.editable ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-[var(--control-h)] font-bold"
              aria-label={`${item.deptTaskNm || '업무'} ${item.deptTaskSttsCd === 'DONE' ? '완료 취소' : '완료'}`}
              aria-busy={jobAction?.type === 'status' && jobAction.id === item.deptTaskSn || undefined}
              disabled={jobAction !== null}
              onClick={() => void handleChangeStatus(item, item.deptTaskSttsCd === 'DONE' ? 'DOING' : 'DONE')}
            >
              {item.deptTaskSttsCd === 'DONE' ? '완료 취소' : '완료'}
            </Button>
          ) : null}
          {item.deletable ? (
            <Button
              variant="ghost"
              size="sm"
              data-testid="job-delete"
              aria-label={`${item.deptTaskNm || '업무'} ${jobAction?.type === 'delete' && jobAction.id === item.deptTaskSn ? '삭제 중' : '삭제'}`}
              aria-busy={jobAction?.type === 'delete' && jobAction.id === item.deptTaskSn || undefined}
              disabled={jobAction !== null}
              className="h-[var(--control-h)] px-3 font-bold text-destructive-emphasis hover:bg-destructive hover:text-destructive-foreground"
              onClick={() => void handleDeleteJob(item)}
            >
              삭제
            </Button>
          ) : null}
        </div>
      ),
      className: 'w-52 text-right',
    },
  ];

  const statusWord = jobStatus === 'open' ? '미완료 ' : jobStatus === 'done' ? '완료한 ' : '';
  const hasAnyFilter = Boolean(
    searchKeyword.trim()
    || effectiveDeptId
    || deptTaskBoxSn !== 0
    || urgentOnly
    || priority
    || taskStatus
    || jobScope === 'mine'
    || jobStatus !== 'all',
  );
  const emptyMessage = searchKeyword.trim()
    ? emptyResultMessage(searchKeyword, '검색 결과가 없습니다.')
    : hasAnyFilter
      ? `현재 조회 조건에 맞는 ${statusWord}업무가 없습니다.`
      : '등록된 업무가 없습니다.';

  const showEmptyRecovery = !isJobLoading && !isJobError && jobs.length === 0 && hasAnyFilter;
  const canPrefillBox = deptTaskBoxSn > 0 && Boolean(appliedBoxLabel);

  const jobTable = (
    <div className="space-y-3">
      <StandardDataTable
        columns={jobColumns}
        data={jobs}
        accessibleLabel="부서 업무 목록"
        loading={isJobLoading}
        refreshing={isPlaceholderData && isFetching}
        emptyMessage={emptyMessage}
        error={isJobError ? (jobError instanceof Error ? jobError : new Error('업무 목록을 불러오지 못했습니다.')) : null}
        onRetry={() => void refetchJobs()}
        pagination={{
          currentPage: jobPage,
          totalPages: Math.max(1, jobTotalPages),
          onPageChange: (page) => updateListState({ jobPage: page }),
          pageSize: pageUnit,
          onPageSizeChange: (size) => updateListState({ pageUnit: size, jobPage: 1 }),
        }}
      />
      {showEmptyRecovery && (
        <div
          role="group"
          aria-label="조회 조건 넓히기"
          className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-dashed border-border bg-muted/30 px-4 py-3"
        >
          {jobScope === 'mine' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => updateListState({ jobScope: 'dept', jobPage: 1 })}
            >
              부서 전체에서 다시 찾기
            </Button>
          )}
          {searchKeyword.trim() && searchCondition !== '1' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => updateListState({ searchCondition: '1', jobPage: 1 })}
            >
              업무 내용으로 찾기
            </Button>
          )}
          {searchKeyword.trim() && searchCondition !== '2' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => updateListState({ searchCondition: '2', jobPage: 1 })}
            >
              담당자로 찾기
            </Button>
          )}
          {deptTaskBoxSn !== 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => updateListState({ deptTaskBoxSn: 0, jobPage: 1 })}
            >
              전체 업무함에서 찾기
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={handleResetAllFilters}>
            전체 조건 초기화
          </Button>
        </div>
      )}
    </div>
  );

  const scopeSummary = jobScope === 'mine' ? '내 업무' : '부서 전체';
  const statusSummary = jobStatus === 'open' ? '미완료' : jobStatus === 'done' ? '완료' : '전체';

  return (
    <>
      <WorkListPage
        title="업무 관리"
        breadcrumbItems={breadcrumbItems}
        navigation={tabs.strip}
        filterStateKey={filterStateKey}
        activeFilters={activeFilterChips}
        totalCount={isJobError ? undefined : jobData?.total}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canManageBoxes && (
              <Button size="sm" variant="outline" onClick={() => setBoxManageOpen(true)}>
                <FolderCog size={16} aria-hidden="true" /> 업무함 관리
              </Button>
            )}
            {canCreateJob && (
              <Button
                size="sm"
                disabled={jobAction !== null}
                onClick={() => setJobModalOpen(true)}
              >
                <Plus size={16} aria-hidden="true" /> 업무 등록
              </Button>
            )}
          </div>
        }
        filter={
          <DeptJobFilterBar
            jobScope={jobScope}
            jobStatus={jobStatus}
            urgentOnly={urgentOnly}
            draft={draft}
            isDirty={isDraftDirty(draft, {
              searchKeyword,
              searchCondition,
              deptTaskBoxSn,
              deptId: effectiveDeptId,
              priority,
              taskStatus,
            })}
            selectedBoxLabel={draftBoxLabel}
            canUpdateAll={canUpdateAll}
            canReadBoxes={canManageBoxes}
            canReadDepts={canReadDepts}
            departments={departments}
            advancedAppliedCount={advancedAppliedCount}
            onScopeChange={(nextScope) => {
              if (nextScope === 'mine') {
                setDraft((prev) => (prev.deptId ? { ...prev, deptId: '' } : prev));
              }
              updateListState({
                jobScope: nextScope,
                ...(nextScope === 'mine' ? { deptId: '' } : {}),
                jobPage: 1,
              });
            }}
            onStatusChange={(nextStatus) => {
              if (nextStatus === 'done') {
                setDraft((prev) => (prev.taskStatus ? { ...prev, taskStatus: '' } : prev));
              }
              updateListState({
                jobStatus: nextStatus,
                ...(nextStatus === 'done' ? { taskStatus: '' } : {}),
                jobPage: 1,
              });
            }}
            onUrgentToggle={() => updateListState({ urgentOnly: urgentOnly ? 0 : 1, jobPage: 1 })}
            onDraftChange={(patch, meta) => {
              if (meta !== undefined) rememberBoxMeta(meta);
              setDraft((prev) => ({ ...prev, ...patch }));
            }}
            onSubmit={handleSubmitFilters}
            onReset={handleResetAllFilters}
          />
        }
        toolbarActions={
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[length:var(--font-size-body)] text-muted-foreground">
              {scopeSummary} · {statusSummary}
            </span>
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="sr-only">정렬 기준</span>
              <NativeSelect
                aria-label="정렬 기준"
                value={sortKey}
                onChange={(event) => updateListState({ sortKey: event.target.value, jobPage: 1 })}
                className="h-[var(--control-h-sm)] px-2.5 text-xs font-medium"
              >
                {DEPT_JOB_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value || 'default'} value={opt.value}>
                    {opt.value ? opt.label : `${opt.label} (${defaultSortLabel(jobStatus)})`}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>
        }
      >
        {tabs.panel(jobTable)}
      </WorkListPage>

      {canCreateJob && isJobModalOpen && (
        <StandardModal
          isOpen
          onClose={requestCloseJob}
          closeDisabled={isJobSavePending}
          title="부서 업무 등록"
          maxWidth="2xl"
        >
          <DeptJobForm
            mode="create"
            initialData={canPrefillBox ? { deptTaskBoxSn, deptTaskBoxNm: appliedBoxLabel } : undefined}
            onSubmit={handleSubmitJob}
            onCancel={requestCloseJob}
            onEditStateChange={handleJobEditState}
            isPending={jobAction?.type === 'save'}
          />
        </StandardModal>
      )}

      {canManageBoxes && boxManageOpen && (
        <DeptJobBoxManageDialog isOpen onClose={() => setBoxManageOpen(false)} />
      )}
    </>
  );
}
