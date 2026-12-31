vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { vi, describe, it, expect, beforeEach } from 'vitest';
import client from '@/lib/api/client';
import { codeAdminService } from '../CodeAdminService';

vi.mock('@/lib/api/client', () => ({
  default: {
    getRaw: vi.fn(),
    requestRaw: vi.fn(),
  }
}));

// raw transport 가 envelope 를 만들기 전에 거치는 어댑터. 테스트는 method 별 호출을 여기서 단언한다.
const transport = {
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
};

const success = <T,>(data: T) => ({ success: true as const, code: 'S000', message: 'success', data });
const emptyPage = { list: [], total: 0, page: 1, size: 10, totalPage: 0 };

function codeDetailFor(url: string) {
  if (url.includes('/detail/')) {
    return { cdId: 'GRP01', dtlCd: 'DET01', dtlCdNm: 'Detail', dtlCdExpln: '', useYn: 'Y' };
  }
  if (url.includes('/cmmn/')) {
    return { cdId: 'GRP01', cdIdNm: 'Group', cdIdExpln: '', clsfCd: 'CL01', useYn: 'Y' };
  }
  return { clsfCd: 'CL01', clsfCdNm: 'Class', clsfCdExpln: '', useYn: 'Y' };
}

describe('CodeAdminService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(client.getRaw).mockImplementation(async (url, config) => {
      const data = await transport.get(url, config);
      return success(data ?? (url.match(/\/(cl|cmmn|detail)$/) ? emptyPage : codeDetailFor(url)));
    });
    vi.mocked(client.requestRaw).mockImplementation(async ({ url, method, data, ...config }) => {
      if (!url) throw new Error('generated request URL is required');
      const requestConfig = Object.keys(config).length > 0 ? config : undefined;
      if (method === 'post') await transport.post(url, data, requestConfig);
      else if (method === 'put') await transport.put(url, data, requestConfig);
      else if (method === 'delete') await transport.remove(url, requestConfig);
      // [ADR-0036] 자원을 만드는 POST 는 새 식별자를 data 로 돌려준다 — 분류코드 등록은 분류코드 문자열이다.
      return success(method === 'post' && url === 'admin/system/codes/cl' ? 'CL01' : null);
    });
  });

  describe('Classification Code', () => {
    it('getClCodeList should call correct API', async () => {
      await codeAdminService.getClCodeList({ page: 2 });
      expect(transport.get).toHaveBeenCalledWith('admin/system/codes/cl', expect.objectContaining({
        params: expect.objectContaining({ page: 2 })
      }));
    });

    it('createClCode should call post', async () => {
      const data = { clsfCd: 'CL01', clsfCdNm: 'Test', useYn: 'Y' as const };
      await codeAdminService.createClCode(data as any);
      expect(transport.post).toHaveBeenCalledWith('admin/system/codes/cl', data, undefined);
    });

    it('updateClCode should handle string clCode', async () => {
      const data = { clsfCd: 'CL01', clsfCdNm: 'Updated', useYn: 'Y' as const };
      await codeAdminService.updateClCode('CL01', data as any);
      expect(transport.put).toHaveBeenCalledWith('admin/system/codes/cl/CL01', data, undefined);
    });

    /*
      [2026-09-08] deleteClCode·deleteCmmnCode 계약을 걷었다.

      서버의 두 삭제는 논리 삭제(`useYn='N'`)이고, 화면의 분류·그룹 편집 폼에 있는 사용여부
      토글이 `updateClCode`·`updateCmmnCode` 로 **정확히 같은 결과**를 낸다
      (CommonCodeCategory·CommonCodeGroup 의 delete() 와 update(..., useYn, ...) 를 대조).
      오히려 update 는 lastMdfrId 를 남겨 누가 껐는지 기록된다.

      그래서 죽은 위임 메서드를 제거했다. 서버 API 는 남으며 축 1 원장이
      superseded-surface 로 그 사실과 대체 대상을 기계 검증한다.
    */
  });

  describe('Common Code', () => {
    it('getCmmnCodeList should call correct API', async () => {
      await codeAdminService.getCmmnCodeList({ page: 2 });
      expect(transport.get).toHaveBeenCalledWith('admin/system/codes/cmmn', expect.objectContaining({
        params: expect.objectContaining({ page: 2 })
      }));
    });

    it('[2026-10-20] 목록 변환은 서버의 사용처와 낙관적 잠금 버전을 그대로 옮긴다', async () => {
      // 종전 변환이 두 값을 걸러, 읽는 그룹이 '읽지 않음'으로 보이고 분류·그룹·상세 수정이 늘 '버전 없음' 400 이었다.
      const page = (list: unknown[]) => ({ list, total: list.length, page: 1, size: 100, totalPage: 1 });
      transport.get.mockImplementation(async (url: string) => {
        if (url === 'admin/system/codes/cmmn') {
          return page([{ cdId: 'COM075', cdIdNm: '업무구분', cdIdExpln: '', clsfCd: 'CL01', useYn: 'Y', version: 3, usages: ['결재 업무 구분'] }]);
        }
        if (url === 'admin/system/codes/cl') return page([{ clsfCd: 'CL01', clsfCdNm: '분류', clsfCdExpln: '', useYn: 'Y', version: 2 }]);
        if (url === 'admin/system/codes/detail') {
          return page([{ cdId: 'COM075', dtlCd: 'D1', dtlCdNm: '상세', dtlCdExpln: '', useYn: 'Y', version: 5 }]);
        }
        return undefined;
      });

      const groups = await codeAdminService.getCmmnCodeList({ page: 1, size: 100 });
      expect(groups.list[0]).toMatchObject({ cdId: 'COM075', version: 3, usages: ['결재 업무 구분'] });
      const classifications = await codeAdminService.getClCodeList({ page: 1, size: 100 });
      expect(classifications.list[0]).toMatchObject({ clsfCd: 'CL01', version: 2 });
      const details = await codeAdminService.getDetailCodeList({ page: 1, size: 100 });
      expect(details.list[0]).toMatchObject({ dtlCd: 'D1', version: 5 });
    });

    it('updateCmmnCode should use codeId from data', async () => {
      const data = { cdId: 'GRP01', cdIdNm: 'Group', useYn: 'Y' as const };
      await codeAdminService.updateCmmnCode('GRP01', data as any);
      expect(transport.put).toHaveBeenCalledWith('admin/system/codes/cmmn/GRP01', data, undefined);
    });
  });

  describe('Detail Code', () => {
    it('getDetailCodeList should call correct API', async () => {
      await codeAdminService.getDetailCodeList({ page: 2 });
      expect(transport.get).toHaveBeenCalledWith('admin/system/codes/detail', expect.objectContaining({
        params: expect.objectContaining({ page: 2 })
      }));
    });

    it('getDetailCode should call with codeId and code', async () => {
      await codeAdminService.getDetailCode('GRP01', 'DET01');
      expect(transport.get).toHaveBeenCalledWith('admin/system/codes/detail/GRP01/DET01', undefined);
    });

    it('deleteDetailCode should handle arguments', async () => {
      await codeAdminService.deleteDetailCode('GRP01', 'DET01', 3);
      expect(transport.remove).toHaveBeenCalledWith('admin/system/codes/detail/GRP01/DET01', expect.objectContaining({
        params: expect.objectContaining({ version: 3 }),
      }));
    });
  });
});
