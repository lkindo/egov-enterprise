import { CalendarDays } from 'lucide-react';
import { defineContributions } from '@/extensions/slots';
import { searchSchedules } from '@/queries/schedule-search';

/** 일정 → 통합 검색의 일정 칸. 월별 캘린더에 보이는 일정만 나온다. 노출은 검색 API 의 권한(SCHEDULE_READ)이다. */
export default defineContributions('search-sources', [
  {
    id: 'schedules',
    order: 30,
    label: '일정',
    icon: CalendarDays,
    field: '제목',
    listHref: '/smart-toolkit/schedule',
    search: searchSchedules,
    visibleWhen: { permissions: ['SCHEDULE_READ'] },
  },
]);
