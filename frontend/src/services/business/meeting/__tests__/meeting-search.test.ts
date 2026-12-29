import { beforeEach, describe, expect, it, vi } from 'vitest';
import { searchMeetings } from '../meeting-search';

const search = vi.hoisted(() => vi.fn());
vi.mock('../meetingService', () => ({ meetingService: { search } }));

const meeting = (mtgSn: number, overrides = {}) => ({ mtgSn, mtgNm: `주간 회의 ${mtgSn}`, mtgYmd: '20261228', mtgSttsCd: 'CFMTN', authorNm: '김서기', mine: false, ...overrides });

describe('통합 검색의 회의록 칸', () => {
  beforeEach(() => { search.mockReset(); });

  it('내가 적었거나 참석한 회의록만 찾아 상세로 잇는다', async () => {
    search.mockResolvedValue({ list: [meeting(3), meeting(2, { mtgSttsCd: 'DRAFT', mine: true }), meeting(1, { authorNm: null })], total: 3 });

    const { hits, more } = await searchMeetings('주간');

    expect(search).toHaveBeenCalledWith({ everyone: false, status: 'ALL', keyword: '주간', page: 1, size: 10 });
    expect(hits.map(({ href, badge, facts }) => [href, badge?.label, ...facts])).toEqual([
      ['/meetings/3', '확정', '2026-12-28', '쓴 사람 김서기'],
      ['/meetings/2', '작성 중', '2026-12-28', '쓴 사람 나'],
      ['/meetings/1', '확정', '2026-12-28', '쓴 사람 삭제된 사용자'],
    ]);
    expect(more).toBe(false);
  });

  it('열 건보다 많으면 더 있다고 알린다', async () => {
    search.mockResolvedValue({ list: [meeting(1)], total: 11 });
    expect((await searchMeetings('회의')).more).toBe(true);
  });
});
