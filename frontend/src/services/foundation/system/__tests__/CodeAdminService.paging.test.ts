/**
 * CodeAdminService — 행정코드·기관코드 요청 계약 테스트
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 이 두 화면은 **타입이 전부 통과하는 채로 조회 조건이 통째로 버려지고 있었다.**
 *
 * 서버(`BaseSearchDto`)가 읽는 키는 `searchKeyword`·`page`(1부터)·`size` 뿐이다(ADR-0036 — 당시 이름은
 * `pageIndex`·`pageUnit`). 화면은 `searchWrd`·`pageNo` 를 보내고 있었는데, 이 둘은
 *   - 서버 DTO 에 **필드가 없고**
 *   - 서비스의 변환 대상에도 **없었다**
 * 즉 쿼리스트링에 실려 나가서 조용히 무시됐다. 결과적으로 검색어를 넣어도 목록이 그대로였고,
 * 2·3페이지를 눌러도 늘 1페이지 10건만 나왔다. 총건수만 전체 수로 정확히 표시되므로
 * 사용자는 "있다는데 안 보인다" 상태가 된다.
 *
 * `SearchParams` 의 인덱스 시그니처(`[key: string]: unknown`)가 오타를 전부 삼키므로
 * `tsc` 는 이 결함을 원리적으로 잡지 못한다. 따라서 **실제로 나가는 파라미터**를 여기서 고정한다.
 *
 * 수신 '반영'(process)은 축이 다르다 — 서버가 `@Valid @RequestBody` 를 요구하는데 본문 없이
 * 쿼리 파라미터로만 보내 항상 400(Required request body is missing)이었다. 본문으로 나가는지,
 * 그리고 완료 구분값(`procSe`)을 **클라이언트가 정하지 않는지**를 함께 고정한다.
 *
 * 프로덕션 코드는 수정하지 않는다(관측만 한다).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// client 모듈 전체를 대체한다 — axios 인스턴스/인터셉터를 로드하지 않기 위해 hoisted 로 선언한다.
const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
  getRaw: vi.fn(),
  requestRaw: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ default: client }));

import { codeAdminService } from '../CodeAdminService';

/** `AdminService('/codes')` + category 기본값 'system' → `admin/system/codes` (선행 슬래시 없음). */
const BASE = 'admin/system/codes';
const success = <T,>(data: T) => ({ success: true as const, code: 'S000', message: 'success', data });
const emptyPage = { list: [], total: 0, page: 1, size: 10, totalPage: 0 };

/** 서버 `BaseSearchDto` 가 받지 않는(무시하거나 400 으로 거부하는) 키들 — 옛 페이지 이름 포함(ADR-0036). */
const UNBOUND_KEYS = ['searchWrd', 'pageNo', 'pageIndex', 'pageUnit', 'recordCountPerPage'] as const;

function paramsOf(call: unknown[]): Record<string, unknown> {
  const config = call[1] as { params?: Record<string, unknown> } | undefined;
  return config?.params ?? {};
}

