import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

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

import {
  externalHrAdminService,
  type ExternalHrCreateInput,
} from '@/services/foundation/operation/ExternalHrAdminService';
import { rewardAdminService } from '@/services/foundation/operation/RewardAdminService';
import { createExternalHrOperation } from '@/types/generated-operations';
import { smsAdminService } from '@/services/foundation/operation/SmsAdminService';
import { surveyParticipationService } from '@/services/foundation/survey/SurveyParticipationService';
import { manualAdminService } from '@/services/foundation/user/ManualAdminService';
import { policyAdminService } from '../PolicyAdminService';
const success = <T,>(data: T) => ({
  success: true as const,
  code: 'S000',
  message: 'success',
  data,
});

describe('foundation ordinary generated boundary wave4', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.requestRaw.mockResolvedValue(success(null));
  });

  it.each([undefined, null])('survey optional descriptions and dates may be %s without hiding the whole list', async (empty) => {
    const survey = { srvySn: 7, srvyTtl: '제목만 작성한 설문', srvyTmpltSn: 1 };
    const response = { ...survey, srvyPrps: empty, srvyWrtGdCn: empty, srvyTrgt: empty,
      srvyBgngYmd: empty, srvyEndYmd: empty, frstRgtrId: empty, crtDt: empty };
    client.getRaw.mockResolvedValueOnce(success({ list: [response], total: 1, page: 1, size: 10, totalPage: 1 }));
    const page = await surveyParticipationService.getSurveys({ page: 1, size: 10 });
    expect(page).toMatchObject({
      list: [{ ...survey, srvyPrps: '', srvyWrtGdCn: '', srvyTrgt: '', srvyBgngYmd: '', srvyEndYmd: '', crtDt: '' }],
      total: 1,
    });
    expect(page.list[0]).not.toHaveProperty('frstRgtrId');
  });

  it.each([undefined, null])('옛 설문 문항·항목의 비어 있는(%s) 순번·유형·최대 선택 수·기타 여부·등록 정보가 문항 목록 전체를 막지 않는다', async (empty) => {
    const question = {
      srvyQstnSn: 11, srvySn: 7, qstnSn: empty, qstnTypeCd: empty, qstnCn: '옛 문항', maxChcCnt: empty,
      srvyTmpltSn: 1, frstRgtrId: empty, crtDt: empty, srvyVersion: 3,
      items: [{ srvyArtclSn: 21, srvyQstnSn: 11, srvySn: 7, artclSn: empty, artclCn: '옛 항목', etcAnsYn: empty,
        srvyTmpltSn: 1, frstRgtrId: empty, crtDt: empty, srvyVersion: 3 }],
    };
    client.getRaw.mockResolvedValueOnce(success([question]));

    // 최대 선택 수가 비면 하나만 고르고(서버 판정과 같다), 기타 여부가 비면 기타 항목이 아니다.
    await expect(surveyParticipationService.getQuestions(7)).resolves.toStrictEqual([{
      srvyQstnSn: 11, srvySn: 7, qstnTypeCd: '', qstnCn: '옛 문항', maxChcCnt: 1, srvyTmpltSn: 1, crtDt: '', srvyVersion: 3,
      items: [{ srvyArtclSn: 21, srvyQstnSn: 11, srvySn: 7, artclCn: '옛 항목', etcAnsYn: 'N', srvyTmpltSn: 1, crtDt: '', srvyVersion: 3 }],
    }]);
  });

  it('설문 문항·항목은 식별자가 없거나 값의 형이 다르면 여전히 거부한다', async () => {
    const item = { srvyArtclSn: 21, srvyQstnSn: 11, srvySn: 7, artclCn: '항목', srvyTmpltSn: 1, srvyVersion: 3 };
    const question = { srvyQstnSn: 11, srvySn: 7, qstnCn: '문항', srvyTmpltSn: 1, srvyVersion: 3, items: [item] };
    for (const broken of [
      { ...question, srvyQstnSn: undefined },
      { ...question, maxChcCnt: '2' },
      { ...question, items: [{ ...item, srvyArtclSn: undefined }] },
      { ...question, items: [{ ...item, etcAnsYn: 1 }] },
    ]) {
      client.getRaw.mockResolvedValueOnce(success([broken]));
      await expect(surveyParticipationService.getQuestions(7)).rejects.toThrow();
    }
  });

  it('survey response still rejects missing identity and malformed optional text', async () => {
    for (const survey of [
      { srvyTtl: 'missing id', srvyTmpltSn: 1 },
      { srvySn: 7, srvyTtl: 'bad text', srvyTmpltSn: 1, srvyPrps: 123 },
    ]) {
      client.getRaw.mockResolvedValueOnce(success({ list: [survey], total: 1, page: 1, size: 10, totalPage: 1 }));
      await expect(surveyParticipationService.getSurveys({ page: 1, size: 10 })).rejects.toThrow();
    }
  });

  it('operation external HR list uses its exact generated query', async () => {
    const page = { list: [], total: 0, page: 1, size: 10, totalPage: 0 };
    client.getRaw.mockResolvedValueOnce(success(page));

    await expect(externalHrAdminService.getExternalHrList({ name: 'Kim', page: 1, size: 10 }))
      .resolves.toStrictEqual(page);
    expect(client.getRaw).toHaveBeenCalledWith('admin/operation/external-hr', {
      params: { name: 'Kim', page: 1, size: 10 },
    });
  });

  it('operation mutations and reward list use their exact generated descriptors', async () => {
    const externalHr = { evntSn: 1, otsdHrId: 'OUTSIDE_1', otsdHrNm: 'Kim' };
    // [2026-10-18] 수상자·포상 코드는 요청·응답 계약 모두 필수다(물리 컬럼 NOT NULL).
    const reward = { rwrdSn: 2, rwardNm: 'Award', rwardwnrId: 'U1', rwardCode: 'R01' };
    const page = { list: [reward], total: 1, page: 1, size: 10, totalPage: 1 };
    client.requestRaw
      .mockResolvedValueOnce(success(externalHr))
      .mockResolvedValueOnce(success(reward));
    client.getRaw.mockResolvedValueOnce(success(page));

    await expect(externalHrAdminService.createExternalHr(externalHr)).resolves.toStrictEqual(externalHr);
    await expect(rewardAdminService.getRewardList({ name: 'Award', page: 1, size: 10 }))
      .resolves.toStrictEqual(page);
    await expect(rewardAdminService.createReward(reward)).resolves.toStrictEqual(reward);

    expect(client.requestRaw).toHaveBeenNthCalledWith(1, {
      url: 'admin/operation/external-hr',
      method: 'post',
      data: externalHr,
    });
    expect(client.getRaw).toHaveBeenCalledWith('admin/operation/rewards', {
      params: { name: 'Award', page: 1, size: 10 },
    });
    expect(client.requestRaw).toHaveBeenNthCalledWith(2, {
      url: 'admin/operation/rewards',
      method: 'post',
      data: reward,
    });
  });

  it('external HR creation rejects all server-owned audit fields before transport', async () => {
    type ServerOwnedAuditField = Extract<
      keyof ExternalHrCreateInput,
      'crtDt' | 'frstRgtrId' | 'mdfcnDt' | 'lastMdfrId'
    >;
    expectTypeOf<ServerOwnedAuditField>().toEqualTypeOf<never>();
    expectTypeOf<Parameters<typeof externalHrAdminService.createExternalHr>[0]>()
      .toEqualTypeOf<ExternalHrCreateInput>();

    expect(createExternalHrOperation.requestForbiddenPaths).toStrictEqual([
      ['crtDt'],
      ['frstRgtrId'],
      ['mdfcnDt'],
      ['lastMdfrId'],
    ]);

    for (const field of ['crtDt', 'frstRgtrId', 'mdfcnDt', 'lastMdfrId']) {
      await expect(externalHrAdminService.createExternalHr({
        evntSn: 1,
        otsdHrId: 'OUTSIDE_1',
        [field]: 'forged-audit-value',
      } as never)).rejects.toThrow('생성 API 요청에 허용되지 않은 필드가 있습니다.');
    }
    expect(client.requestRaw).not.toHaveBeenCalled();
  });

  it('SMS send exposes the generated numeric response directly', async () => {
    client.requestRaw.mockResolvedValueOnce(success(17));
    const body = {
      sndngTelno: '0212345678',
      sndngCn: 'generated SMS',
      recipients: [{ rcptnTelno: '01012345678' }],
    };

    await expect(smsAdminService.sendSms(body)).resolves.toBe(17);
    expect(client.requestRaw).toHaveBeenCalledWith({
      url: 'admin/operation/sms',
      method: 'post',
      data: body,
    });
  });

  it('policy update uses the generated type path and void response', async () => {
    const body = { plcyTtl: 'Privacy', plcyCn: 'Contents' };
    await policyAdminService.updatePolicy('PRIVACY', body);

    expect(client.requestRaw).toHaveBeenCalledWith({
      url: 'admin/system/policies/PRIVACY',
      method: 'put',
      data: body,
    });
  });
  it('manual creation returns the generated numeric identifier', async () => {
    client.requestRaw.mockResolvedValueOnce(success(31));
    const body = {
      onlnMnlNm: 'Guide',
      onlnMnlSeCd: 'GNR',
      onlnMnlDfn: '/guide',
      onlnMnlExpln: 'Guide contents',
    };

    await expect(manualAdminService.createManual(body)).resolves.toBe(31);
    expect(client.requestRaw).toHaveBeenCalledWith({
      url: 'help/manuals',
      method: 'post',
      data: body,
    });
  });

  /*
    [2026-09-08 PD-MYPG-001] 마이페이지 콘텐츠 경계 계약 2건을 걷었다 — 그 API·서비스·화면을
    함께 제거했기 때문이다. tb_indv_pg_conts 는 시드도 생성 경로도 없고, 무엇보다 **그 값을 읽는
    화면이 없다**(대시보드 위젯 SPI 구현 2개가 이 값을 쓰지 않는다) — 켜고 꺼도 어디에도
    나타나지 않으므로 소비처를 먼저 정하기로 했다. 엔티티·테이블은 남는다.
  */


  it('survey response submission uses the exact generated path and response', async () => {
    client.requestRaw.mockResolvedValueOnce(success(55));
    const body = {
      rspnsNm: 'respondent',
      srvyVersion: 0,
      answers: [{ srvyQstnSn: 1, srvyArtclSn: 2, rspdntAnsCn: 'answer' }],
    };

    await expect(surveyParticipationService.submitAnswers(7, body)).resolves.toBe(55);
    expect(client.requestRaw).toHaveBeenCalledWith({
      url: 'surveys/7/responses',
      method: 'post',
      data: body,
    });
  });

  it('survey read operations use exact paths and preserve their public adapters', async () => {
    const survey = {
      srvySn: 7,
      srvyTtl: 'Service survey',
      srvyPrps: 'Quality',
      srvyWrtGdCn: 'Choose one',
      srvyTrgt: 'Users',
      srvyBgngYmd: '20260801',
      srvyEndYmd: '20260831',
      srvyTmpltSn: 1,
      crtDt: '2026-08-01T00:00:00Z',
    };
    const question = {
      srvyQstnSn: 10,
      srvySn: 7,
      qstnSn: 1,
      qstnTypeCd: '1',
      qstnCn: 'Satisfied?',
      maxChcCnt: 1,
      srvyTmpltSn: 1,
      frstRgtrId: 'admin',
      crtDt: '2026-08-01T00:00:00Z',
      items: [{
        srvyArtclSn: 20,
        srvyQstnSn: 10,
        srvySn: 7,
        artclSn: 1,
        artclCn: 'Yes',
        etcAnsYn: 'N',
        srvyTmpltSn: 1,
        frstRgtrId: 'admin',
        crtDt: '2026-08-01T00:00:00Z',
        srvyVersion: 0,
      }],
      // 문항 목록은 문항보다 먼저 읽은 설문 버전을 문항과 선택지마다 싣는다(필수).
      srvyVersion: 0,
    };
    // 결과 통계(surveys/{srvySn}/stats)는 lib/api/survey 의 getSurveyStats 가 소유하고 그 계약 테스트가 본다.
    const page = { list: [survey], total: 1, page: 1, size: 10, totalPage: 1 };
    client.getRaw
      .mockResolvedValueOnce(success(page))
      .mockResolvedValueOnce(success(survey))
      .mockResolvedValueOnce(success([question]));

    await expect(surveyParticipationService.getSurveys({ page: 1, size: 10, keyword: 'service' }))
      .resolves.toStrictEqual(page);
    await expect(surveyParticipationService.getSurvey(7)).resolves.toStrictEqual(survey);
    await expect(surveyParticipationService.getQuestions(7)).resolves.toStrictEqual([question]);

    expect(client.getRaw).toHaveBeenNthCalledWith(1, 'surveys', {
      params: { page: 1, size: 10, keyword: 'service' },
    });
    expect(client.getRaw).toHaveBeenNthCalledWith(2, 'surveys/7', undefined);
    expect(client.getRaw).toHaveBeenNthCalledWith(3, 'surveys/7/questions', undefined);
  });
});
