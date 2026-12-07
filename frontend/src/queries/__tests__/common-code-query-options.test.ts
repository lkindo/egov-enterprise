import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { getActiveCodesOperation } from '@/types/generated-operations';
import { commonCodeQueryKeys, commonCodeQueryOptions } from '../common-code-query-options';
import { commonCodeKeys } from '../common-code-keys';

vi.mock('@/lib/api/generated-api-client', () => ({ executeGeneratedOperation: vi.fn() }));

describe('업무 화면용 공통코드 조회 옵션', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('관리 API 가 아니라 로그인 사용자용 조회(/api/v1/codes/{codeGroupId})로 그 그룹을 읽는다', async () => {
    const rows = [{ cdId: 'COM075', dtlCd: '01', dtlCdNm: '일반', useYn: 'Y' }];
    vi.mocked(executeGeneratedOperation).mockResolvedValue(rows);
    const client = new QueryClient();

    await expect(client.fetchQuery(commonCodeQueryOptions.activeCodes('COM075'))).resolves.toEqual(rows);

    expect(getActiveCodesOperation.path).toBe('/api/v1/codes/{codeGroupId}');
    expect(executeGeneratedOperation).toHaveBeenCalledWith(getActiveCodesOperation, { path: { codeGroupId: 'COM075' } });
  });

  it('그룹마다 캐시를 나누고, 사용 안 함 코드까지 싣는 관리 화면의 상세 코드 캐시와 키가 겹치지 않는다', () => {
    expect(commonCodeQueryKeys.activeCodes('COM075')).not.toEqual(commonCodeQueryKeys.activeCodes('COM019'));
    expect(commonCodeQueryKeys.activeCodes('COM075')[0]).not.toBe(commonCodeKeys.detailCodes('COM075')[0]);
  });
});