describe('CodeAdminService — 조회 조건이 서버에 실제로 닿는다', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.getRaw.mockImplementation(async (url: string, config?: unknown) => {
      const data = await client.get(url, config);
      return success(data ?? emptyPage);
    });
    client.requestRaw.mockImplementation(async ({ url, method, data, ...config }) => {
      const requestConfig = Object.keys(config).length > 0 ? config : undefined;
      if (method === 'post') await client.post(url, data, requestConfig);
      else if (method === 'put') await client.put(url, data, requestConfig);
      else if (method === 'patch') await client.patch(url, data, requestConfig);
      else if (method === 'delete') await client.delete(url, requestConfig);
      return success(null);
    });
  });

  describe('행정코드 목록 (getAdministCodeList)', () => {
    it('검색어·페이지·페이지당 건수가 서버가 읽는 키로 나간다', async () => {
      await codeAdminService.getAdministCodeList({
        searchKeyword: '종로',
        page: 3,
        size: 50,
      });

      expect(client.get).toHaveBeenCalledTimes(1);
      const [url, config] = client.get.mock.calls[0]!;
      expect(url).toBe(`${BASE}/administ`);
      expect((config as { params: Record<string, unknown> }).params).toMatchObject({
        searchKeyword: '종로',
        page: 3,
        size: 50,
      });
    });

    it('서버가 읽지 않는 searchWrd·옛 페이지 이름으로는 나가지 않는다', async () => {
      await codeAdminService.getAdministCodeList({
        searchKeyword: '종로',
        page: 2,
        size: 10,
      });

      const params = paramsOf(client.get.mock.calls[0]!);
      for (const key of UNBOUND_KEYS) {
        expect(params).not.toHaveProperty(key);
      }
    });

    it('[2026-11-25 V2_155] 목록 행에 낙관적 잠금 버전을 남긴다 — 수정 화면이 그 값을 다시 보낸다', async () => {
      client.get.mockResolvedValueOnce({
        list: [{ admdstCd: '1100000000', admdstSeCd: '1', admdstZoneNm: '서울특별시', upAdmdstCd: '', useYn: 'Y', version: 5 }],
        total: 1, page: 1, size: 10, totalPage: 1,
      });

      const page = await codeAdminService.getAdministCodeList({ page: 1, size: 10 });

      expect(page.list[0]).toMatchObject({ admdstCd: '1100000000', version: 5 });
    });

    it('구역명·구분·상위 코드가 빈 행(최상위·레거시 적재)도 담는다 — 한 행 때문에 목록 전체가 오류가 되지 않는다', async () => {
      client.get.mockResolvedValueOnce({
        list: [{ admdstCd: '1100000000', admdstSeCd: null, admdstZoneNm: null, upAdmdstCd: null, useYn: 'Y', version: 0 }],
        total: 1, page: 1, size: 10, totalPage: 1,
      });

      const page = await codeAdminService.getAdministCodeList({ page: 1, size: 10 });

      expect(page.list[0]).toMatchObject({ admdstCd: '1100000000', admdstSeCd: '', admdstZoneNm: '', upAdmdstCd: '' });
    });

    it('사용 여부가 비어 있는 이관 행(서버가 빈 문자열로 준다)도 생성 응답 계약을 통과하고 빈 값(미지정)으로 담긴다', async () => {
      client.get.mockResolvedValueOnce({
        list: [{ admdstCd: '1100000000', admdstSeCd: '1', admdstZoneNm: '서울특별시', upAdmdstCd: null, useYn: '', version: 0 }],
        total: 1, page: 1, size: 10, totalPage: 1,
      });

      const page = await codeAdminService.getAdministCodeList({ page: 1, size: 10 });

      expect(page.list[0]).toMatchObject({ admdstCd: '1100000000', useYn: '' });
    });
  });

  describe('기관코드 목록 (getInstitutionCodeList)', () => {
    it('검색어·페이지·페이지당 건수가 서버가 읽는 키로 나간다', async () => {
      await codeAdminService.getInstitutionCodeList({
        searchKeyword: '교육청',
        page: 2,
        size: 20,
      });

      const [url, config] = client.get.mock.calls[0]!;
      expect(url).toBe(`${BASE}/institution`);
      expect((config as { params: Record<string, unknown> }).params).toMatchObject({
        searchKeyword: '교육청',
        page: 2,
        size: 20,
      });
    });

    it('기관명이 비어 있는 원장 행도 담는다 — 한 행 때문에 기관 목록 전체가 오류가 되지 않는다', async () => {
      client.get.mockResolvedValueOnce({
        list: [
          { instCd: '1234567', allInstNm: '서울특별시교육청' },
          { instCd: '7654321', allInstNm: null, lwstInstNm: null },
        ],
        total: 2, page: 1, size: 10, totalPage: 1,
      });

      const page = await codeAdminService.getInstitutionCodeList({ page: 1, size: 10 });

      expect(page.list.map((code) => [code.instCd, code.allInstNm])).toEqual([['1234567', '서울특별시교육청'], ['7654321', '']]);
    });

    it('기관코드가 빠진 행은 계약 위반으로 거부한다', async () => {
      client.get.mockResolvedValueOnce({
        list: [{ instCd: null, allInstNm: '서울특별시교육청' }],
        total: 1, page: 1, size: 10, totalPage: 1,
      });

      await expect(codeAdminService.getInstitutionCodeList({ page: 1, size: 10 }))
        .rejects.toThrow('기관코드 응답이 필수 계약과 일치하지 않습니다.');
    });
  });

  describe('기관코드 수신 이력 (getInstitutionCodeRecptnList)', () => {
    it('수신 이력도 같은 키를 쓴다 — 서버가 페이징하므로 페이저가 거짓 번호를 그리지 않는다', async () => {
      await codeAdminService.getInstitutionCodeRecptnList({
        searchKeyword: '교육청',
        page: 4,
        size: 10,
      });

      const [url, config] = client.get.mock.calls[0]!;
      expect(url).toBe(`${BASE}/institution/receptions`);
      expect((config as { params: Record<string, unknown> }).params).toMatchObject({
        searchKeyword: '교육청',
        page: 4,
        size: 10,
      });
    });

    it('기관이 직접 적재해 키 밖의 칸이 비어 있는 행도 담는다 — 한 행 때문에 수신 이력 전체가 오류가 되지 않는다', async () => {
      client.get.mockResolvedValueOnce({
        list: [{
          ocrnYmd: '20261201', instCd: '1234567', jobSn: 1,
          chgSeCd: null, procSe: null, etcCd: null, allInstNm: null, lwstInstNm: null,
          telno: null, faxNo: null, crtYmd: null, ablYmd: null, ablYn: null, crtDt: null, frstRgtrId: null,
        }],
        total: 1, page: 1, size: 10, totalPage: 1,
      });

      const page = await codeAdminService.getInstitutionCodeRecptnList({ page: 1, size: 10 });

      expect(page.list).toHaveLength(1);
      expect(page.list[0]).toMatchObject({
        ocrnYmd: '20261201', instCd: '1234567', jobSn: 1,
        chgSeCd: '', procSe: '', allInstNm: '', telno: '', crtDt: '', frstRgtrId: '',
      });
    });

    it('작업일련번호가 같아도 기관이 다르면 수신 행 식별자가 다르다 — 표의 행 키가 겹치지 않는다', async () => {
      client.get.mockResolvedValueOnce({
        list: [
          { ocrnYmd: '20261201', instCd: '1234567', jobSn: 1 },
          { ocrnYmd: '20261201', instCd: '7654321', jobSn: 1 },
        ],
        total: 2, page: 1, size: 10, totalPage: 1,
      });

      const page = await codeAdminService.getInstitutionCodeRecptnList({ page: 1, size: 10 });

      expect(page.list.map((row) => row.receptionKey)).toEqual(['20261201:1234567:1', '20261201:7654321:1']);
    });

    it('키(발생일자·기관코드·작업일련번호)가 빠진 행은 계약 위반으로 거부한다', async () => {
      client.get.mockResolvedValueOnce({
        list: [{ ocrnYmd: '20261201', instCd: null, jobSn: 1 }],
        total: 1, page: 1, size: 10, totalPage: 1,
      });

      await expect(codeAdminService.getInstitutionCodeRecptnList({ page: 1, size: 10 }))
        .rejects.toThrow('생성 API 응답이 OpenAPI 계약과 일치하지 않습니다.');
    });
  });

  describe('기관코드 수신 반영 (processInstitutionCodeRecptn)', () => {
    it('대상을 쿼리가 아니라 요청 본문으로 보낸다 — 본문이 없으면 서버가 400 을 낸다', async () => {
      await codeAdminService.processInstitutionCodeRecptn({
        ocrnYmd: '20260828',
        instCd: 'INST01',
        jobSn: 7,
      });

      expect(client.post).toHaveBeenCalledTimes(1);
      const [url, body, config] = client.post.mock.calls[0]!;
      expect(url).toBe(`${BASE}/institution/receptions/process`);
      expect(body).toEqual({ ocrnYmd: '20260828', instCd: 'INST01', jobSn: 7 });
      // 본문 대신 쿼리로 실어 보내던 형태로 되돌아가면 red 다.
      expect((config as { params?: unknown } | undefined)?.params).toBeUndefined();
    });

    it('완료 구분값(procSe)을 클라이언트가 정하지 않는다 — 상태 판정은 서버 몫이다', async () => {
      await codeAdminService.processInstitutionCodeRecptn({
        ocrnYmd: '20260828',
        instCd: 'INST01',
        jobSn: 7,
      });

      const [, body] = client.post.mock.calls[0]!;
      expect(body).not.toHaveProperty('procSe');
    });
  });
});
