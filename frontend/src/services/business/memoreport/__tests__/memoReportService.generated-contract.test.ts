import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  getRaw: vi.fn(),
  requestRaw: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ default: client }));

import { memoReportService, type MemoReportInput, type MemoInstructionInput } from '../memoReportService';
import { createMemoReportOperation, updateMemoReportOperation } from '@/types/generated-operations';
import {
  MemoReportDtoRequestSchema,
  MemoReportDtoResponseSchema,
  MemoReportDtoSchema,
} from '@/types/generated-zod';

describe('memoReportService generated instruction contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.requestRaw.mockResolvedValue({
      success: true,
      code: 'S000',
      message: '성공',
      data: null,
    });
  });

  it('generated MemoInstructionRequest 객체 본문으로 전송한다', async () => {
    await memoReportService.updateDrctMatter(17, { drctnMttr: '검토 후 조치', instructionReadToken: 'a'.repeat(64) });

    expect(client.requestRaw).toHaveBeenCalledWith({
      url: 'memo-reports/17/instr-cn',
      method: 'patch',
      data: { drctnMttr: '검토 후 조치', instructionReadToken: 'a'.repeat(64) },
    });
  });

  it('공백과 4000자 초과 지시사항은 네트워크 전에 거부하고 4000자는 허용한다', async () => {
    await expect(memoReportService.updateDrctMatter(17, { drctnMttr: '   ', instructionReadToken: 'a'.repeat(64) })).rejects.toThrow();
    await expect(memoReportService.updateDrctMatter(17, { drctnMttr: '가'.repeat(4001), instructionReadToken: 'a'.repeat(64) })).rejects.toThrow();
    expect(client.requestRaw).not.toHaveBeenCalled();

    const maxInstruction = '가'.repeat(4000);
    await expect(memoReportService.updateDrctMatter(17, { drctnMttr: maxInstruction, instructionReadToken: 'a'.repeat(64) })).resolves.toBeUndefined();
    expect(client.requestRaw).toHaveBeenCalledTimes(1);
    expect(client.requestRaw).toHaveBeenCalledWith({
      url: 'memo-reports/17/instr-cn',
      method: 'patch',
      data: { drctnMttr: maxInstruction, instructionReadToken: 'a'.repeat(64) },
    });
  });

  it.each([undefined, null, '', 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64), 1])('읽은 내용 정보 %j가 유효하지 않으면 전송하지 않는다', async (instructionReadToken) => {
    await expect(memoReportService.updateDrctMatter(17, { drctnMttr: '지시', instructionReadToken } as MemoInstructionInput)).rejects.toThrow();
    expect(client.requestRaw).not.toHaveBeenCalled();
  });

  it('예전 문자열 요청은 최신 내용을 임의로 채우지 않고 거부한다', async () => {
    await expect(memoReportService.updateDrctMatter(17, '지시' as never)).rejects.toThrow();
    expect(client.getRaw).not.toHaveBeenCalled();
    expect(client.requestRaw).not.toHaveBeenCalled();
  });

  it('오래된 내용의 409는 그대로 반환하고 재조회나 자동 저장을 하지 않는다', async () => {
    const conflict = { response: { status: 409 } };
    client.requestRaw.mockRejectedValueOnce(conflict);
    await expect(memoReportService.updateDrctMatter(17, { drctnMttr: '지시', instructionReadToken: 'a'.repeat(64) })).rejects.toBe(conflict);
    expect(client.requestRaw).toHaveBeenCalledTimes(1);
    expect(client.getRaw).not.toHaveBeenCalled();
  });

  it('목록·상세·CRUD가 operation descriptor의 경로와 메서드로만 실행된다', async () => {
    const responseReport = { memoRptSn: 17, rptTtl: '보고', rptrId: 'USER', rptCn: '내용' };
    const requestReport = { rptTtl: '보고', rptrId: 'USER', rptCn: '내용' };
    client.getRaw
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: { list: [], total: 0, page: 1, size: 10, totalPage: 0 } })
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: { list: [], total: 0, page: 1, size: 10, totalPage: 0 } })
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: { list: [], total: 0, page: 1, size: 10, totalPage: 0 } })
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: responseReport });
    client.requestRaw
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: 18 })
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: null })
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: null });

    await memoReportService.getMemoReports({ searchKeyword: '보고', unreadOnly: true, instructed: false, page: 1, size: 10 });
    await memoReportService.getMyReports({ unreadOnly: true, page: 1, size: 10 });
    await memoReportService.getReceivedReports({ instructed: true, page: 1, size: 10 });
    await memoReportService.getMemoReport(17);
    await memoReportService.createMemoReport(requestReport);
    await memoReportService.updateMemoReport(17, requestReport);
    await memoReportService.deleteMemoReport(17, 5);

    expect(client.getRaw).toHaveBeenNthCalledWith(1, 'memo-reports', {
      params: { searchKeyword: '보고', unreadOnly: true, instructed: false, page: 1, size: 10 },
    });
    expect(client.getRaw).toHaveBeenNthCalledWith(2, 'memo-reports/my', {
      params: { unreadOnly: true, page: 1, size: 10 },
    });
    expect(client.getRaw).toHaveBeenNthCalledWith(3, 'memo-reports/received', {
      params: { instructed: true, page: 1, size: 10 },
    });
    expect(client.getRaw).toHaveBeenNthCalledWith(4, 'memo-reports/17', undefined);
    expect(client.requestRaw).toHaveBeenNthCalledWith(1, {
      url: 'memo-reports', method: 'post', data: requestReport,
    });
    expect(client.requestRaw).toHaveBeenNthCalledWith(2, {
      url: 'memo-reports/17', method: 'put', data: requestReport,
    });
    expect(client.requestRaw).toHaveBeenNthCalledWith(3, {
      url: 'memo-reports/17', method: 'delete', params: { version: 5 },
    });
  });

  it('서버 소유 필드는 생성 요청 타입과 transport 경계에서 모두 거부한다', async () => {
    const serverOwnedFields = [
      'memoRptSn',
      'userId',
      'wrterNm',
      'rptrNm',
      'drctnMttr',
      'drctnMttrRegDt',
      'rptrInqDt',
      'crtDt',
      // 수정·삭제 capability는 서로 독립적인 서버 판정이며 요청에서 받지 않는다.
      'editable',
      'deletable',
      // [2026-10-01] 지시 가능 여부도 서버 판정이다(지시 기능 권한 + 수신자 — 2026-10-16 GAP-MEMO-001 부터 관리자 우회 없음).
      'instructable',
      'instructionReadToken',
      'attachments',
    ] as const;
    type ServerOwnedField = Extract<keyof MemoReportInput, (typeof serverOwnedFields)[number]>;
    expectTypeOf<ServerOwnedField>().toEqualTypeOf<never>();

    const forbiddenPaths = serverOwnedFields.map((field) => [field]);
    expect(createMemoReportOperation.requestForbiddenPaths).toStrictEqual(forbiddenPaths);
    expect(updateMemoReportOperation.requestForbiddenPaths).toStrictEqual(forbiddenPaths);
    expect(Object.keys(MemoReportDtoRequestSchema.shape).sort()).toStrictEqual(
      ['rptTtl', 'memoRptYmd', 'rptrId', 'rptCn', 'atchFileSn', 'version'].sort(),
    );
    expect(Object.keys(MemoReportDtoSchema.shape)).toEqual(expect.arrayContaining([...serverOwnedFields]));
    expect(Object.keys(MemoReportDtoResponseSchema.shape).sort()).toStrictEqual(
      Object.keys(MemoReportDtoSchema.shape).sort(),
    );

    for (const field of serverOwnedFields) {
      const values = field === 'editable' || field === 'deletable' || field === 'instructable' ? [true, false] : ['forged-value'];
      for (const value of values) {
        const forged = { rptTtl: '보고', rptrId: 'USER', [field]: value };
        await expect(memoReportService.createMemoReport(forged as never))
          .rejects.toThrow('생성 API 요청에 허용되지 않은 필드가 있습니다.');
        await expect(memoReportService.updateMemoReport(17, forged as never))
          .rejects.toThrow('생성 API 요청에 허용되지 않은 필드가 있습니다.');
      }
    }
    expect(client.requestRaw).not.toHaveBeenCalled();
  });

  it.each([
    { editable: true, deletable: false },
    { editable: false, deletable: true },
    { editable: true, deletable: true },
    { editable: false, deletable: false },
  ])('응답 파싱이 수정($editable)·삭제($deletable) 판정을 독립적으로 보존한다', async (capabilities) => {
    const report = { memoRptSn: 17, rptTtl: '보고', rptrId: 'USER', ...capabilities };
    expect(MemoReportDtoResponseSchema.parse(report)).toMatchObject(capabilities);
    client.getRaw
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: report })
      .mockResolvedValueOnce({ success: true, code: 'S000', message: '성공', data: { list: [report], total: 1, page: 1, size: 10, totalPage: 1 } });

    expect(await memoReportService.getMemoReport(17)).toMatchObject(capabilities);
    const received = await memoReportService.getReceivedReports();
    expect(received.list).toHaveLength(1);
    expect(received.list[0]).toMatchObject(capabilities);
  });

  it.each(['editable', 'deletable'])('응답의 %s는 문자열을 boolean으로 간주하지 않는다', (field) => {
    const result = MemoReportDtoResponseSchema.safeParse({
      memoRptSn: 17, rptTtl: '보고', rptrId: 'USER', [field]: 'true',
    });
    expect(result.success).toBe(false);
  });
});
