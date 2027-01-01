import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  getRaw: vi.fn(),
  requestRaw: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ default: client }));

import { pollUserService } from './PollUserService';

const successEnvelope = (data: unknown) => ({
  success: true,
  code: 'S000',
  message: '성공',
  data,
});

const poll = {
  pollSn: 4,
  pollNm: '만족도 조사',
  pollBgngYmd: '20260801',
  pollEndYmd: '20260831',
  pollKndCd: '001',
  pollDsuseYn: 'N',
};
const choices = [{ pollArtclNm: '찬성' }, { pollArtclNm: '반대' }];
const create = { ...poll, pollArticles: choices };
const item = { pollSn: 4, pollArtclSn: 8, pollArtclNm: '찬성' };

describe('PollUserService generated contract', () => {
  beforeEach(() => vi.clearAllMocks());

  it('7개 경계를 generated operation으로 실행하고 검색어·update guard를 보존한다', async () => {
    client.getRaw
      .mockResolvedValueOnce(successEnvelope({ list: [poll], total: 1, page: 1, size: 10, totalPage: 1 }))
      .mockResolvedValueOnce(successEnvelope(poll))
      .mockResolvedValueOnce(successEnvelope([item]));
    client.requestRaw
      // [ADR-0036] 등록(POST)은 새 식별자를 data 로 돌려준다(서비스 반환형은 그대로 void).
      .mockResolvedValueOnce(successEnvelope(4))
      .mockResolvedValueOnce(successEnvelope(null))
      .mockResolvedValueOnce(successEnvelope(null))
      .mockResolvedValueOnce(successEnvelope(null));

    await expect(pollUserService.getPollList({
      page: 1,
      size: 20,
      searchCondition: '0',
      searchKeyword: '만족도',
      kind: 'SATISFACTION',
    })).resolves.toMatchObject({ list: [poll], total: 1 });
    await expect(pollUserService.getPollDetail(4)).resolves.toEqual(poll);
    await expect(pollUserService.createPoll(create)).resolves.toBeUndefined();
    await expect(pollUserService.updatePoll(poll)).resolves.toBeUndefined();
    await expect(pollUserService.deletePoll(4, 2)).resolves.toBeUndefined();
    await expect(pollUserService.getPollItemList(4)).resolves.toEqual([item]);
    await expect(pollUserService.participatePoll({ version: 7, pollSn: 4, pollArtclSn: 8 }))
      .resolves.toBeUndefined();

    expect(client.getRaw).toHaveBeenNthCalledWith(1, 'polls', {
      // [결정 21] 종류 조건이 그대로 실린다 — 여론조사·투표 관리 화면이 서로의 항목을 보지 않는다.
      params: { page: 1, size: 20, keyword: '만족도', kind: 'SATISFACTION' },
    });
    expect(client.getRaw).toHaveBeenNthCalledWith(2, 'polls/4', undefined);
    expect(client.getRaw).toHaveBeenNthCalledWith(3, 'polls/4/items', undefined);
    expect(client.requestRaw).toHaveBeenNthCalledWith(1, {
      url: 'polls',
      method: 'post',
      data: create,
    });
    expect(client.requestRaw).toHaveBeenNthCalledWith(2, {
      url: 'polls/4',
      method: 'put',
      data: poll,
    });
    expect(client.requestRaw).toHaveBeenNthCalledWith(3, {
      url: 'polls/4',
      method: 'delete',
      params: { version: 2 },
    });
    expect(client.requestRaw).toHaveBeenNthCalledWith(4, {
      url: 'polls/4/vote/8',
      params: { version: 7 },
      method: 'post',
    });
  });

  it('pollSn 없는 수정은 transport 전에 기존 오류로 거부한다', async () => {
    await expect(pollUserService.updatePoll({ ...poll, pollSn: undefined })).rejects.toThrow(
      'pollSn is required for update',
    );
    expect(client.requestRaw).not.toHaveBeenCalled();
  });

  it('등록은 선택지가 필수이고 수정도 교체할 때에는 선택지가 두 개 이상이어야 한다', async () => {
    await expect(pollUserService.createPoll(poll)).rejects.toThrow('생성 API 요청');
    const singleChoice = { ...poll, pollArticles: choices.slice(0, 1) };
    await expect(pollUserService.updatePoll(singleChoice)).rejects.toThrow('생성 API 요청');
    expect(client.requestRaw).not.toHaveBeenCalled();
  });

  it('등록·수정 모두 투표 기간이 빠지면 전송 전에 거부한다', async () => {
    for (const dates of [{ pollBgngYmd: undefined }, { pollEndYmd: undefined }, { pollEndYmd: '' }]) {
      await expect(pollUserService.createPoll({ ...create, ...dates })).rejects.toThrow('생성 API 요청');
      await expect(pollUserService.updatePoll({ ...poll, ...dates })).rejects.toThrow('생성 API 요청');
    }
    expect(client.requestRaw).not.toHaveBeenCalled();
  });

  it('필수 pollNm이 없는 요청은 generated Zod에서 거부한다', async () => {
    await expect(pollUserService.createPoll({ ...create, pollNm: undefined }))
      .rejects.toThrow('생성 API 요청이 OpenAPI 계약과 일치하지 않습니다.');
    expect(client.requestRaw).not.toHaveBeenCalled();
  });
});
