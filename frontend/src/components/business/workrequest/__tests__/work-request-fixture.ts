import type { WorkRequest, WorkRequestRecord } from '@/services/business/workrequest/workRequestService';

/** 전산 지원 창구의 접수 대기 요청. */
export const request = (overrides: Partial<WorkRequest> = {}): WorkRequest => ({
  taskDmndSn: 7, version: 3, dmndCnterSn: 1, dmndCnterNm: '전산 지원', dmndTtl: '노트북이 켜지지 않습니다', dmndCn: '어제부터 그렇습니다.',
  dmndSttsCd: 'WAIT', crtDt: '2026-12-25T09:30:00', requesterNm: '김요청', requesterDeptNm: '총무과', mine: false, attached: false,
  actions: [], candidates: [], ...overrides,
});

export const record = (overrides: Partial<WorkRequestRecord>): WorkRequestRecord => ({
  taskDmndPrcsHstrySn: 1, prcsSeCd: 'TALK', dmndCnterNm: '전산 지원', crtDt: '2026-12-25T10:00:00',
  selfAssigned: false, fromRequester: false, mine: false, erased: false, erasable: false, ...overrides,
});

export const failure = (status: number, message: string) => Object.assign(new Error('request failed'), { isAxiosError: true, response: { status, data: { message } } });
