import type { SearchHits } from '@/extensions/slots';
import { toDisplayYmd } from '@/lib/format-date';
import { deptScheduleService } from '@/services/business/schedule/deptScheduleService';

/** 서버가 한 번에 돌려주는 일정 수(ScheduleService.SEARCH_MAX_RESULTS). 이만큼 왔으면 더 있을 수 있다. */
const MAX_RESULTS = 10;
const SCOPE_LABEL: Readonly<Record<string, string>> = { 1: '부서', 2: '개인', 3: '전사' };

/** 통합 검색의 일정 칸. 반복 일정은 서버가 회차 하나로 묶어 다음 회차를(모두 지났으면 마지막 회차를) 준다. */
export async function searchSchedules(keyword: string): Promise<SearchHits> {
  const schedules = await deptScheduleService.searchSchedules(keyword);
  return {
    hits: schedules.map((schedule) => {
      const scope = SCOPE_LABEL[schedule.schdlSeCd ?? ''];
      const start = toDisplayYmd(schedule.schdlBgngYmd);
      const end = toDisplayYmd(schedule.schdlEndYmd, start);
      return {
        key: String(schedule.schdlSn),
        title: schedule.schdlNm,
        href: `/smart-toolkit/schedule/${schedule.schdlSn}`,
        ...(scope ? { badge: { kind: '공유 범위', label: scope } } : {}),
        facts: [start === end ? start : `${start} ~ ${end}`, ...(schedule.repeated ? ['반복 일정'] : [])],
      };
    }),
    more: schedules.length >= MAX_RESULTS,
  };
}
