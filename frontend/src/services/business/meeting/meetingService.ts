import type { QueryClient } from '@tanstack/react-query';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import {
  acknowledgeMeetingOperation, completeMeetingTodoOperation, confirmMeetingOperation, createMeetingDeptJobOperation, createMeetingOperation,
  deleteMeetingOperation, getMeetingOperation, getMeetingsOperation, getMyMeetingTodosOperation, reopenMeetingOperation, updateMeetingOperation,
} from '@/types/generated-operations';

/** 회의록(ADR-0087). 작성자는 서버가 로그인한 사람으로 고정하고, 누가 무엇을 할 수 있는지는 상세의 `actions` 에 싣는다. */
type With<T, Keys extends keyof T> = Omit<T, Keys> & Required<Pick<T, Keys>>;
export type MeetingAction = NonNullable<components['schemas']['MeetingDto']['actions']>[number];
export type MeetingAttendee = With<components['schemas']['MeetingAttendeeDto'], 'esntlId'>;
export type MeetingAgenda = With<components['schemas']['MeetingAgendaDto'], 'agndNm'>;
export type MeetingTodo = With<components['schemas']['MeetingTodoDto'], 'mtgTodoSn' | 'todoNm'>;
export type MeetingChange = With<components['schemas']['MeetingChangeDto'], 'chgTypeCd' | 'cfmtnCycl'>;
export type Meeting = Omit<With<components['schemas']['MeetingDto'], 'mtgSn' | 'version' | 'mtgNm' | 'mtgYmd' | 'mtgBgngHm' | 'mtgEndHm' | 'mtgSttsCd' | 'cfmtnCycl'>,
  'attendees' | 'agendas' | 'todos' | 'changes' | 'actions'>
  & { attendees: MeetingAttendee[]; agendas: MeetingAgenda[]; todos: MeetingTodo[]; changes: MeetingChange[]; actions: MeetingAction[] };
export type MeetingSummary = With<components['schemas']['MeetingSummaryDto'], 'mtgSn' | 'mtgNm' | 'mtgYmd' | 'mtgSttsCd'>;
export type MeetingMyTodo = With<components['schemas']['MeetingMyTodoDto'], 'mtgTodoSn' | 'todoNm' | 'mtgSn' | 'mtgNm' | 'cfmtnCycl'>;
export type MeetingInput = components['schemas']['MeetingSaveRequest'];
export type MeetingStatus = MeetingSummary['mtgSttsCd'];
export type MeetingFilter = 'ALL' | MeetingStatus;
export type MeetingTodoState = 'OPEN' | 'JOB' | 'DONE';

interface Page<T> { list: T[]; total: number }
export interface MeetingSearch { everyone: boolean; status: MeetingFilter; keyword?: string; page: number; size: number }
export interface MeetingTodoSearch { state: MeetingTodoState; page: number; size: number }

export const meetingService = {
  async search(query: MeetingSearch) {
    return executeGeneratedOperation(getMeetingsOperation, { query }) as Promise<Page<MeetingSummary>>;
  },
  async getMyTodos(query: MeetingTodoSearch) {
    return executeGeneratedOperation(getMyMeetingTodosOperation, { query }) as Promise<Page<MeetingMyTodo>>;
  },
  async get(mtgSn: number) {
    return executeGeneratedOperation(getMeetingOperation, { path: { mtgSn } }) as Promise<Meeting>;
  },
  async create(body: MeetingInput) {
    return executeGeneratedOperation(createMeetingOperation, { body }) as Promise<number>;
  },
  async update(mtgSn: number, body: MeetingInput) {
    await executeGeneratedOperation(updateMeetingOperation, { path: { mtgSn }, body });
  },
  async remove(mtgSn: number, version: number) {
    await executeGeneratedOperation(deleteMeetingOperation, { path: { mtgSn }, query: { version } });
  },
  async confirm(mtgSn: number, version: number) {
    await executeGeneratedOperation(confirmMeetingOperation, { path: { mtgSn }, body: { version } });
  },
  async reopen(mtgSn: number, version: number, chgRsn: string) {
    await executeGeneratedOperation(reopenMeetingOperation, { path: { mtgSn }, body: { version, chgRsn } });
  },
  async acknowledge(mtgSn: number, cfmtnCycl: number) {
    await executeGeneratedOperation(acknowledgeMeetingOperation, { path: { mtgSn }, body: { cfmtnCycl } });
  },
  async completeTodo(mtgSn: number, mtgTodoSn: number, cfmtnCycl: number, done: boolean) {
    await executeGeneratedOperation(completeMeetingTodoOperation, { path: { mtgSn, mtgTodoSn }, body: { cfmtnCycl, done } });
  },
  async createDeptJob(mtgSn: number, mtgTodoSn: number, cfmtnCycl: number) {
    return executeGeneratedOperation(createMeetingDeptJobOperation, { path: { mtgSn, mtgTodoSn }, body: { cfmtnCycl } }) as Promise<number>;
  },
};

export const meetingKeys = {
  root: ['meetings'] as const,
  list: ['meetings', 'list'] as const,
  todos: ['meetings', 'todos'] as const,
  detail: (mtgSn: number) => ['meetings', 'detail', mtgSn] as const,
};

/** 회의록을 바꾸면 목록·상세·내 할 일이 함께 낡는다. */
export async function refreshMeetings(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: meetingKeys.root });
}
