'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Check, ChevronDown, Flame, Folder, FolderCog, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { FilterSelect, FilterSelectFrame } from '@/app/components/patterns/filter-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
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
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { getHttpStatus, isConflictError } from '@/lib/query/list-query-defaults';
import { DeptJobBoxManageDialog } from '@/components/business/deptJob/DeptJobBoxManageDialog';
import { DeptJobBoxCombobox } from '@/components/business/deptJob/DeptJobBoxCombobox';
import { useWorkHubTabStrip } from '@/components/business/work-hub/work-hub-tabs';
import {
  DEPT_JOB_STATUS_OPTIONS,
  DeptJobDeadline,
  DeptJobStatusBadge,
} from '@/components/business/deptJob/dept-job-status';
import {
  DEPT_JOB_LIST_DEFAULTS,
  DEPT_JOB_LIST_STATUS_OPTIONS,
  DEPT_JOB_PRIORITY_FILTER_OPTIONS,
  DEPT_JOB_SEARCH_CONDITIONS,
  DEPT_JOB_SORT_OPTIONS,
  DEPT_JOB_TASK_STATUS_FILTER_OPTIONS,
  UNASSIGNED_BOX_SN,
  defaultSortLabel,
  normalizeListStatus,
  normalizePriorityFilter,
  normalizeSearchCondition,
  normalizeTaskStatusFilter,
  parseDeptJobSortKey,
  searchConditionLabel,
} from '@/components/business/deptJob/dept-job-list-state';
import {
  type DeptJobBxVO,
  type DeptJobPriorityCode,
  type DeptJobSearchCondition,
  type DeptJobStatusCode,
  type DeptJobVO,
} from '@/types/business/deptJob';
import { failureMessage } from '@/lib/safe-error-log';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { cn } from '@/lib/utils';

