import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import {
  getReportBoxDetailOperation,
  getReportBoxOperation,
  saveReportBoxOpinionOperation,
} from '@/types/generated-operations';

/**
 * 보고함(ADR-0073). 내가 받거나 보낸 업무 보고와 메모 보고를 함께 읽는다. 받은 사람이 상세를 열면 서버가 읽은 때를 적고, 의견은 상세가 준
 * 확인값과 지금의 본문·첨부가 같을 때만 저장된다.
 */
export type ReportBox = 'RECEIVED' | 'SENT';
export type ReportBoxItem = Required<Pick<components['schemas']['ReportBoxItem'], 'kind' | 'reportSn' | 'receiverCount' | 'read' | 'answered'>> & components['schemas']['ReportBoxItem'];
export type ReportBoxReceiver = components['schemas']['Receiver'];
export type ReportBoxDetail = Required<Pick<components['schemas']['ReportBoxDetail'], 'kind' | 'reportSn' | 'mine' | 'receiverCount' | 'receivers' | 'answerable'>> & components['schemas']['ReportBoxDetail'];
export type ReportReference = Pick<ReportBoxItem, 'kind' | 'reportSn'>;

interface ReportBoxCondition {
  box: ReportBox;
  unread: boolean;
  kind?: 'WORK' | 'MEMO';
  answered?: boolean;
  searchKeyword?: string;
}
interface ReportBoxSearch extends ReportBoxCondition {
  page: number;
  size: number;
}

export const reportBoxService = {
  getReports: async (params: ReportBoxSearch) =>
    executeGeneratedOperation(getReportBoxOperation, { query: params }) as Promise<{ list: ReportBoxItem[]; total: number }>,
  open: async ({ kind, reportSn }: ReportReference) =>
    executeGeneratedOperation(getReportBoxDetailOperation, { path: { kind, reportSn } }) as Promise<ReportBoxDetail>,
  saveOpinion: async ({ kind, reportSn }: ReportReference, opinion: string, readToken: string) =>
    executeGeneratedOperation(saveReportBoxOpinionOperation, { path: { kind, reportSn }, body: { opinion, readToken } }),
};

export const reportBoxKeys = {
  lists: ['report-box', 'list'] as const,
  list: (condition: ReportBoxCondition) => ['report-box', 'list', condition] as const,
  detail: ({ kind, reportSn }: ReportReference) => ['report-box', 'detail', kind, reportSn] as const,
  /** 메모 보고 화면이 들고 있는 같은 보고. 보고함에서 읽거나 지시하면 함께 낡는다 — 그대로 두면 그 화면이 지시가 없는 줄 알고 묻지 않고 바꾼다. */
  memoScreens: [['memo-reports'], ['memo-report-detail']] as const,
  /** 업무 보고 화면이 들고 있는 같은 보고. 보고함에서 의견을 남기면 수정·삭제 가능 여부가 바뀐다 — 그대로 두면 구 캐시로 제출해 409가 난다. */
  workScreens: [['work-reports']] as const,
};
