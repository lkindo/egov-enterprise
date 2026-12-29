import type { Meeting, MeetingTodo } from '@/services/business/meeting/meetingService';

/** 참석자·안건·할 일이 하나씩 있는, 작성 중인 내 회의록. */
export const meeting = (overrides: Partial<Meeting> = {}): Meeting => ({
  mtgSn: 7, version: 3, mtgNm: '주간 회의', mtgYmd: '20261228', mtgBgngHm: '1000', mtgEndHm: '1100', mtgPlcNm: '3층 회의실', mtgSttsCd: 'DRAFT', cfmtnCycl: 0,
  authorNm: '김서기', attached: false,
  attendees: [{ esntlId: 'USR_2', userNm: '이참석', ognzNm: '총무과' }],
  agendas: [{ agndNm: '예산', agndCn: '원안대로 정한다.' }],
  todos: [todo()],
  changes: [], actions: ['EDIT', 'CONFIRM', 'DELETE'], ...overrides,
});

export const todo = (overrides: Partial<MeetingTodo> = {}): MeetingTodo =>
  ({ mtgTodoSn: 11, todoNm: '견적 받기', picId: 'USR_2', picNm: '이참석', ddlnYmd: '20270105', mine: false, ...overrides });

export const failure = (status: number, data: object = {}) => Object.assign(new Error('request failed'), { isAxiosError: true, response: { status, data } });