/**
 * core 소유 부서 업무 목록 섹션. 기능 모듈을 직접 import 하지 않고 공용 셸 링크(tabs)만 통해 연결한다.
 */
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

  const deptSelectId = useId();
  const boxComboId = useId();
  const prioritySelectId = useId();
  const taskStatusSelectId = useId();
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);

  const [listState, updateListState] = useSessionListState(`dept-job-list:${filterStateKey}`, DEPT_JOB_LIST_DEFAULTS);
  const searchKeyword = listState.searchKeyword;
  const searchCondition = normalizeSearchCondition(listState.searchCondition);
  const jobPage = listState.jobPage;
  const jobScope: 'mine' | 'dept' = listState.jobScope === 'dept' ? 'dept' : 'mine';
  const jobStatus = normalizeListStatus(listState.jobStatus);
  const pageUnit = listState.pageUnit;
  const deptTaskBoxSn = listState.deptTaskBoxSn;
  const deptId = jobScope === 'dept' ? listState.deptId : '';
  const urgentOnly = jobStatus === 'done' ? false : listState.urgentOnly === 1;
  const priority = normalizePriorityFilter(listState.priority);
  const taskStatus = normalizeTaskStatusFilter(listState.taskStatus, jobStatus);
  const sortKey = listState.sortKey;
  const parsedSort = parseDeptJobSortKey(sortKey);

  // 비-키워드 상세 조건 초안(키워드 초안은 KeywordFilter 내부가 소유한다).
  const { draft, isDirty: isDraftDirty, updateDraft, resetDraft } = useFilterDraft({
    searchCondition: searchCondition as DeptJobSearchCondition,
    deptTaskBoxSn,
    deptId,
    priority: priority as DeptJobPriorityCode | '',
    taskStatus: taskStatus as DeptJobStatusCode | '',
  });

  // 선택한 업무함 표시명 캐시(칩·트리거에서 사용; 등록 모달 프리필은 assignableOnly 검증 결과만 쓴다).
  const [boxLabelCache, setBoxLabelCache] = useState<Record<number, string>>({});

  const [isJobModalOpen, setJobModalOpen] = useState(false);
  const [jobDirty, setJobDirty] = useState(false);
  const [jobFormPending, setJobFormPending] = useState(false);
  const [jobAction, setJobAction] = useState<{ type: 'save' | 'delete' | 'status'; id?: number } | null>(null);
  const [statusMenuSn, setStatusMenuSn] = useState<number | null>(null);
  const statusTriggerRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  /** 상태를 바꾼 뒤 초점을 돌려줄 행. 앞의 것부터 찾고, 하나도 없으면 검색 입력창이다. 요청마다 새 배열이다. */
  const [focusRequest, setFocusRequest] = useState<readonly number[] | null>(null);
  /** 상태를 골라 메뉴가 닫혔는가. 그때의 초점은 위 요청이 옮긴다. Esc·바깥 클릭으로 닫으면 메뉴가 연 단추로 돌려준다. */
  const statusChosenRef = useRef(false);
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

  // 관리자 부서 필터용 조직도(권한과 부서 전체 범위일 때만 조회). 보조 조회 5xx 가 전체 화면을 막지 않게 한다.
  const { data: deptTree } = useQuery({
    queryKey: ['dept-tree-for-job-filter'],
    queryFn: ({ signal }) => deptAdminService.getDeptTree(undefined, { signal, suppressErrorToast: true }),
    enabled: canUpdateAll && canReadDepts && jobScope === 'dept',
    staleTime: 5 * 60_000,
    throwOnError: false,
  });
  const departments = deptTree ?? [];

  // sessionStorage 에 저장된 업무함의 배정 가능 여부와 표시명을 검증한다. 보조 조회 5xx 가 화면을 교체하지 않게 한다.
  const { data: storedBox, error: storedBoxError } = useQuery({
    queryKey: deptJobKeys.boxDetail(deptTaskBoxSn),
    queryFn: ({ signal }) =>
      deptJobUserService.getDeptJobBox(deptTaskBoxSn, { assignableOnly: true, signal, suppressErrorToast: true }),
    enabled: deptTaskBoxSn > 0 && canManageBoxes,
    retry: false,
    staleTime: 60_000,
    throwOnError: false,
  });

  const effectiveDeptId = canUpdateAll && jobScope === 'dept' ? deptId : '';
  const showDeptFilter = canUpdateAll && canReadDepts && jobScope === 'dept';
  const jobQuery = useQuery({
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
  const {
    data: jobData,
    isPending: isJobLoading,
    isError: isJobError,
    error: jobError,
    refetch: refetchJobs,
    isPlaceholderData,
    isFetching,
  } = jobQuery;
  const jobs = jobData?.list || [];
  const jobTotalPages = jobData?.totalPage ?? 1;
  const recovering = useQueryPageClamp({
    query: jobQuery,
    page: jobPage,
    size: pageUnit,
    enabled: !isJobError,
    keyForPage: (nextPage) => deptJobKeys.jobs(searchKeyword, nextPage, jobScope, pageUnit, jobStatus, {
      searchCondition,
      deptTaskBoxSn,
      deptId: effectiveDeptId,
      urgentOnly,
      priority,
      taskStatus,
      sortKey,
    }),
    onPageChange: (nextPage) => updateListState({ jobPage: nextPage }),
  });

  // 삭제된 업무함(404)만 자동 해제한다. 403 은 타 부서 업무함의 본인 담당 업무를 정상 열람할 수 있어
  // 다른 필터·마지막 완료로 0건이 돼도 조건을 유지하고, 필요하면 조건 칩이나 복구 버튼으로 수동 해제한다.
  useEffect(() => {
    if (deptTaskBoxSn <= 0 || !storedBoxError) return;
    if (getHttpStatus(storedBoxError) === 404) {
      updateListState({ deptTaskBoxSn: 0, jobPage: 1 });
      toast('선택한 업무함을 찾을 수 없어 조건을 해제했습니다.', 'info');
    }
  }, [deptTaskBoxSn, storedBoxError, toast, updateListState]);

  const rememberBoxMeta = React.useCallback((meta?: DeptJobBxVO | null) => {
    if (!meta || typeof meta.deptTaskBoxSn !== 'number' || !meta.deptTaskBoxNm) return;
    const sn = meta.deptTaskBoxSn;
    const name = meta.deptTaskBoxNm;
    setBoxLabelCache((prev) => (prev[sn] === name ? prev : { ...prev, [sn]: name }));
  }, []);

  const handleSubmitFilters = (nextKeyword: string) => {
    const nextBoxSn = draft.deptTaskBoxSn;
    const nextDeptId = nextBoxSn === UNASSIGNED_BOX_SN ? '' : (canUpdateAll && jobScope === 'dept' ? draft.deptId : '');
    const nextTaskStatus = jobStatus === 'done' ? '' : draft.taskStatus;
    if (nextDeptId !== draft.deptId || nextTaskStatus !== draft.taskStatus) {
      updateDraft({ deptId: nextDeptId, taskStatus: nextTaskStatus });
    }
    updateListState({
      searchKeyword: nextKeyword,
      searchCondition: draft.searchCondition,
      deptTaskBoxSn: nextBoxSn,
      deptId: nextDeptId,
      priority: draft.priority,
      taskStatus: nextTaskStatus,
      jobPage: 1,
    });
  };

  // 현재 범위·상태·정렬·쪽 크기는 유지하고 좁히는 필터 축만 초기화한다.
  const handleClearExtraFilters = () => {
    updateListState({
      searchKeyword: '',
      searchCondition: '0',
      jobPage: 1,
      deptTaskBoxSn: 0,
      deptId: '',
      urgentOnly: 0,
      priority: '',
      taskStatus: '',
    });
    resetDraft({
      searchCondition: '0',
      deptTaskBoxSn: 0,
      deptId: '',
      priority: '',
      taskStatus: '',
    });
    setResetToken((prev) => prev + 1);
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
    resetDraft({
      searchCondition: '0',
      deptTaskBoxSn: 0,
      deptId: '',
      priority: '',
      taskStatus: '',
    });
    setResetToken((prev) => prev + 1);
  };

  const handleFilterByBox = React.useCallback((item: DeptJobVO) => {
    if (typeof item.deptTaskBoxSn !== 'number') return;
    if (item.deptTaskBoxNm) {
      setBoxLabelCache((prev) => (prev[item.deptTaskBoxSn!] === item.deptTaskBoxNm ? prev : { ...prev, [item.deptTaskBoxSn!]: item.deptTaskBoxNm! }));
    }
    updateDraft({ deptId: '', deptTaskBoxSn: item.deptTaskBoxSn });
    updateListState({ deptTaskBoxSn: item.deptTaskBoxSn, deptId: '', jobPage: 1 });
    toast(`'${item.deptTaskBoxNm || `업무함 #${item.deptTaskBoxSn}`}' 업무함으로 좁혔습니다.`, 'info');
  }, [toast, updateDraft, updateListState]);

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

  // 다시 읽은 목록이 그려진 뒤에 옮긴다. 화면 프레임을 기다리면 느린 기기에서는 곧 사라질 행에 초점을 주고 함께 잃는다.
  useEffect(() => {
    if (!focusRequest) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return;
    const target = focusRequest.map((sn) => statusTriggerRefs.current.get(sn)).find(Boolean);
    if (target) {
      target.focus();
      return;
    }
    const input = keywordInputRef.current;
    const summary = input?.closest('details:not([open])')?.querySelector<HTMLElement>('summary');
    (summary ?? input)?.focus();
  }, [focusRequest]);

  /** 상태 변경(행 단추·인라인 3상태 팝오버 공용). */
  const handleChangeStatus = async (item: DeptJobVO, next: DeptJobStatusCode, restoreFocusToTrigger = false) => {
    const rowIndex = jobs.findIndex((row) => row.deptTaskSn === item.deptTaskSn);
    const fallbackRowSn = rowIndex >= 0 ? (jobs[rowIndex + 1]?.deptTaskSn ?? jobs[rowIndex - 1]?.deptTaskSn) : undefined;
    let movesToPreviousPage = false;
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
      const leavesCurrentFilter =
        (jobStatus === 'open' && next === 'DONE')
        || (jobStatus === 'done' && next !== 'DONE')
        || (Boolean(taskStatus) && next !== taskStatus)
        || (urgentOnly && next === 'DONE');
      if (leavesCurrentFilter && jobs.length <= 1 && jobPage > 1) {
        movesToPreviousPage = true;
        updateListState({ jobPage: jobPage - 1 });
      }
    } catch (error) {
      toast(extractErrorMessage(error, '상태를 바꾸지 못했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.'), 'error');
    } finally {
      // 동시 수정(409)·실패 후에도 낡은 version 으로 다시 제출하지 않도록 목록·상세를 재조회한다.
      void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(item.deptTaskSn) });
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      jobActionPendingRef.current = false;
      setJobAction(null);
      if (restoreFocusToTrigger) {
        // 앞 쪽으로 넘어가면 그 쪽을 불러올 때까지 지금 행이 남아 있다가 사라진다. 행에 주지 않는다.
        setFocusRequest(movesToPreviousPage ? [] : [item.deptTaskSn, ...(fallbackRowSn != null ? [fallbackRowSn] : [])]);
      }
    }
  };

  const handleDeleteJob = async (item: Pick<DeptJobVO, 'deptTaskSn' | 'deptTaskNm' | 'version'>) => {
    if (jobActionPendingRef.current) return;
    // 확인창을 띄운 때의 버전으로 지운다. 확인하는 사이 목록이 다시 읽혀도 바꾸지 않는다.
    const { version } = item;
    if (version == null) {
      toast('업무 정보를 다시 불러옵니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.', 'error');
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      return;
    }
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
      await deptJobUserService.deleteDeptJob(item.deptTaskSn, version);
      toast('업무가 삭제되었습니다.', 'success');
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
    } catch (error) {
      if (isConflictError(error)) {
        // 서버의 409 문장은 저장할 때의 안내라 삭제에 맞게 말한다.
        toast('다른 사용자가 먼저 바꿔 삭제하지 않았습니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.', 'error');
        void queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      } else {
        toast(failureMessage(error, '삭제에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.'), 'error');
      }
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
          <Popover
            open={statusMenuSn === item.deptTaskSn}
            onOpenChange={(open) => {
              if (open) statusChosenRef.current = false;
              setStatusMenuSn(open ? item.deptTaskSn : null);
            }}
          >
            <PopoverTrigger asChild>
              <button
                ref={(el) => {
                  if (el) {
                    statusTriggerRefs.current.set(item.deptTaskSn, el);
                  } else {
                    statusTriggerRefs.current.delete(item.deptTaskSn);
                  }
                }}
                type="button"
                disabled={jobAction !== null}
                aria-expanded={statusMenuSn === item.deptTaskSn}
                aria-label={`${item.deptTaskNm || '업무'} 상태 변경 (현재 ${currentLabel})`}
                className="inline-flex items-center gap-0.5 rounded focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <DeptJobStatusBadge code={item.deptTaskSttsCd} />
                <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              aria-label="업무 상태 변경"
              className="w-36 p-1"
              onCloseAutoFocus={(event) => { if (statusChosenRef.current) event.preventDefault(); }}
            >
              <div role="group" aria-label="업무 상태 선택" className="flex flex-col gap-0.5">
                {DEPT_JOB_STATUS_OPTIONS.map((opt) => {
                  const selected = item.deptTaskSttsCd === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      // 닫히는 동안에도 메뉴가 잠시 남는다. 두 번째 누름과 Tab 이 그 안으로 들어가지 않게 한다.
                      disabled={statusMenuSn !== item.deptTaskSn}
                      onClick={(event) => {
                        if (!selected) {
                          statusChosenRef.current = true;
                          event.currentTarget.blur();
                        }
                        void handleChangeStatus(item, opt.value, true);
                      }}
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
  const hasExtraFilter = Boolean(
    searchKeyword.trim()
    || effectiveDeptId
    || deptTaskBoxSn !== 0
    || urgentOnly
    || priority
    || taskStatus,
  );
  const hasAnyFilter = Boolean(hasExtraFilter || jobScope === 'mine' || jobStatus !== 'all');
  const emptyMessage = searchKeyword.trim()
    ? emptyResultMessage(searchKeyword, '검색 결과가 없습니다.')
    : hasAnyFilter
      ? `현재 조회 조건에 맞는 ${statusWord}업무가 없습니다.`
      : '등록된 업무가 없습니다.';

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (jobScope === 'mine') {
    recoveryActions.push({
      id: 'scope-dept',
      label: '부서 전체에서 다시 찾기',
      onClick: () => updateListState({ jobScope: 'dept', jobPage: 1 }),
    });
  }
  if (jobStatus !== 'all' && !(jobStatus === 'open' && (urgentOnly || taskStatus))) {
    recoveryActions.push({
      id: 'status-all',
      label: jobStatus === 'open' ? '완료 포함 전체에서 찾기' : '미완료 포함 전체에서 찾기',
      onClick: () => updateListState({ jobStatus: 'all', jobPage: 1 }),
    });
  }
  if (searchKeyword.trim() && searchCondition !== '1') {
    recoveryActions.push({
      id: 'cond-body',
      label: '업무 내용으로 찾기',
      onClick: () => updateListState({ searchCondition: '1', jobPage: 1 }),
    });
  }
  if (searchKeyword.trim() && searchCondition !== '2') {
    recoveryActions.push({
      id: 'cond-pic',
      label: '담당자로 찾기',
      onClick: () => updateListState({ searchCondition: '2', jobPage: 1 }),
    });
  }
  if (effectiveDeptId) {
    recoveryActions.push({
      id: 'all-depts',
      label: '전체 부서에서 찾기',
      onClick: () => {
        updateDraft({ deptId: '' });
        updateListState({ deptId: '', jobPage: 1 });
      },
    });
  }
  if (deptTaskBoxSn !== 0) {
    recoveryActions.push({
      id: 'all-boxes',
      label: '전체 업무함에서 찾기',
      onClick: () => {
        updateDraft({ deptTaskBoxSn: 0 });
        updateListState({ deptTaskBoxSn: 0, jobPage: 1 });
      },
    });
  }
  if (urgentOnly) {
    recoveryActions.push({
      id: 'clear-urgent',
      label: '기한 제한 해제',
      onClick: () => updateListState({ urgentOnly: 0, jobPage: 1 }),
    });
  }
  if (priority) {
    recoveryActions.push({
      id: 'all-priorities',
      label: '전체 우선순위에서 찾기',
      onClick: () => {
        updateDraft({ priority: '' });
        updateListState({ priority: '', jobPage: 1 });
      },
    });
  }
  if (taskStatus) {
    recoveryActions.push({
      id: 'all-task-statuses',
      label: '전체 세부 상태에서 찾기',
      onClick: () => {
        updateDraft({ taskStatus: '' });
        updateListState({ taskStatus: '', jobPage: 1 });
      },
    });
  }

  const showEmptyRecovery = !isJobLoading && !recovering && !isJobError && jobs.length === 0 && (recoveryActions.length > 0 || hasExtraFilter);
  // 배정 가능 여부(assignableOnly) 검증을 통과한 업무함만 등록 모달에 미리 채워 403 제출 실패를 막는다.
  const canPrefillBox = deptTaskBoxSn > 0 && Boolean(storedBox?.deptTaskBoxSn);

  const jobTable = (
    <div className="space-y-3">
      <StandardDataTable
        columns={jobColumns}
        data={jobs}
        keyField="deptTaskSn"
        accessibleLabel="부서 업무 목록"
        loading={isJobLoading || recovering}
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
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={hasExtraFilter ? handleClearExtraFilters : undefined}
          focusTargetRef={keywordInputRef}
        />
      )}
    </div>
  );

  const scopeSummary = jobScope === 'mine' ? '내 업무' : '부서 전체';
  const statusSummary = jobStatus === 'open' ? '미완료' : jobStatus === 'done' ? '완료' : '전체';

  return (
    <>
      <WorkListPage
        title="업무 관리"
        description="부서 업무의 상태·마감일·담당자를 조회합니다."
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
          <KeywordFilter
            label={searchConditionLabel(draft.searchCondition)}
            landmarkLabel="업무 조회 조건"
            placeholder="검색어를 입력해 주세요"
            value={searchKeyword}
            resetToken={resetToken}
            inputRef={keywordInputRef}
            onSearch={handleSubmitFilters}
            onReset={handleResetAllFilters}
            clearable
            resetOnEscape
            showDraftNotice
            isDirty={isDraftDirty}
            searchConditions={{
              value: draft.searchCondition,
              options: DEPT_JOB_SEARCH_CONDITIONS,
              onChange: (value) =>
                updateDraft({ searchCondition: normalizeSearchCondition(value) as DeptJobSearchCondition }),
            }}
            leading={
              <>
                <div role="group" aria-label="조회 범위" className={SEGMENT_LIST_CLASS}>
                  {(['mine', 'dept'] as const).map((scope) => (
                    <button
                      key={scope}
                      type="button"
                      aria-pressed={jobScope === scope}
                      onClick={() => {
                        if (scope === 'mine') updateDraft({ deptId: '' });
                        updateListState({
                          jobScope: scope,
                          ...(scope === 'mine' ? { deptId: '' } : {}),
                          jobPage: 1,
                        });
                      }}
                      className={cn(segmentItemClass(jobScope === scope), 'px-2')}
                    >
                      {scope === 'mine' ? '내 업무' : '부서 전체'}
                    </button>
                  ))}
                </div>

                <div role="group" aria-label="상태" className={SEGMENT_LIST_CLASS}>
                  {DEPT_JOB_LIST_STATUS_OPTIONS.map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={jobStatus === value}
                      onClick={() => {
                        if (value === 'done') updateDraft({ taskStatus: '' });
                        updateListState({
                          jobStatus: value,
                          ...(value === 'done' ? { taskStatus: '', urgentOnly: 0 } : {}),
                          jobPage: 1,
                        });
                      }}
                      className={cn(segmentItemClass(jobStatus === value), 'px-2')}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={jobStatus === 'done'}
                  aria-pressed={urgentOnly}
                  onClick={() => {
                    if (jobStatus === 'done') return;
                    updateListState({ urgentOnly: urgentOnly ? 0 : 1, jobPage: 1 });
                  }}
                  className={cn(
                    'inline-flex h-[var(--control-h-sm)] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs transition-colors',
                    'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                    urgentOnly
                      ? 'border-destructive/50 bg-destructive/15 font-bold text-destructive-emphasis'
                      : 'border-input bg-background font-medium text-foreground hover:bg-muted',
                  )}
                >
                  <Flame className="size-3.5 shrink-0" aria-hidden="true" />
                  기한 지남·임박만
                </button>
              </>
            }
            advancedAppliedCount={advancedAppliedCount}
            advanced={
              <>
                {showDeptFilter && (
                  <FilterSelect
                    label="부서"
                    className="max-w-[min(19rem,100%)]"
                    id={deptSelectId}
                    value={draft.deptId}
                    onChange={(event) => {
                      // 부서를 바꾸면 기존 업무함 선택은 소속이 어긋날 수 있으므로 함께 비운다.
                      updateDraft({ deptId: event.target.value, deptTaskBoxSn: 0 });
                    }}
                  >
                    <option value="">전체 부서</option>
                    {departments.map((dept) => (
                      <option key={dept.ognzId} value={dept.ognzId}>{dept.ognzNm || dept.ognzId}</option>
                    ))}
                  </FilterSelect>
                )}

                <FilterSelectFrame htmlFor={boxComboId} label="업무함" className="w-[min(18rem,100%)]">
                  <DeptJobBoxCombobox
                    id={boxComboId}
                    value={draft.deptTaskBoxSn}
                    selectedLabel={draftBoxLabel}
                    deptId={showDeptFilter ? draft.deptId : ''}
                    isDeptJobAdmin={canUpdateAll}
                    canReadBoxes={canManageBoxes}
                    onChange={(boxSn, meta) => {
                      if (meta) rememberBoxMeta(meta);
                      updateDraft({ deptTaskBoxSn: boxSn });
                    }}
                  />
                </FilterSelectFrame>

                <FilterSelect
                  label="우선순위"
                  id={prioritySelectId}
                  value={draft.priority}
                  onChange={(event) =>
                    updateDraft({ priority: normalizePriorityFilter(event.target.value) as DeptJobPriorityCode | '' })
                  }
                >
                  {DEPT_JOB_PRIORITY_FILTER_OPTIONS.map((item) => (
                    <option key={item.value || 'all'} value={item.value}>{item.label}</option>
                  ))}
                </FilterSelect>

                <FilterSelect
                  label="세부 상태"
                  id={taskStatusSelectId}
                  value={jobStatus === 'done' ? '' : draft.taskStatus}
                  disabled={jobStatus === 'done'}
                  onChange={(event) => {
                    const raw = event.target.value;
                    const next: DeptJobStatusCode | '' = raw === 'TODO' || raw === 'DOING' ? raw : '';
                    updateDraft({ taskStatus: next });
                  }}
                >
                  {DEPT_JOB_TASK_STATUS_FILTER_OPTIONS.map((item) => (
                    <option key={item.value || 'all'} value={item.value}>{item.label}</option>
                  ))}
                </FilterSelect>
              </>
            }
            footer={
              jobScope === 'mine' && draft.searchCondition === '2' ? (
                <p className="text-xs text-muted-foreground">
                  다른 담당자의 업무를 찾으려면 조회 범위를 부서 전체로 바꿔 주세요.
                </p>
              ) : undefined
            }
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
            initialData={canPrefillBox ? { deptTaskBoxSn, deptTaskBoxNm: storedBox?.deptTaskBoxNm ?? appliedBoxLabel } : undefined}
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
