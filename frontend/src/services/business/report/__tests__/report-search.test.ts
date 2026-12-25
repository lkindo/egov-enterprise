import { beforeEach, describe, expect, it, vi } from 'vitest';
import { linkedReport, reportKey } from '../report-reference';
import { searchReports } from '../report-search';

const getReports = vi.hoisted(() => vi.fn());
vi.mock('../reportBoxService', () => ({ reportBoxService: { getReports } }));

const item = (kind: 'WORK' | 'MEMO', reportSn: number, registered: string, reportYmd = '20261201') =>
  ({ kind, reportSn, reportYmd, registeredAt: `${registered}T09:00:00`, title: `보고 ${kind} ${reportSn}`, personNm: '이주임', receiverCount: 1, read: true, answered: false });

describe('통합 검색의 보고 칸', () => {
  beforeEach(() => { getReports.mockReset(); });
  const answer = (received: { list: unknown[]; total?: number }, sent: { list: unknown[]; total?: number }) =>
    getReports.mockImplementation(({ box }: { box: string }) => {
      const page = box === 'RECEIVED' ? received : sent;
      return Promise.resolve({ list: page.list, total: page.total ?? page.list.length });
    });

  it('받은 보고와 보낸 보고를 보고함과 같은 등록 순서로 합치고, 두 보고함에 모두 있는 보고는 받은 보고로 한 번만 보인다', async () => {
    answer({ list: [item('WORK', 5, '2026-12-24'), item('MEMO', 5, '2026-12-20', '20261231')] }, { list: [item('WORK', 9, '2026-12-25'), item('WORK', 5, '2026-12-24')] });

    const { hits, more } = await searchReports('보고');

    expect(hits.map(({ href, badge, facts }) => [href, badge?.label, facts[0]])).toEqual([
      ['/reports/sent?report=WORK-9', '업무 보고', '받는 사람 이주임'],
      ['/reports?report=WORK-5', '업무 보고', '보낸 사람 이주임'],
      ['/reports?report=MEMO-5', '메모 보고', '보낸 사람 이주임'],
    ]);
    expect(more).toBe(false);
    expect(getReports).toHaveBeenCalledWith({ box: 'SENT', unread: false, searchKeyword: '보고', page: 1, size: 10 });
  });

  it('등록 시각이 같으면 보고함처럼 업무 보고를 먼저, 같은 종류는 번호가 큰 것을 먼저 보인다', async () => {
    answer({ list: [item('WORK', 5, '2026-12-24')] }, { list: [item('WORK', 7, '2026-12-24'), item('MEMO', 9, '2026-12-24')] });

    expect((await searchReports('보고')).hits.map((hit) => hit.key)).toEqual(['WORK-7', 'WORK-5', 'MEMO-9']);
  });

  it('열 건까지만 보이고, 어느 보고함에든 더 있으면 더 있다고 알린다', async () => {
    const many = Array.from({ length: 10 }, (_, index) => item('WORK', index + 1, '2026-12-24'));
    answer({ list: many }, { list: [item('WORK', 99, '2026-12-23')] });
    expect(await searchReports('보고')).toMatchObject({ hits: { length: 10 }, more: true });

    answer({ list: [item('WORK', 1, '2026-12-24')], total: 2 }, { list: [] });
    expect((await searchReports('보고')).more).toBe(true);
  });

  it('주소의 보고 값은 종류와 번호가 맞을 때만 읽는다', () => {
    expect(linkedReport(reportKey({ kind: 'MEMO', reportSn: 12 }))).toEqual({ kind: 'MEMO', reportSn: 12 });
    for (const value of [null, '', 'MEMO-0', 'MEMO-', 'memo-1', 'WORK-1x', 'OTHER-1', 'WORK-12345678901234567']) expect(linkedReport(value)).toBeNull();
  });
});
