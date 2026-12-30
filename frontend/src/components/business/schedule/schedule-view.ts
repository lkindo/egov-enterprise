import type { DeptSchedule } from '@/types/business/schedule';

/** 월별 조회가 허용한 행에서만 쓴다. 대행 권한과 내 참석 여부는 별개다. */
export function isMySchedule(schedule: DeptSchedule, loginId?: string): boolean {
  if (schedule.myAtndRspnsCd) return true;
  return !officialScheduleLabel(schedule) && !!loginId && (schedule.schdlPicId || schedule.frstRgtrId) === loginId;
}

export function officialScheduleLabel(schedule: Pick<DeptSchedule, 'psnSeCd'>) {
  if (schedule.psnSeCd === '2') return '부서 공식 일정';
  if (schedule.psnSeCd === '3') return '전사 공식 일정';
  return schedule.psnSeCd == null || schedule.psnSeCd === '1' ? null : '주관 확인 필요';
}

export function distinctOccurrences(rows: DeptSchedule[]): DeptSchedule[] {
  const seen = new Set<number>();
  return rows.filter(({ schdlSn }) => {
    if (seen.has(schdlSn)) return false;
    seen.add(schdlSn);
    return true;
  });
}
