import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  getRaw: vi.fn(),
  requestRaw: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ default: client }));

import { reservationService } from '../reservationService';

describe('reservationService generated contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.getRaw.mockResolvedValue({
      success: true,
      code: 'S000',
      message: '성공',
      data: { list: [], total: 0, page: 1, size: 20, totalPage: 0 },
    });
  });

  it('내 예약과 예약 자원 목록 필터 쿼리를 생성 계약 경로로 전달한다', async () => {
    await reservationService.getMine({
      past: true,
      rsrcSeCd: 'VHCL',
      cancelled: false,
      searchKeyword: '출장',
      page: 1,
      size: 20,
    });
    await reservationService.getResources({
      rsrcSeCd: 'ROOM',
      useYn: 'Y',
      rsrcNm: '회의실',
      page: 1,
      size: 10,
    });

    expect(client.getRaw).toHaveBeenNthCalledWith(1, 'reservations/mine', {
      params: { past: true, rsrcSeCd: 'VHCL', cancelled: false, searchKeyword: '출장', page: 1, size: 20 },
    });
    expect(client.getRaw).toHaveBeenNthCalledWith(2, 'admin/operation/resources', {
      params: { rsrcSeCd: 'ROOM', useYn: 'Y', rsrcNm: '회의실', page: 1, size: 10 },
    });
  });
});
