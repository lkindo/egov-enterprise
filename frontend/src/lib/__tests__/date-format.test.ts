import { describe, expect, it } from 'vitest';
import {
  formatHms,
  formatKoreanMonthDayWeekday,
  formatKoreanYearMonth,
  formatYmCompact,
  formatYmdCompact,
  formatYmdDash,
  formatYmdDashWeekday,
} from '../date-format';

describe('date-format helpers', () => {
  it('두 자리 패딩·자정·연말 경계를 로컬 필드 기준으로 직렬화한다', () => {
    const janSingleDigit = new Date(2026, 0, 5, 0, 4, 9);
    expect(formatYmdDash(janSingleDigit)).toBe('2026-01-05');
    expect(formatYmdCompact(janSingleDigit)).toBe('20260105');
    expect(formatYmCompact(janSingleDigit)).toBe('202601');
    expect(formatHms(janSingleDigit)).toBe('00:04:09');
    expect(formatKoreanYearMonth(janSingleDigit)).toBe('2026년 1월');

    const endOfYear = new Date(2026, 11, 31, 23, 59, 59);
    expect(formatYmdDash(endOfYear)).toBe('2026-12-31');
    expect(formatYmdCompact(endOfYear)).toBe('20261231');
    expect(formatYmCompact(endOfYear)).toBe('202612');
    expect(formatHms(endOfYear)).toBe('23:59:59');
  });

  it('일요일(0)부터 토요일(6)까지 한국어 요일을 정확히 표기한다', () => {
    // 2026-11-29 는 일요일이다.
    const expected = ['일', '월', '화', '수', '목', '금', '토'];
    expected.forEach((dayName, offset) => {
      const date = new Date(2026, 10, 29 + offset);
      expect(formatYmdDashWeekday(date)).toBe(`${formatYmdDash(date)} (${dayName})`);
      expect(formatKoreanMonthDayWeekday(date)).toBe(
        `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일 (${dayName})`,
      );
    });
  });

  it('유효하지 않은 Date 가 들어오면 조용히 NaN 을 포맷하지 않고 RangeError 를 던진다', () => {
    const invalid = new Date('bogus');
    expect(() => formatYmdDash(invalid)).toThrow(RangeError);
    expect(() => formatYmdCompact(invalid)).toThrow(RangeError);
    expect(() => formatHms(invalid)).toThrow(RangeError);
  });
});
