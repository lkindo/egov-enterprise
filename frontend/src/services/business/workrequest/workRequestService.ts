import type { QueryClient } from '@tanstack/react-query';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import {
  assignWorkRequestOperation,
  cancelWorkRequestOperation,
  completeWorkRequestOperation,
  createRequestDeskOperation,
  createWorkRequestOperation,
  createWorkRequestTalkOperation,
  deleteWorkRequestTalkOperation,
  getMyWorkRequestsOperation,
  getRequestDeskOperation,
  getRequestDesksOperation,
  getWorkRequestDesksOperation,
  getWorkRequestInboxOperation,
  getWorkRequestOperation,
  getWorkRequestRecordsOperation,
  rejectWorkRequestOperation,
  reopenWorkRequestOperation,
  transferWorkRequestOperation,
  updateRequestDeskOperation,
  updateWorkRequestOperation,
} from '@/types/generated-operations';

/**
 * 창구로 보내는 업무 요청(ADR-0078). 요청자는 서버가 로그인한 사람으로 고정한다. 누가 무엇을 할 수 있는지는 서버가 정해 상세의
 * `actions` 에 싣고, 저장할 때 다시 판정한다.
 */
export type WorkRequestStatus = NonNullable<components['schemas']['WorkRequestDto']['dmndSttsCd']>;
export type WorkRequestAction = NonNullable<components['schemas']['WorkRequestDto']['actions']>[number];
export type WorkRequestCandidate = Required<components['schemas']['WorkRequestHandler']>;
export type WorkRequest = Omit<components['schemas']['WorkRequestDto'], 'actions' | 'candidates'>
  & Required<Pick<components['schemas']['WorkRequestDto'], 'taskDmndSn' | 'version' | 'dmndCnterSn' | 'dmndCnterNm' | 'dmndTtl' | 'dmndCn' | 'dmndSttsCd'>>
  & { actions: WorkRequestAction[]; candidates: WorkRequestCandidate[] };
export type WorkRequestSummary = components['schemas']['WorkRequestSummaryDto'] & Required<Pick<components['schemas']['WorkRequestSummaryDto'], 'taskDmndSn' | 'dmndTtl' | 'dmndSttsCd'>>;
export type WorkRequestRecord = components['schemas']['WorkRequestRecordDto'] & Required<Pick<components['schemas']['WorkRequestRecordDto'], 'taskDmndPrcsHstrySn' | 'prcsSeCd'>>;
export type WorkRequestDesk = components['schemas']['WorkRequestDeskDto'] & Required<Pick<components['schemas']['WorkRequestDeskDto'], 'dmndCnterSn' | 'dmndCnterNm'>>;
export type WorkRequestInput = components['schemas']['WorkRequestCreateRequest'];
export type WorkRequestChange = components['schemas']['WorkRequestUpdateRequest'];
export type RequestDesk = components['schemas']['RequestDeskDto'] & Required<Pick<components['schemas']['RequestDeskDto'], 'dmndCnterSn' | 'dmndCnterNm'>>;
export type RequestDeskDetail = components['schemas']['RequestDeskDetailDto'] & Required<Pick<components['schemas']['RequestDeskDetailDto'], 'dmndCnterSn' | 'dmndCnterNm' | 'version'>>;
export type RequestDeskInput = components['schemas']['RequestDeskRequest'];
export type WorkRequestFilter = 'OPEN' | 'WAIT' | 'DOING' | 'CLOSED' | 'ALL';

interface Page<T> {
  list: T[];
  total: number;
}
interface ListSearch {
  status: WorkRequestFilter;
  page: number;
  size: number;
}

