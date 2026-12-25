import { beforeEach, describe, expect, it, vi } from 'vitest';
import { searchSchedules } from '../schedule-search';

const search = vi.hoisted(() => vi.fn());
vi.mock('@/services/business/schedule/deptScheduleService', () => ({ deptScheduleService: { searchSchedules: search } }));

describe('통합 검색의 일정 칸', () => {
  beforeEach(() => { search.mockReset(); });

  it('공유 범위와 기간, 반복 여부를 말하고 일정을 바로 연다', async () => {
    search.mockResolvedValue([
      { schdlSn: 5, schdlNm: '주간 회의', schdlSeCd: '1', schdlBgngYmd: '20261228', schdlEndYmd: null, repeated: true },
      { schdlSn: 6, schdlNm: '전사 행사', schdlSeCd: '3', schdlBgngYmd: '20261230', schdlEndYmd: '20270102', repeated: false },
      { schdlSn: 7, schdlNm: '옛 일정', schdlSeCd: null, schdlBgngYmd: '20261230', schdlEndYmd: '20261230', repeated: false },
    ]);

    const { hits, more } = await searchSchedules('회의');

    expect(search).toHaveBeenCalledWith('회의');
    expect(hits).toEqual([
      { key: '5', title: '주간 회의', href: '/smart-toolkit/schedule/5', badge: { kind: '공유 범위', label: '부서' }, facts: ['2026-12-28', '반복 일정'] },
      { key: '6', title: '전사 행사', href: '/smart-toolkit/schedule/6', badge: { kind: '공유 범위', label: '전사' }, facts: ['2026-12-30 ~ 2027-01-02'] },
      { key: '7', title: '옛 일정', href: '/smart-toolkit/schedule/7', facts: ['2026-12-30'] },
    ]);
    expect(more).toBe(false);
  });
});
