import { formatYmdDashWeekday } from '@/lib/date-format';
import { seoulDateTimeParts } from '@/lib/date/today-ymd';
import { isStorageTime, isStorageYmd, parseStorageYmd, toDisplayTime } from '@/lib/format-date';
import type { DeptSchedule } from '@/types/business/schedule';
import { officialScheduleKind } from './schedule-view';

/** 일정 화면들이 함께 쓰는 날짜·시각 규칙. 시각은 저장 형식 'HHmm' 이고 비면 종일이다. */

export const SCHEDULE_SCOPE_LABEL: Record<string, string> = { '1': '부서', '2': '개인', '3': '전사' };

export function officialScheduleLabel(schedule: Pick<DeptSchedule, 'psnSeCd'>) {
  const kind = officialScheduleKind(schedule);
  if (kind === 'department') return '부서 공식 일정';
  if (kind === 'company') return '전사 공식 일정';
  return kind === 'unknown' ? '주관 확인 필요' : null;
}

interface ScheduleTimes {
  schdlBgngYmd?: string | null;
  schdlEndYmd?: string | null;
  schdlBgngHm?: string | null;
  schdlEndHm?: string | null;
}

/** `<input type="time">` 의 'HH:mm'(초가 붙는 브라우저도 있다) → 저장 형식 'HHmm'. */
export function fromTimeInput(value: string): string {
  return value.replace(/:/g, '').slice(0, 4);
}

/** 시작 시각이 없으면 종일이다 — 서버도 두 시각이 함께 있거나 함께 없다고 본다. */
export function isAllDay(schedule: ScheduleTimes): boolean {
  return !schedule.schdlBgngHm;
}

function displayDay(ymd: string | null | undefined): string {
  const parsed = parseStorageYmd(ymd?.slice(0, 8));
  return parsed ? formatYmdDashWeekday(parsed) : '-';
}

/** 일정의 일시를 두 줄로 나눈다. 하루 일정은 날짜와 시각, 여러 날 일정은 시작과 종료다. */
export function scheduleWhenLines(schedule: ScheduleTimes): [string, string] {
  const allDay = isAllDay(schedule);
  const begin = schedule.schdlBgngYmd;
  const end = schedule.schdlEndYmd || begin;
  const beginTime = toDisplayTime(schedule.schdlBgngHm);
  const endTime = toDisplayTime(schedule.schdlEndHm);
  if (begin === end) return [displayDay(begin), allDay ? '종일' : `${beginTime} ~ ${endTime}`];
  return allDay
    ? [`${displayDay(begin)} ~`, `${displayDay(end)} 종일`]
    : [`${displayDay(begin)} ${beginTime} ~`, `${displayDay(end)} ${endTime}`];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 벽시계 값끼리 세므로 UTC 로 셈한다 — 브라우저 시간대의 일광 절약이 끼면 길이가 한 시간 어긋난다. */
function wallClock(ymd: string, hm = '0000'): number {
  return Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)), Number(hm.slice(0, 2)), Number(hm.slice(2)));
}

function fromWallClock(value: number): { ymd: string; hm: string } {
  const digits = new Date(value).toISOString().replace(/\D/g, '');
  return { ymd: digits.slice(0, 8), hm: digits.slice(8, 12) };
}

export interface SchedulePeriodInput {
  beginYmd: string;
  beginHm: string;
  endYmd: string;
  endHm: string;
}

