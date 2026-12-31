import { formatYmdDashWeekday } from '@/lib/date-format';
import { isStorageYmd, parseStorageYmd } from '@/lib/format-date';

/** 반복 일정의 날짜 규칙. 서버(ScheduleRepeat)가 같은 규칙으로 다시 세며, 화면은 저장하기 전에 몇 회가 언제 생기는지 보이는 데 쓴다. */

export type RepeatUnit = 'DAY' | 'WEEK' | 'MONTH';

export interface RepeatRule {
  unit: RepeatUnit;
  every: number;
  days: readonly string[];
  lastYmd: string;
}

export const REPEAT_UNITS: readonly { value: RepeatUnit; label: string; every: string }[] = [
  { value: 'DAY', label: '매일', every: '일마다' },
  { value: 'WEEK', label: '매주', every: '주마다' },
  { value: 'MONTH', label: '매월', every: '개월마다' },
];
export const REPEAT_MAX_EVERY = 12;
/** 한 번에 등록할 수 있는 회차. 서버와 같은 값이다. */
export const REPEAT_LIMIT = 100;

/** 월요일부터. 값은 서버가 받는 요일 이름이다. */
export const WEEKDAYS: readonly { value: string; label: string }[] = [
  { value: 'MONDAY', label: '월' },
  { value: 'TUESDAY', label: '화' },
  { value: 'WEDNESDAY', label: '수' },
  { value: 'THURSDAY', label: '목' },
  { value: 'FRIDAY', label: '금' },
  { value: 'SATURDAY', label: '토' },
  { value: 'SUNDAY', label: '일' },
];

const DAY = 86_400_000;

/** 날짜끼리 세므로 UTC 로 셈한다 — 브라우저 시간대의 일광 절약이 끼지 않는다. */
const toUtc = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)));
const toYmd = (time: number) => new Date(time).toISOString().slice(0, 10).replace(/-/g, '');
/** 월요일 0 … 일요일 6. */
const weekdayIndex = (time: number) => (new Date(time).getUTCDay() + 6) % 7;

export function weekdayOf(ymd: string): string {
  return isStorageYmd(ymd) ? WEEKDAYS[weekdayIndex(toUtc(ymd))]!.value : '';
}

/** 매주 반복의 요일. 시작일의 요일은 늘 들어간다 — 빠지면 첫 회차만 규칙과 다른 날이 된다. */
export function repeatDays(days: readonly string[], firstYmd: string): string[] {
  const first = weekdayOf(firstYmd);
  return WEEKDAYS.filter(({ value }) => value === first || days.includes(value)).map(({ value }) => value);
}

/** 끝내는 날로 고를 수 있는 마지막 날. 시작일부터 1년이다. */
export function lastAllowedYmd(firstYmd: string): string {
  const year = String(Number(firstYmd.slice(0, 4)) + 1);
  const sameDay = `${year}${firstYmd.slice(4)}`;
  return isStorageYmd(sameDay) ? sameDay : `${year}0228`;
}

/** 회차의 시작일. 상한을 넘으면 하나 더 세고 멈춘다. */
export function repeatDates(rule: RepeatRule, firstYmd: string): string[] {
  if (!isStorageYmd(firstYmd) || !isStorageYmd(rule.lastYmd) || rule.every < 1) return [];
  const first = toUtc(firstYmd);
  const last = toUtc(rule.lastYmd);
  const [year, month, day] = [Number(firstYmd.slice(0, 4)), Number(firstYmd.slice(4, 6)) - 1, Number(firstYmd.slice(6, 8))];
  const chosen = repeatDays(rule.days, firstYmd).map((value) => WEEKDAYS.findIndex((weekday) => weekday.value === value));
  const dates: number[] = [];
  for (let step = 0; dates.length <= REPEAT_LIMIT; step += rule.every) {
    if (rule.unit === 'MONTH') {
      if (Date.UTC(year, month + step, 1) > last) break;
      const date = Date.UTC(year, month + step, day);
      // 그 날이 없는 달은 다음 달로 넘어가므로 건너뛴다.
      if (new Date(date).getUTCDate() === day && date <= last) dates.push(date);
      continue;
    }
    const from = rule.unit === 'DAY' ? first + step * DAY : first + (step * 7 - weekdayIndex(first)) * DAY;
    if (from > last) break;
    if (rule.unit === 'DAY') dates.push(from);
    else dates.push(...chosen.map((index) => from + index * DAY).filter((date) => date >= first && date <= last));
  }
  return dates.map(toYmd);
}

/** 저장할 수 없는 반복이면 끝내는 날 칸에 보일 이유를 돌려준다. */
export function repeatProblem(rule: RepeatRule, firstYmd: string): string | null {
  if (!isStorageYmd(firstYmd)) return null;
  if (!isStorageYmd(rule.lastYmd)) return '반복을 끝내는 날을 선택하세요.';
  if (rule.lastYmd < firstYmd || rule.lastYmd > lastAllowedYmd(firstYmd)) return '반복을 끝내는 날은 시작일부터 1년 안에서 고르세요.';
  const count = repeatDates(rule, firstYmd).length;
  if (count < 2) return '끝내는 날까지 되풀이되는 날이 없습니다. 끝내는 날을 늦춰 주세요.';
  return count > REPEAT_LIMIT ? `반복은 한 번에 ${REPEAT_LIMIT}회까지 등록할 수 있습니다. 끝내는 날을 당겨 주세요.` : null;
}

/** 반복을 고르면 미리 채울 끝내는 날 — 매일은 한 달, 매주는 석 달, 매월은 여섯 달 뒤다. */
export function defaultLastYmd(unit: RepeatUnit, firstYmd: string): string {
  if (!isStorageYmd(firstYmd)) return '';
  const months = { DAY: 1, WEEK: 3, MONTH: 6 }[unit];
  const year = Number(firstYmd.slice(0, 4));
  const month = Number(firstYmd.slice(4, 6)) - 1 + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return toYmd(Date.UTC(year, month, Math.min(Number(firstYmd.slice(6, 8)), lastDay)));
}

export function displayDate(ymd: string): string {
  const parsed = parseStorageYmd(ymd);
  return parsed ? formatYmdDashWeekday(parsed) : '-';
}

/** 회차의 날짜를 한 줄로 줄인다. 앞의 셋만 적고 나머지는 수로 적는다. */
export function summarizeDates(ymds: readonly string[]): string {
  const shown = ymds.slice(0, 3).map(displayDate).join(', ');
  return ymds.length > 3 ? `${shown} 외 ${ymds.length - 3}건` : shown;
}
