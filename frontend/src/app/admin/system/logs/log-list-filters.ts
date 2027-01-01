import type { ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import type { EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { EMPTY_PERIOD, hasAppliedPeriod, type PeriodValue } from '@/app/components/patterns/period-filter';

interface LogListFilters {
  searchKeyword: string;
  period: PeriodValue;
  clearKeyword: () => void;
  clearPeriod: () => void;
  resetPage: (keyword: string, period: PeriodValue) => void;
}

/** 칩과 빈 결과 막대에서 같은 조건을 해제한다. 페이지를 옮길 때는 해제 후 남는 조건으로 조회 키를 만든다. */
export function logListFilters({ searchKeyword, period, clearKeyword, clearPeriod, resetPage }: LogListFilters) {
  const hasPeriod = hasAppliedPeriod(period);
  const removeKeyword = () => {
    clearKeyword();
    resetPage('', period);
  };
  const removePeriod = () => {
    clearPeriod();
    resetPage(searchKeyword, EMPTY_PERIOD);
  };
  const handleResetAll = () => {
    clearKeyword();
    clearPeriod();
    resetPage('', EMPTY_PERIOD);
  };

  const activeFilters: ActiveFilterChip[] = [];
  if (searchKeyword) {
    activeFilters.push({ id: 'keyword', label: `검색어: ${searchKeyword}`, onClear: removeKeyword });
  }
  if (hasPeriod) {
    activeFilters.push({ id: 'period', label: `기간: ${period.from} ~ ${period.to}`, onClear: removePeriod });
  }
  const recoveryActions: EmptyRecoveryAction[] = searchKeyword && hasPeriod
    ? [
        { id: 'clear-keyword', label: '검색어 지우기', onClick: removeKeyword },
        { id: 'clear-period', label: '기간 필터 해제', onClick: removePeriod },
      ]
    : [];

  return { hasPeriod, hasActiveFilter: activeFilters.length > 0, activeFilters, recoveryActions, handleResetAll };
}
