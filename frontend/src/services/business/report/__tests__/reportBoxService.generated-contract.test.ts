import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  getRaw: vi.fn(),
  requestRaw: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ default: client }));

import { reportBoxService } from '../reportBoxService';

describe('reportBoxService generated contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.getRaw.mockResolvedValue({
      success: true,
      code: 'S000',
      message: '성공',
      data: { list: [], total: 0, page: 1, size: 20, totalPage: 0 },
    });
  });

  it('종류·의견 여부·안 읽음·검색어 쿼리를 생성 계약 경로로 전달한다', async () => {
    await reportBoxService.getReports({
      box: 'RECEIVED',
      unread: true,
      kind: 'MEMO',
      answered: false,
      searchKeyword: '주간',
      page: 1,
      size: 20,
    });

    expect(client.getRaw).toHaveBeenCalledWith('report-box', {
      params: {
        box: 'RECEIVED',
        unread: true,
        kind: 'MEMO',
        answered: false,
        searchKeyword: '주간',
        page: 1,
        size: 20,
      },
    });
  });
});
