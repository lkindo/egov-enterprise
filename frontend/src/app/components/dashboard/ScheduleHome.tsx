'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'use-intl';
import { useAuth } from '@/contexts/AuthContext';
import { useKoreanToday } from '@/lib/hooks/use-korean-today';
import { toDisplayTime } from '@/lib/format-date';
import { getDeptScheduleMonthList } from '@/services/business/schedule/deptScheduleService';
import { distinctOccurrences, isMySchedule, officialScheduleKind } from '@/components/business/schedule/schedule-view';
import type { DeptSchedule } from '@/types/business/schedule';
import { HomeSummaryCard, useSummaryValue } from './HomeSummaryCard';
import { scheduleHomeKey } from '@/app/smart-toolkit/schedule/schedule-query-keys';

/**
 * 업무 홈의 '오늘 일정' 카드. 일정 기능 소유이고 업무 홈 셸에는 home-sections 기여(extensions/schedule/home-sections.ts)로
 * 들어간다. 노출은 카드가 부르는 월별 일정 API 의 권한(SCHEDULE_READ)이다.
 *
 * 원천은 일정 화면 달력과 같은 월별 조회(GET /schedules/monthly — 내 일정, 우리 부서·전사 공유 일정, 내가 참석자인 일정)이고, 그 가운데
 * 오늘이 기간 안에 드는 일정을 고른다(시작일 ≤ 오늘 ≤ 종료일, 종료일이 없으면 시작일 하루). 불참한다고 답한 일정은 뺀다. 기간 조회(/schedules/range)는 배선하지 않는다 —
 * 그 연산은 제품 결정 대기다(GAP-WIRING-001). 오늘은 달력과 같은 한국 기준일이다. 목록 순서는 서버의 시작일·시각 순이다.
 */
const MAX_ITEMS = 2;

function coversDay(schedule: DeptSchedule, day: string): boolean {
  const begin = schedule.schdlBgngYmd?.slice(0, 8);
  const end = (schedule.schdlEndYmd || schedule.schdlBgngYmd)?.slice(0, 8);
  return !!begin && !!end && begin <= day && day <= end;
}

export function ScheduleTodayCard() {
  const t = useTranslations('home');
  const { user } = useAuth();
  const today = useKoreanToday();
  const yearMonth = today.slice(0, 6);
  const schedules = useQuery({
    queryKey: scheduleHomeKey(user?.id, yearMonth),
    queryFn: () => getDeptScheduleMonthList({ yearMonth }),
    retry: false,
    // 홈 카드의 보조 조회다 — 첫 5xx 도 오류 경계로 올리지 않고 카드 안에서 '조회 실패'로 말한다.
    throwOnError: false,
  });
  const todays = distinctOccurrences(schedules.data ?? []).filter(schedule => coversDay(schedule, today) && schedule.myAtndRspnsCd !== 'DECLINE');
  const value = useSummaryValue(schedules, schedules.data ? todays.length : null);
  function itemLabel(schedule: DeptSchedule): string {
    const name = schedule.schdlNm || t('scheduleFallback');
    // 어제 시작한 일정의 시작 시각을 오늘 시각으로 표시하지 않는다.
    const time = schedule.schdlBgngYmd === today ? toDisplayTime(schedule.schdlBgngHm) : '';
    const label = time ? `${time} ${name}` : name;
    if (isMySchedule(schedule, user?.id)) return label;
    const kind = officialScheduleKind(schedule);
    if (kind === 'department') return t('scheduleDepartmentOfficial', { label });
    if (kind === 'company') return t('scheduleCompanyOfficial', { label });
    if (schedule.schdlSeCd === '1') return t('scheduleDepartmentShared', { label });
    if (schedule.schdlSeCd === '3') return t('scheduleCompanyShared', { label });
    return label;
  }

  return (
    <HomeSummaryCard
      href="/smart-toolkit/schedule"
      label={t('todayScheduleLabel')}
      value={value}
      items={todays.slice(0, MAX_ITEMS).map(itemLabel)}
    />
  );
}
