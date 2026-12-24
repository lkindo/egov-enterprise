import { formatYmdDashWeekday } from '@/lib/date-format';
import { parseStorageYmd } from '@/lib/format-date';

/**
 * 예약의 날짜와 시각. 서버는 시간대 없는 한국 벽시계('YYYY-MM-DDTHH:mm:ss')를 주고받으므로 브라우저 시간대가 끼지 않게 글자로 다룬다.
 */

const DAY_MINUTES = 1440;

export const RESOURCE_TYPES = [
  { value: 'ROOM', label: '회의실' },
  { value: 'VHCL', label: '차량' },
] as const;

export const resourceTypeLabel = (type: string | undefined) => RESOURCE_TYPES.find((option) => option.value === type)?.label ?? '-';

export const dateOf = (at: string) => at.slice(0, 10);
export const timeOf = (at: string) => at.slice(11, 16);
export const toMoment = (date: string, time: string) => `${date}T${time}:00`;

const compact = (date: string) => date.replace(/-/g, '');
export const toYmd = compact;
export const toDate = (ymd: string) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;

const utcOf = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));

export function shiftDate(date: string, days: number): string {
  return new Date(utcOf(date) + days * DAY_MINUTES * 60_000).toISOString().slice(0, 10);
}

export function displayDate(date: string): string {
  const parsed = parseStorageYmd(compact(date));
  return parsed ? formatYmdDashWeekday(parsed) : '-';
}

/** 같은 날이면 날짜를 한 번만 적는다. */
export function periodText(begin: string, end: string): string {
  return dateOf(begin) === dateOf(end)
    ? `${displayDate(dateOf(begin))} ${timeOf(begin)} ~ ${timeOf(end)}`
    : `${displayDate(dateOf(begin))} ${timeOf(begin)} ~ ${displayDate(dateOf(end))} ${timeOf(end)}`;
}

const minutesFrom = (date: string, at: string) =>
  (utcOf(dateOf(at)) - utcOf(date)) / 60_000 + Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));

/** 그날의 시간표에서 예약이 차지하는 자리. 전날부터 이어지거나 다음 날로 넘어가면 그날 몫만 센다. */
export function dayShare(date: string, begin: string, end: string): { from: number; to: number } {
  const clamp = (minutes: number) => Math.min(Math.max(minutes, 0), DAY_MINUTES);
  return { from: clamp(minutesFrom(date, begin)), to: clamp(minutesFrom(date, end)) };
}

const pad = (value: number) => String(value).padStart(2, '0');
export const clockOf = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** 새 예약의 처음 시각. 오늘이면 지금의 정시부터, 다른 날이면 9시부터 한 시간이다. 자정을 넘으면 다음 날로 넘긴다. */
export function defaultPeriod(date: string, today: string, now: Date = new Date()): { beginDate: string; beginTime: string; endDate: string; endTime: string } {
  const hour = date === today
    ? Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(now))
    : 9;
  return { beginDate: date, beginTime: clockOf(hour * 60), endDate: hour === 23 ? shiftDate(date, 1) : date, endTime: clockOf(((hour + 1) % 24) * 60) };
}