/** 시작을 종료 뒤로 옮겼으면 길이를 지키며 옮긴 종료를, 종료를 그대로 두어도 되면 null 을 돌려준다. */
export function endAfterMovingStart(
  before: SchedulePeriodInput,
  start: { ymd: string; hm: string },
  allDay: boolean,
): { ymd: string; hm: string } | null {
  if (!isStorageYmd(start.ymd) || !isStorageYmd(before.endYmd)) return null;
  if (!allDay && (!isStorageTime(start.hm) || !isStorageTime(before.endHm))) return null;
  const at = (ymd: string, hm: string) => wallClock(ymd, allDay ? '0000' : hm);
  const nextBegin = at(start.ymd, start.hm);
  const end = at(before.endYmd, before.endHm);
  if (allDay ? nextBegin <= end : nextBegin < end) return null;
  const known = isStorageYmd(before.beginYmd) && (allDay || isStorageTime(before.beginHm));
  const length = known ? end - at(before.beginYmd, before.beginHm) : 0;
  const moved = fromWallClock(nextBegin + (allDay ? Math.max(length, 0) : length > 0 ? length : HOUR));
  return { ymd: moved.ymd, hm: allDay ? before.endHm : moved.hm };
}

/** 종일을 껐을 때 채울 한 시간 — 다음 정시부터다. 그 한 시간이 같은 날에 들지 않는 늦은 밤이면 오전 9시부터다. */
export function defaultTimes(now: Date = new Date()): { begin: string; end: string } {
  const next = Number(seoulDateTimeParts(now).get('hour')) + 1;
  const begin = next <= 22 ? next : 9;
  const hour = (value: number) => `${String(value).padStart(2, '0')}00`;
  return { begin: hour(begin), end: hour(begin + 1) };
}

interface ReminderOption {
  value: string;
  label: string;
}

const NO_REMINDER: ReminderOption = { value: '', label: '없음' };
const TIMED_REMINDERS: readonly ReminderOption[] = [
  NO_REMINDER,
  { value: 'MIN10', label: '10분 전' },
  { value: 'MIN30', label: '30분 전' },
  { value: 'HOUR1', label: '1시간 전' },
  { value: 'DAY1', label: '하루 전' },
];
const ALL_DAY_REMINDERS: readonly ReminderOption[] = [
  NO_REMINDER,
  { value: 'DAY0', label: '당일 오전 9시' },
  { value: 'DAY1', label: '하루 전 오전 9시' },
];

export function reminderOptions(allDay: boolean): readonly ReminderOption[] {
  return allDay ? ALL_DAY_REMINDERS : TIMED_REMINDERS;
}

export function reminderLabel(code: string | null | undefined, allDay: boolean): string {
  return reminderOptions(allDay).find((option) => option.value === (code ?? ''))?.label ?? NO_REMINDER.label;
}

/** 종일을 켜고 끌 때 미리 골라 둘 미리 알림. 고른 값이 새 짝에도 있으면 두고, 아니면 시각이 있는 일정은 30분 전, 종일은 없음이다. */
export function reminderAfterToggle(code: string, allDay: boolean): string {
  if (code && reminderOptions(allDay).some((option) => option.value === code)) return code;
  return allDay ? '' : 'MIN30';
}

const REMINDER_LEAD: Record<string, number> = { MIN10: 10 * MINUTE, MIN30: 30 * MINUTE, HOUR1: HOUR, DAY1: DAY, DAY0: 0 };
const ALL_DAY_REMINDER_HM = '0900';

/** 고른 미리 알림의 때가 이미 지났는가. 서버도 같은 때로 셈해 지난 알림은 보내지 않는다. */
export function reminderPassed(code: string, beginYmd: string, beginHm: string, allDay: boolean, now: Date = new Date()): boolean {
  const lead = REMINDER_LEAD[code];
  if (lead === undefined || !isStorageYmd(beginYmd) || (!allDay && !isStorageTime(beginHm))) return false;
  const parts = seoulDateTimeParts(now);
  const seoulNow = wallClock(
    `${parts.get('year')}${parts.get('month')}${parts.get('day')}`,
    `${parts.get('hour')}${parts.get('minute')}`,
  );
  return wallClock(beginYmd, allDay ? ALL_DAY_REMINDER_HM : beginHm) - lead <= seoulNow;
}

const ATTENDANCE_LABEL: Record<string, string> = { WAIT: '미응답', ACCEPT: '참석', DECLINE: '불참' };

export function attendanceLabel(code: string | null | undefined): string {
  return (code && ATTENDANCE_LABEL[code]) || '';
}
