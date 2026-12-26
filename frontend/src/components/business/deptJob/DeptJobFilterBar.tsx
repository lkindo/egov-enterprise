'use client';

import { useId, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, Flame, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import type {
  DeptJobBxVO,
  DeptJobListStatus,
  DeptJobPriorityCode,
  DeptJobSearchCondition,
  DeptJobStatusCode,
} from '@/types/business/deptJob';
import type { Department } from '@/services/foundation/system/DeptAdminService';
import { cn } from '@/lib/utils';
import { DeptJobBoxCombobox } from './DeptJobBoxCombobox';
import {
  DEPT_JOB_LIST_STATUS_OPTIONS,
  DEPT_JOB_PRIORITY_FILTER_OPTIONS,
  DEPT_JOB_SEARCH_CONDITIONS,
  DEPT_JOB_TASK_STATUS_FILTER_OPTIONS,
  type DeptJobDraftFilters,
  normalizePriorityFilter,
  normalizeSearchCondition,
  searchConditionLabel,
} from './dept-job-list-state';

export interface DeptJobFilterBarProps {
  jobScope: 'mine' | 'dept';
  jobStatus: DeptJobListStatus;
  urgentOnly: boolean;
  draft: DeptJobDraftFilters;
  isDirty: boolean;
  selectedBoxLabel?: string;
  canUpdateAll: boolean;
  canReadBoxes: boolean;
  canReadDepts: boolean;
  departments: Department[];
  advancedAppliedCount: number;
  onScopeChange: (scope: 'mine' | 'dept') => void;
  onStatusChange: (status: DeptJobListStatus) => void;
  onUrgentToggle: () => void;
  onDraftChange: (patch: Partial<DeptJobDraftFilters>, boxMeta?: DeptJobBxVO | null) => void;
  onSubmit: () => void;
  onReset: () => void;
}

/**
 * 안 1 고도화(v2) — 1줄 기본 + 상세 조건 접기 하이브리드 조회 바.
 *
 * - 세그먼트(조회 범위·상태)와 기한 임박 토글은 즉시 조회한다.
 * - 입력·선택(검색 기준·검색어·부서·업무함·우선순위·세부 상태)은 `조회`/Enter 로 제출해
 *   키보드 선택 탐색 중 불필요한 연속 조회를 막고, 미적용 변경은 배너와 버튼 표식으로 알린다.
 */
export function DeptJobFilterBar({
  jobScope,
  jobStatus,
  urgentOnly,
  draft,
  isDirty,
  selectedBoxLabel,
  canUpdateAll,
  canReadBoxes,
  canReadDepts,
  departments,
  advancedAppliedCount,
  onScopeChange,
  onStatusChange,
  onUrgentToggle,
  onDraftChange,
  onSubmit,
  onReset,
}: DeptJobFilterBarProps) {
  const keywordInputId = useId();
  const conditionSelectId = useId();
  const deptSelectId = useId();
  const boxComboId = useId();
  const prioritySelectId = useId();
  const taskStatusSelectId = useId();
  const draftNoticeId = useId();
  const keywordRef = useRef<HTMLInputElement>(null);
  const [advancedOpen, setAdvancedOpen] = useState(advancedAppliedCount > 0);

  const showDeptFilter = canUpdateAll && canReadDepts && jobScope === 'dept';
  const activeSearchLabel = searchConditionLabel(draft.searchCondition);

  return (
    <form
      role="search"
      aria-label="업무 조회 조건"
      className="space-y-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="조회 범위" className={SEGMENT_LIST_CLASS}>
          {(['mine', 'dept'] as const).map((scope) => (
            <button
              key={scope}
              type="button"
              aria-pressed={jobScope === scope}
              onClick={() => onScopeChange(scope)}
              className={segmentItemClass(jobScope === scope)}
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
              onClick={() => onStatusChange(value)}
              className={segmentItemClass(jobStatus === value)}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          aria-pressed={urgentOnly}
          onClick={onUrgentToggle}
          className={cn(
            'inline-flex h-[var(--control-h-sm)] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs transition-colors',
            'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
            urgentOnly
              ? 'border-destructive/50 bg-destructive/15 font-bold text-destructive-emphasis'
              : 'border-input bg-background font-medium text-foreground hover:bg-muted',
          )}
        >
          <Flame className="size-3.5 shrink-0" aria-hidden="true" />
          기한 지남·임박만
        </button>

        <div className="flex min-w-[min(16rem,100%)] flex-1 items-center overflow-hidden rounded-md border border-input bg-background shadow-xs focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]">
          <label htmlFor={conditionSelectId} className="sr-only">검색 기준</label>
          <NativeSelect
            id={conditionSelectId}
            value={draft.searchCondition}
            onChange={(event) => onDraftChange({ searchCondition: normalizeSearchCondition(event.target.value) as DeptJobSearchCondition })}
            className="h-[var(--control-h)] rounded-none border-0 border-r border-input bg-muted/60 px-2.5 text-xs font-semibold shadow-none focus-visible:ring-0"
          >
            {DEPT_JOB_SEARCH_CONDITIONS.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </NativeSelect>
          <label htmlFor={keywordInputId} className="sr-only">{activeSearchLabel}</label>
          <div className="relative flex min-w-0 flex-1 items-center">
            <Input
              ref={keywordRef}
              id={keywordInputId}
              value={draft.searchKeyword}
              onChange={(event) => onDraftChange({ searchKeyword: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  onReset();
                }
              }}
              placeholder="검색어를 입력해 주세요"
              className="h-[var(--control-h)] rounded-none border-0 bg-transparent pr-8 shadow-none focus-visible:ring-0"
            />
            {draft.searchKeyword && (
              <button
                type="button"
                aria-label="검색어 지우기"
                onClick={() => {
                  onDraftChange({ searchKeyword: '' });
                  keywordRef.current?.focus();
                }}
                className="absolute right-1.5 inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className={cn(
            'shrink-0 gap-1.5',
            (advancedOpen || advancedAppliedCount > 0) && 'border-primary/50 bg-primary/10 font-bold text-foreground',
          )}
        >
          <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
          상세 조건{advancedAppliedCount > 0 ? ` (${advancedAppliedCount})` : ''}
          <ChevronDown
            className={cn('size-3.5 shrink-0 transition-transform', advancedOpen && 'rotate-180')}
            aria-hidden="true"
          />
        </Button>

        <div className="flex items-center gap-1.5">
          <Button
            type="submit"
            aria-describedby={isDirty ? draftNoticeId : undefined}
            className="gap-1.5"
          >
            {isDirty && (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full bg-warning ring-1 ring-primary-foreground"
              />
            )}
            조회{isDirty && <span className="sr-only"> (적용 대기 중인 조건 있음)</span>}
          </Button>
          <Button type="button" variant="outline" onClick={onReset}>
            초기화
          </Button>
        </div>
      </div>

      {advancedOpen && (
        <div
          role="group"
          aria-label="상세 조회 조건"
          className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-dashed border-border pt-2.5"
        >
          {showDeptFilter && (
            <div className="flex items-center gap-2">
              <label htmlFor={deptSelectId} className="whitespace-nowrap text-xs font-semibold text-foreground">
                부서
              </label>
              <NativeSelect
                id={deptSelectId}
                value={draft.deptId}
                onChange={(event) => {
                  // 부서를 바꾸면 기존 업무함 선택은 소속이 어긋날 수 있으므로 함께 비운다.
                  onDraftChange({ deptId: event.target.value, deptTaskBoxSn: 0 }, null);
                }}
              >
                <option value="">전체 부서</option>
                {departments.map((dept) => (
                  <option key={dept.ognzId} value={dept.ognzId}>{dept.ognzNm || dept.ognzId}</option>
                ))}
              </NativeSelect>
            </div>
          )}

          <div className="flex items-center gap-2">
            <label htmlFor={boxComboId} className="whitespace-nowrap text-xs font-semibold text-foreground">
              업무함
            </label>
            <DeptJobBoxCombobox
              id={boxComboId}
              value={draft.deptTaskBoxSn}
              selectedLabel={selectedBoxLabel}
              deptId={showDeptFilter ? draft.deptId : ''}
              isDeptJobAdmin={canUpdateAll}
              canReadBoxes={canReadBoxes}
              onChange={(boxSn, meta) => onDraftChange({ deptTaskBoxSn: boxSn }, meta)}
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor={prioritySelectId} className="whitespace-nowrap text-xs font-semibold text-foreground">
              우선순위
            </label>
            <NativeSelect
              id={prioritySelectId}
              value={draft.priority}
              onChange={(event) => onDraftChange({ priority: normalizePriorityFilter(event.target.value) as DeptJobPriorityCode | '' })}
            >
              {DEPT_JOB_PRIORITY_FILTER_OPTIONS.map((item) => (
                <option key={item.value || 'all'} value={item.value}>{item.label}</option>
              ))}
            </NativeSelect>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor={taskStatusSelectId} className="whitespace-nowrap text-xs font-semibold text-foreground">
              세부 상태
            </label>
            <NativeSelect
              id={taskStatusSelectId}
              value={jobStatus === 'done' ? '' : draft.taskStatus}
              disabled={jobStatus === 'done'}
              onChange={(event) => {
                const raw = event.target.value;
                const next: DeptJobStatusCode | '' = raw === 'TODO' || raw === 'DOING' ? raw : '';
                onDraftChange({ taskStatus: next });
              }}
            >
              {DEPT_JOB_TASK_STATUS_FILTER_OPTIONS.map((item) => (
                <option key={item.value || 'all'} value={item.value}>{item.label}</option>
              ))}
            </NativeSelect>
          </div>
        </div>
      )}

      {isDirty && (
        <p
          id={draftNoticeId}
          role="status"
          className="flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/15 px-2.5 py-1.5 text-xs font-medium text-foreground"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.
        </p>
      )}

      {jobScope === 'mine' && draft.searchCondition === '2' && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          다른 담당자의 업무를 찾으려면 조회 범위를 부서 전체로 바꿔 주세요.
        </p>
      )}
    </form>
  );
}
