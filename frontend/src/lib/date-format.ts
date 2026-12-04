const KOREAN_WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

function assertValidDate(date: Date): void {
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid time value');
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function pad4(value: number): string {
  return String(value).padStart(4, '0');
}

/** 로컬 날짜를 `yyyy-MM-dd` 형식으로 직렬화한다. */
export function formatYmdDash(date: Date): string {
  assertValidDate(date);
  return `${pad4(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 로컬 날짜를 `yyyyMMdd` 형식으로 직렬화한다. */
export function formatYmdCompact(date: Date): string {
  assertValidDate(date);
  return `${pad4(date.getFullYear())}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

/** 로컬 날짜를 `yyyyMM` 형식으로 직렬화한다. */
export function formatYmCompact(date: Date): string {
  assertValidDate(date);
  return `${pad4(date.getFullYear())}${pad2(date.getMonth() + 1)}`;
}

/** 로컬 시각을 `HH:mm:ss` 형식으로 직렬화한다. */
export function formatHms(date: Date): string {
  assertValidDate(date);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** 로컬 날짜를 `yyyy년 M월` 형식으로 직렬화한다. */
export function formatKoreanYearMonth(date: Date): string {
  assertValidDate(date);
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월`;
}

/** 로컬 날짜를 `yyyy년 M월 d일 (E)` 형식으로 직렬화한다. */
export function formatKoreanMonthDayWeekday(date: Date): string {
  assertValidDate(date);
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일 (${KOREAN_WEEKDAYS[date.getDay()]})`;
}

/** 로컬 날짜를 `yyyy-MM-dd (E)` 형식으로 직렬화한다. */
export function formatYmdDashWeekday(date: Date): string {
  assertValidDate(date);
  return `${formatYmdDash(date)} (${KOREAN_WEEKDAYS[date.getDay()]})`;
}