export const workRequestService = {
  getDesks: async () =>
    executeGeneratedOperation(getWorkRequestDesksOperation, {}) as Promise<WorkRequestDesk[]>,
  getMine: async (params: ListSearch) =>
    executeGeneratedOperation(getMyWorkRequestsOperation, { query: params }) as Promise<Page<WorkRequestSummary>>,
  getInbox: async (params: ListSearch & { dmndCnterSn?: number }) =>
    executeGeneratedOperation(getWorkRequestInboxOperation, { query: params }) as Promise<Page<WorkRequestSummary>>,
  get: async (taskDmndSn: number) =>
    executeGeneratedOperation(getWorkRequestOperation, { path: { taskDmndSn } }) as Promise<WorkRequest>,
  create: async (body: WorkRequestInput) =>
    executeGeneratedOperation(createWorkRequestOperation, { body }) as Promise<number>,
  update: async (taskDmndSn: number, body: WorkRequestChange) =>
    executeGeneratedOperation(updateWorkRequestOperation, { path: { taskDmndSn }, body }),
  cancel: async (taskDmndSn: number, version: number) =>
    executeGeneratedOperation(cancelWorkRequestOperation, { path: { taskDmndSn }, body: { version } }),
  assign: async (taskDmndSn: number, version: number, picId: string) =>
    executeGeneratedOperation(assignWorkRequestOperation, { path: { taskDmndSn }, body: { version, picId } }),
  transfer: async (taskDmndSn: number, version: number, dmndCnterSn: number, prcsCn: string) =>
    executeGeneratedOperation(transferWorkRequestOperation, { path: { taskDmndSn }, body: { version, dmndCnterSn, prcsCn } }),
  reject: async (taskDmndSn: number, version: number, prcsCn: string) =>
    executeGeneratedOperation(rejectWorkRequestOperation, { path: { taskDmndSn }, body: { version, prcsCn } }),
  complete: async (taskDmndSn: number, version: number, prcsCn: string) =>
    executeGeneratedOperation(completeWorkRequestOperation, { path: { taskDmndSn }, body: { version, prcsCn } }),
  reopen: async (taskDmndSn: number, version: number, prcsCn: string) =>
    executeGeneratedOperation(reopenWorkRequestOperation, { path: { taskDmndSn }, body: { version, prcsCn } }),
  getRecords: async (taskDmndSn: number, params: { page: number; size: number }) =>
    executeGeneratedOperation(getWorkRequestRecordsOperation, { path: { taskDmndSn }, query: params }) as Promise<Page<WorkRequestRecord>>,
  createTalk: async (taskDmndSn: number, dmndCnterSn: number, prcsCn: string) =>
    executeGeneratedOperation(createWorkRequestTalkOperation, { path: { taskDmndSn }, body: { dmndCnterSn, prcsCn } }),
  deleteTalk: async (taskDmndSn: number, recordSn: number) =>
    executeGeneratedOperation(deleteWorkRequestTalkOperation, { path: { taskDmndSn, recordSn } }),
  getManagedDesks: async (params: { page: number; size: number }) =>
    executeGeneratedOperation(getRequestDesksOperation, { query: params }) as Promise<Page<RequestDesk>>,
  getManagedDesk: async (dmndCnterSn: number) =>
    executeGeneratedOperation(getRequestDeskOperation, { path: { dmndCnterSn } }) as Promise<RequestDeskDetail>,
  createDesk: async (body: RequestDeskInput) =>
    executeGeneratedOperation(createRequestDeskOperation, { body }),
  updateDesk: async (dmndCnterSn: number, body: RequestDeskInput) =>
    executeGeneratedOperation(updateRequestDeskOperation, { path: { dmndCnterSn }, body }),
};

/** 요청을 바꾸면 목록·상세·기록이 함께 낡는다. */
export const workRequestKeys = {
  root: ['work-requests'] as const,
  desks: ['work-requests', 'desks'] as const,
  mine: (status: WorkRequestFilter) => ['work-requests', 'mine', status] as const,
  inbox: (dmndCnterSn: number, status: WorkRequestFilter) => ['work-requests', 'inbox', dmndCnterSn, status] as const,
  detail: (taskDmndSn: number) => ['work-requests', 'detail', taskDmndSn] as const,
  recordsRoot: (taskDmndSn: number) => ['work-requests', 'records', taskDmndSn] as const,
  records: (taskDmndSn: number, page: number) => ['work-requests', 'records', taskDmndSn, page] as const,
  managed: ['work-requests', 'managed'] as const,
  managedDetail: (dmndCnterSn: number) => ['work-requests', 'managed-detail', dmndCnterSn] as const,
};

/**
 * 요청에 일을 남긴 뒤 다시 읽는다. 기록의 첫 조회가 아직 오는 중이면 다시 읽기가 그 응답을 그대로 쓰므로, 저장하기 전 목록이 늦게 와
 * 방금 한 일이 빠지지 않게 먼저 거둔다.
 */
export async function refreshWorkRequest(queryClient: QueryClient, taskDmndSn: number): Promise<void> {
  await queryClient.cancelQueries({ queryKey: workRequestKeys.recordsRoot(taskDmndSn) });
  await queryClient.invalidateQueries({ queryKey: workRequestKeys.root });
}
