import type { QueryClient } from '@tanstack/react-query';
import { homeKeys } from '@/queries/home-keys';

/**
 * 달력은 표시 월의 6주를, 업무 홈은 오늘이 속한 달을 읽는다. 일정 변경 뒤 두 조회를 함께 무효화한다.
 *
 * 일정 기능이 소유하는 경로에 둔다 — 일정을 뺀 구성에서는 이 파일도 홈 카드와 함께 빠진다.
 */
export const SCHEDULE_LIST_ROOT = ['work-schedules'] as const;
export const SCHEDULE_HOME_ROOT = [...homeKeys.all, 'schedule-today'] as const;
const SCHEDULE_DETAIL_ROOT = ['work-schedule-detail'] as const;

export function scheduleDetailKey(schdlSn: number) {
  return [...SCHEDULE_DETAIL_ROOT, schdlSn] as const;
}

export function scheduleHomeKey(userId: string | undefined, yearMonth: string) {
  return [...SCHEDULE_HOME_ROOT, userId, yearMonth] as const;
}

/** 일정을 쓰거나 충돌로 다시 읽어야 할 때 — 월 목록과 홈 카드, 상세를 함께 낡은 것으로 표시한다. */
export function invalidateSchedules(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: SCHEDULE_LIST_ROOT }),
    queryClient.invalidateQueries({ queryKey: SCHEDULE_HOME_ROOT }),
    queryClient.invalidateQueries({ queryKey: SCHEDULE_DETAIL_ROOT }),
  ]);
}

/** 일정을 지운 뒤 — 상세는 낡음 표시만 한다. 열려 있는 상세 화면이 다시 읽으면 목록으로 가기 전에 '없음' 안내가 스친다. */
export function invalidateDeletedSchedule(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: SCHEDULE_LIST_ROOT }),
    queryClient.invalidateQueries({ queryKey: SCHEDULE_HOME_ROOT }),
    queryClient.invalidateQueries({ queryKey: SCHEDULE_DETAIL_ROOT, refetchType: 'none' }),
  ]);
}
