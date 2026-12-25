import { beforeEach, describe, expect, it, vi } from 'vitest';
import { searchApprovals } from '../approval-search';

const search = vi.hoisted(() => vi.fn());
vi.mock('@/services/business/user/approval/ApprovalUserService', () => ({ approvalUserService: { search } }));

describe('통합 검색의 결재 칸', () => {
  beforeEach(() => { search.mockReset(); });

  it('결재함과 같은 상태 이름과 문서 번호를 보이고 그 문서를 바로 연다', async () => {
    search.mockResolvedValue([
      { ifmlAtrzSn: 12, docTtl: '예산 요청', aplcntNm: '홍길동', reqYmd: '20261225', aprvYn: 'C' },
      { ifmlAtrzSn: 13, docTtl: null, aplcntNm: null, reqYmd: null, aprvYn: null },
    ]);

    expect((await searchApprovals('예산')).hits).toEqual([
      { key: '12', title: '예산 요청', href: '/approvals?doc=12', badge: { kind: '상태', label: '승인 완료' }, facts: ['문서 번호 12', '기안자 홍길동', '2026-12-25'] },
      { key: '13', title: '(제목 없음)', href: '/approvals?doc=13', facts: ['문서 번호 13', '기안자 알 수 없는 사용자', '-'] },
    ]);
    expect(search).toHaveBeenCalledWith('예산');
  });
});
