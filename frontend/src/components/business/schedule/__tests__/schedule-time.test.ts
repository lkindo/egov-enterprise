import { describe, expect, it } from 'vitest';
import {
  defaultTimes,
  endAfterMovingStart,
  fromTimeInput,
  reminderAfterToggle,
  reminderPassed,
  scheduleWhenLines,
} from '../schedule-time';
import { toDisplayTime } from '@/lib/format-date';

describe('일정의 날짜·시각 규칙', () => {
  it.each([
    [{ schdlBgngYmd: '20261224', schdlEndYmd: '20261224' }, ['2026-12-24 (목)', '종일']],
    [{ schdlBgngYmd: '20261224', schdlEndYmd: null }, ['2026-12-24 (목)', '종일']],
    [{ schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '0930', schdlEndHm: '1000' }, ['2026-12-24 (목)', '09:30 ~ 10:00']],
    [{ schdlBgngYmd: '20261224', schdlEndYmd: '20261226' }, ['2026-12-24 (목) ~', '2026-12-26 (토) 종일']],
    [{ schdlBgngYmd: '20261224', schdlEndYmd: '20261225', schdlBgngHm: '2300', schdlEndHm: '0100' }, ['2026-12-24 (목) 23:00 ~', '2026-12-25 (금) 01:00']],
    [{ schdlBgngYmd: undefined, schdlEndYmd: undefined }, ['-', '종일']],
  ])('일시를 두 줄로 나눈다: %o', (schedule, expected) => {
    expect(scheduleWhenLines(schedule)).toEqual(expected);
  });

  it('시각을 저장 형식과 입력 형식으로 오간다', () => {
    expect(toDisplayTime('0930')).toBe('09:30');
    expect(toDisplayTime('2460')).toBe('');
    expect(fromTimeInput('09:30')).toBe('0930');
    expect(fromTimeInput('09:30:00')).toBe('0930');
    expect(fromTimeInput('')).toBe('');
  });

  describe('시작을 옮길 때의 종료', () => {
    const period = { beginYmd: '20261224', beginHm: '1400', endYmd: '20261224', endHm: '1530' };

    it('종료보다 앞이면 종료를 그대로 둔다', () => {
      expect(endAfterMovingStart(period, { ymd: '20261224', hm: '1500' }, false)).toBeNull();
    });

    it('종료와 같거나 뒤면 길이를 지키며 옮긴다', () => {
      expect(endAfterMovingStart(period, { ymd: '20261224', hm: '1530' }, false)).toEqual({ ymd: '20261224', hm: '1700' });
      expect(endAfterMovingStart(period, { ymd: '20261231', hm: '2300' }, false)).toEqual({ ymd: '20270101', hm: '0030' });
    });

    it('종일은 날짜 길이를 지키고 같은 날이면 그대로 둔다', () => {
      const days = { ...period, endYmd: '20261226' };
      expect(endAfterMovingStart(days, { ymd: '20261226', hm: '1400' }, true)).toBeNull();
      expect(endAfterMovingStart(days, { ymd: '20261230', hm: '1400' }, true)).toEqual({ ymd: '20270101', hm: '1530' });
    });

    it('길이를 알 수 없으면 한 시간으로, 비어 있는 값이면 건드리지 않는다', () => {
      expect(endAfterMovingStart({ ...period, beginHm: '' }, { ymd: '20261224', hm: '1600' }, false)).toEqual({ ymd: '20261224', hm: '1700' });
      expect(endAfterMovingStart(period, { ymd: '', hm: '1600' }, false)).toBeNull();
      expect(endAfterMovingStart({ ...period, endHm: '' }, { ymd: '20261224', hm: '1600' }, false)).toBeNull();
    });
  });

  it.each([
    // 한국 09:10, 21:59, 22:00, 23:30
    ['2026-12-24T00:10:00Z', { begin: '1000', end: '1100' }],
    ['2026-12-24T12:59:00Z', { begin: '2200', end: '2300' }],
    ['2026-12-24T13:00:00Z', { begin: '0900', end: '1000' }],
    ['2026-12-24T14:30:00Z', { begin: '0900', end: '1000' }],
  ])('종일을 끄면 한국의 다음 정시부터 한 시간이고 늦은 밤이면 오전 9시부터다: %s', (now, expected) => {
    expect(defaultTimes(new Date(now))).toEqual(expected);
  });

  it('종일을 켜고 끌 때 새 짝에도 있는 미리 알림은 두고, 아니면 기본값을 고른다', () => {
    expect(reminderAfterToggle('DAY1', true)).toBe('DAY1');
    expect(reminderAfterToggle('MIN10', true)).toBe('');
    expect(reminderAfterToggle('DAY0', false)).toBe('MIN30');
    expect(reminderAfterToggle('', false)).toBe('MIN30');
    expect(reminderAfterToggle('', true)).toBe('');
  });

  it('미리 알림의 때는 한국 시각으로 지났는지 본다', () => {
    // 한국 2026-12-24 09:00
    const now = new Date('2026-12-24T00:00:00Z');
    expect(reminderPassed('MIN30', '20261224', '0930', false, now)).toBe(true);
    expect(reminderPassed('MIN30', '20261224', '0931', false, now)).toBe(false);
    expect(reminderPassed('DAY1', '20261225', '0900', false, now)).toBe(true);
    expect(reminderPassed('DAY1', '20261226', '', true, now)).toBe(false);
    expect(reminderPassed('DAY0', '20261224', '', true, now)).toBe(true);
    expect(reminderPassed('', '20261224', '0800', false, now)).toBe(false);
    expect(reminderPassed('MIN30', '20261224', '', false, now)).toBe(false);
  });
});
