import { describe, expect, it } from 'vitest';
import { clockOf, dayShare, defaultPeriod, periodText, shiftDate } from '../reservation-time';

/** 서버의 한국 벽시계를 글자로만 다룬다. 브라우저 시간대가 달라도 결과가 같아야 한다. */
describe('예약의 날짜와 시각', () => {
  it('날짜를 옮길 때 달과 해의 끝, 윤일을 넘긴다', () => {
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDate('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('여러 날에 걸친 예약은 보고 있는 날의 몫만 센다', () => {
    const begin = '2026-12-24T22:00:00';
    const end = '2026-12-26T09:30:00';
    const share = (date: string) => dayShare(date, begin, end);

    expect(share('2026-12-24')).toEqual({ from: 1320, to: 1440 });
    expect(share('2026-12-25')).toEqual({ from: 0, to: 1440 });
    expect(share('2026-12-26')).toEqual({ from: 0, to: 570 });
    expect(`${clockOf(1320)}~${clockOf(1440)}`).toBe('22:00~24:00');
  });

  it('같은 날이면 날짜를 한 번만, 날을 넘기면 두 번 적는다', () => {
    expect(periodText('2026-12-24T09:00:00', '2026-12-24T10:30:00')).toBe('2026-12-24 (목) 09:00 ~ 10:30');
    expect(periodText('2026-12-24T22:00:00', '2026-12-25T01:00:00')).toBe('2026-12-24 (목) 22:00 ~ 2026-12-25 (금) 01:00');
  });

  it('새 예약은 오늘이면 한국의 지금 정시부터, 다른 날이면 9시부터 한 시간이다', () => {
    const now = new Date('2026-12-24T05:42:00Z'); // 한국 14시 42분
    expect(defaultPeriod('2026-12-24', '2026-12-24', now)).toEqual({ beginDate: '2026-12-24', beginTime: '14:00', endDate: '2026-12-24', endTime: '15:00' });
    expect(defaultPeriod('2026-12-28', '2026-12-24', now)).toEqual({ beginDate: '2026-12-28', beginTime: '09:00', endDate: '2026-12-28', endTime: '10:00' });
  });

  it('밤 11시의 새 예약은 다음 날 0시에 끝난다', () => {
    const now = new Date('2026-12-31T14:10:00Z'); // 한국 23시 10분
    expect(defaultPeriod('2026-12-31', '2026-12-31', now)).toEqual({ beginDate: '2026-12-31', beginTime: '23:00', endDate: '2027-01-01', endTime: '00:00' });
  });
});
