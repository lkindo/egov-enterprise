'use client';

import { useId } from 'react';
import { NativeSelect } from '@/components/ui/native-select';
import type { SanctionStatusCode } from '@/services/business/user/approval/ApprovalUserService';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { PeriodFilter, EMPTY_PERIOD, type PeriodValue } from '@/app/components/patterns/period-filter';
import { STATUS_FILTER_OPTIONS } from './approval-hub-model';

/**
 * 대기열의 조회 조건 — 제목·번호, 요청일 기간, 문서 상태(대기함 밖의 탭). 조건을 바꾸는 일은 대기열의 applyListFilter 를 거친다
 * (작성 중 의견 확인 → 1페이지·선택 해제).
 */
export function ApprovalQueueFilter({
  keyword, period, statusFilter, showStatus, sortDir, applyListFilter, setKeyword, setPeriod, setStatusFilter, setSortDir,
}: {
  keyword: string;
  period: PeriodValue;
  statusFilter: '' | SanctionStatusCode;
  showStatus: boolean;
  sortDir: '' | 'asc' | 'desc';
  applyListFilter: (apply: () => void) => void;
  setKeyword: (keyword: string) => void;
  setPeriod: (period: PeriodValue) => void;
  setStatusFilter: (status: '' | SanctionStatusCode) => void;
  setSortDir: (sortDir: '' | 'asc' | 'desc') => void;
}) {
  const statusFilterId = useId();
  const sortId = useId();
  return (
    <KeywordFilter
      label="제목·번호"
      placeholder="결재 문서 제목 또는 번호"
      value={keyword}
      onSearch={(next) => applyListFilter(() => setKeyword(next))}
      onReset={() => applyListFilter(() => { setKeyword(''); setPeriod(EMPTY_PERIOD); setStatusFilter(''); setSortDir(''); })}
    >
      <PeriodFilter label="요청일" value={period} onChange={(next) => applyListFilter(() => setPeriod(next))} />
      {showStatus && (
        <div className="space-y-1">
          <label htmlFor={statusFilterId} className="text-[length:var(--font-size-body)] font-medium">문서 상태</label>
          <NativeSelect
            id={statusFilterId}
            value={statusFilter}
            onChange={(event) => {
              const next = event.target.value as '' | SanctionStatusCode;
              applyListFilter(() => setStatusFilter(next));
            }}
            className="px-2"
          >
            {STATUS_FILTER_OPTIONS.map((option) => (
              <option key={option.value || 'all'} value={option.value}>{option.label}</option>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="space-y-1">
        <label htmlFor={sortId} className="text-[length:var(--font-size-body)] font-medium">정렬</label>
        <NativeSelect
          id={sortId}
          value={sortDir}
          onChange={(event) => {
            const next = event.target.value as '' | 'asc' | 'desc';
            applyListFilter(() => setSortDir(next));
          }}
          className="px-2"
        >
          <option value="">최신 문서 먼저</option>
          <option value="asc">오래된 문서 먼저</option>
        </NativeSelect>
      </div>
    </KeywordFilter>
  );
}
