import { fromDateInputValue, toDateInputValue, todayStorageYmd } from '@/lib/format-date';
import type { AuthorizationMembership } from './authorization-management-contract';

export const END_DATE_PROBLEM = '종료일은 오늘이거나 그 뒤의 날짜로 적어 주세요.';
export const PARTIAL_END_DATE = '종료일을 끝까지 적거나 모두 지워 주세요.';

/** 날짜 칸의 값('yyyy-MM-dd')을 종료일('yyyyMMdd')로 바꾼다. 비었으면 null(끝나는 날 없음), 쓸 수 없는 날이면 undefined 다. */
export function endDateFromInput(value: string): string | null | undefined {
  if (!value) return null;
  const ymd = fromDateInputValue(value);
  return ymd && ymd >= todayStorageYmd() ? ymd : undefined;
}

/** 배정마다의 종료일을 날짜 칸의 값으로(없으면 빈 글). 키가 있으면 배정된 그룹이다. */
export function assignedEndDates(membership: AuthorizationMembership): ReadonlyMap<string, string> {
  return new Map(membership.assignments.map((assignment) => [assignment.code, toDateInputValue(assignment.endYmd)] as const));
}

/**
 * 일부만 채운 날짜 칸. 브라우저는 그 값을 빈 글로 알려 '종료일 없음'과 구분되지 않는다 — 저장하기 전에 칸의 유효성으로 가른다.
 */
export function partialDateInput(container: ParentNode | null): HTMLInputElement | undefined {
  return [...(container?.querySelectorAll<HTMLInputElement>('input[type="date"]') ?? [])].find((input) => input.validity.badInput);
}
