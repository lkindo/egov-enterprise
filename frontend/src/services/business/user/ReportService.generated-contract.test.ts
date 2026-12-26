import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  getRaw: vi.fn(),
  requestRaw: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ default: client }));

import { reportService } from './ReportService';

const successEnvelope = (data: unknown) => ({
  success: true,
  code: 'S000',
  message: '성공',
  data,
});

describe('ReportService generated contract', () => {
  beforeEach(() => vi.clearAllMocks());

  it('searchCondition·trimmed searchKeyword·scope 를 generated query 계약으로 전달한다', async () => {
    client.getRaw.mockResolvedValueOnce(successEnvelope({ list: [], total: 0, page: 1, size: 10, totalPage: 1 }));

    await reportService.getReports({
      page: 2,
      size: 20,
      searchCondition: '2',
      searchWrd: '  주간  ',
      scope: 'mine',
    });

    expect(client.getRaw).toHaveBeenCalledWith('work-reports', {
      params: {
        page: 2,
        size: 20,
        searchCondition: '2',
        searchKeyword: '주간',
        scope: 'mine',
      },
    });
  });

  it('허용되지 않은 scope 와 공백 검색어를 계약 경계에서 처리한다', async () => {
    client.getRaw.mockResolvedValueOnce(successEnvelope({ list: [], total: 0, page: 1, size: 10, totalPage: 1 }));

    await reportService.getReports({ page: 1, size: 10, searchWrd: '   ' });
    expect(client.getRaw).toHaveBeenCalledWith('work-reports', {
      params: { page: 1, size: 10 },
    });

    client.getRaw.mockClear();
    await expect(reportService.getReports({ scope: 'dept' as never })).rejects.toThrow(
      '생성 API 쿼리 파라미터가 OpenAPI 계약과 일치하지 않습니다.',
    );
    expect(client.getRaw).not.toHaveBeenCalled();
  });
});
