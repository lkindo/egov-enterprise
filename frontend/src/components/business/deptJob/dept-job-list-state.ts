import type {
  DeptJobListStatus,
  DeptJobPriorityCode,
  DeptJobSearchCondition,
  DeptJobSortBy,
  DeptJobSortDir,
  DeptJobStatusCode,
} from '@/types/business/deptJob';

/**
 * 부서 업무 목록 조회 상태 기본값 — useSessionListState 는 원시 타입만 복원하므로
 * 업무함(0=전체, -1=미지정, 양수=업무함 번호)·기한 임박(0/1)·부서/우선순위/세부 상태/정렬('')을 모두 원시값으로 둔다.
 */
export const DEPT_JOB_LIST_DEFAULTS = {
  searchKeyword: '',
  searchCondition: '0',
  jobPage: 1,
  jobScope: 'mine',
  jobStatus: 'open',
  pageUnit: 10,
  deptTaskBoxSn: 0,
  deptId: '',
  urgentOnly: 0,
  priority: '',
  taskStatus: '',
  sortKey: '',
};

export type DeptJobListState = typeof DEPT_JOB_LIST_DEFAULTS;

export const UNASSIGNED_BOX_SN = -1;

export const DEPT_JOB_LIST_STATUS_OPTIONS: ReadonlyArray<{ value: DeptJobListStatus; label: string }> = [
  { value: 'open', label: '미완료' },
  { value: 'done', label: '완료' },
  { value: 'all', label: '전체' },
];

export const DEPT_JOB_SEARCH_CONDITIONS: ReadonlyArray<{ value: DeptJobSearchCondition; label: string }> = [
  { value: '0', label: '업무명' },
  { value: '1', label: '업무 내용' },
  { value: '2', label: '담당자' },
];

export const DEPT_JOB_PRIORITY_FILTER_OPTIONS: ReadonlyArray<{ value: '' | DeptJobPriorityCode; label: string }> = [
  { value: '', label: '전체' },
  { value: '1', label: '높음' },
  { value: '2', label: '보통' },
  { value: '3', label: '낮음' },
];

export const DEPT_JOB_TASK_STATUS_FILTER_OPTIONS: ReadonlyArray<{ value: '' | DeptJobStatusCode; label: string }> = [
  { value: '', label: '전체' },
  { value: 'TODO', label: '할 일' },
  { value: 'DOING', label: '진행 중' },
];

export const DEPT_JOB_SORT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '상태별 기본 순' },
  { value: 'ddlnYmd:asc', label: '마감 빠른 순' },
  { value: 'ddlnYmd:desc', label: '마감 늦은 순' },
  { value: 'deptTaskSn:desc', label: '최근 등록 순' },
  { value: 'deptTaskSn:asc', label: '오래된 등록 순' },
];

export function normalizeSearchCondition(value: string): DeptJobSearchCondition {
  return value === '1' || value === '2' ? value : '0';
}

export function normalizeListStatus(value: string): DeptJobListStatus {
  return value === 'done' || value === 'all' ? value : 'open';
}

export function normalizePriorityFilter(value: string): DeptJobPriorityCode | '' {
  return value === '1' || value === '2' || value === '3' ? value : '';
}

export function normalizeTaskStatusFilter(value: string, listStatus: DeptJobListStatus): DeptJobStatusCode | '' {
  if (listStatus === 'done') return '';
  return value === 'TODO' || value === 'DOING' ? value : '';
}

export function parseDeptJobSortKey(sortKey: string): { sortBy?: DeptJobSortBy; sortDir?: DeptJobSortDir } {
  switch (sortKey) {
    case 'ddlnYmd:asc':
      return { sortBy: 'ddlnYmd', sortDir: 'asc' };
    case 'ddlnYmd:desc':
      return { sortBy: 'ddlnYmd', sortDir: 'desc' };
    case 'deptTaskSn:desc':
      return { sortBy: 'deptTaskSn', sortDir: 'desc' };
    case 'deptTaskSn:asc':
      return { sortBy: 'deptTaskSn', sortDir: 'asc' };
    default:
      return {};
  }
}

export function searchConditionLabel(condition: DeptJobSearchCondition): string {
  return DEPT_JOB_SEARCH_CONDITIONS.find((item) => item.value === condition)?.label ?? '업무명';
}

export function defaultSortLabel(status: DeptJobListStatus): string {
  if (status === 'open') return '마감 빠른 순';
  if (status === 'done') return '최근 완료 순';
  return '최근 등록 순';
}

export interface DeptJobDraftFilters {
  searchKeyword: string;
  searchCondition: DeptJobSearchCondition;
  deptTaskBoxSn: number;
  deptId: string;
  priority: DeptJobPriorityCode | '';
  taskStatus: DeptJobStatusCode | '';
}

export function isDraftDirty(
  draft: DeptJobDraftFilters,
  applied: {
    searchKeyword: string;
    searchCondition: DeptJobSearchCondition;
    deptTaskBoxSn: number;
    deptId: string;
    priority: DeptJobPriorityCode | '';
    taskStatus: DeptJobStatusCode | '';
  },
): boolean {
  return (
    draft.searchKeyword.trim() !== applied.searchKeyword.trim()
    || draft.searchCondition !== applied.searchCondition
    || draft.deptTaskBoxSn !== applied.deptTaskBoxSn
    || draft.deptId !== applied.deptId
    || draft.priority !== applied.priority
    || draft.taskStatus !== applied.taskStatus
  );
}
