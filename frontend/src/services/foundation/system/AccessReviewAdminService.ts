import type { QueryClient } from '@tanstack/react-query';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import {
  accessReviewLastCompletionsOperation,
  accessReviewOperation,
  accessReviewScopeOperation,
  accessReviewTargetsOperation,
  accessReviewsOperation,
  cancelAccessReviewOperation,
  completeAccessReviewOperation,
  decideAccessReviewOperation,
  exportAccessReviewOperation,
  recordAccessReviewActionOperation,
  startAuthorizationReviewOperation,
  startPrivacyReviewOperation,
} from '@/types/generated-operations';
import { withJsonErrorBody } from './OperationsRecordAdminService';

/** 권한과 개인정보 조회 기록의 정기 점검(ADR-0084). 볼 수 없는 종류의 점검은 목록에 없고 상세는 404 다. */
type Schemas = components['schemas'];
export type AccessReviewSummary = Schemas['AccessReviewSummary'];
export type AccessReviewDetail = Schemas['AccessReviewDetail'];
export type AccessReviewTarget = Schemas['AccessReviewTargetRow'];
export type AccessReviewScope = Schemas['AccessReviewScope'];
export type AccessReviewType = AccessReviewSummary['type'];
export type AccessReviewStatus = AccessReviewSummary['status'];
export type AccessReviewDecision = NonNullable<Schemas['DecideAccessReview']['decision']>;

interface Page<T> {
  list: T[];
  total: number;
}
export interface AccessReviewTargetSearch {
  pending: boolean;
  decision?: AccessReviewDecision;
  keyword?: string;
  page: number;
  size: number;
}

export const accessReviewKeys = {
  root: ['access-reviews'] as const,
  list: ['access-reviews', 'list'] as const,
  lastCompletions: ['access-reviews', 'last-completions'] as const,
  scope: ['access-reviews', 'scope'] as const,
  detail: (id: number) => ['access-reviews', 'detail', id] as const,
  targets: (id: number) => ['access-reviews', 'targets', id] as const,
};

export const accessReviewService = {
  getReviews: async (query: { type?: AccessReviewType; status?: AccessReviewStatus; page: number; size: number }) =>
    executeGeneratedOperation(accessReviewsOperation, { query }) as Promise<Page<AccessReviewSummary>>,
  getLastCompletions: async () =>
    executeGeneratedOperation(accessReviewLastCompletionsOperation, {}) as Promise<Schemas['AccessReviewLastCompletion'][]>,
  getScope: async () =>
    executeGeneratedOperation(accessReviewScopeOperation, {}) as Promise<AccessReviewScope>,
  get: async (id: number) =>
    executeGeneratedOperation(accessReviewOperation, { path: { id } }) as Promise<AccessReviewDetail>,
  getTargets: async (id: number, query: AccessReviewTargetSearch) =>
    executeGeneratedOperation(accessReviewTargetsOperation, { path: { id }, query }) as Promise<Page<AccessReviewTarget>>,
  startAuthorization: async (body: Schemas['StartAuthorizationReview']) =>
    executeGeneratedOperation(startAuthorizationReviewOperation, { body }) as Promise<AccessReviewDetail>,
  startPrivacy: async (body: Schemas['StartPrivacyReview']) =>
    executeGeneratedOperation(startPrivacyReviewOperation, { body }) as Promise<AccessReviewDetail>,
  decide: async (id: number, body: Schemas['DecideAccessReview']) =>
    executeGeneratedOperation(decideAccessReviewOperation, { path: { id }, body }) as Promise<AccessReviewDetail>,
  recordAction: async (id: number, targetId: number, body: Schemas['RecordAccessReviewAction']) =>
    executeGeneratedOperation(recordAccessReviewActionOperation, { path: { id, targetId }, body }) as Promise<AccessReviewDetail>,
  complete: async (id: number, body: Schemas['CompleteAccessReview']) =>
    executeGeneratedOperation(completeAccessReviewOperation, { path: { id }, body }) as Promise<AccessReviewDetail>,
  cancel: async (id: number, body: Schemas['CancelAccessReview']) =>
    executeGeneratedOperation(cancelAccessReviewOperation, { path: { id }, body }) as Promise<AccessReviewDetail>,
  /** 증적 파일. 서버가 거절한 이유를 사유 창이 말하도록 인증 요청으로 받는다. */
  exportEvidence: async (id: number, reason: string): Promise<Blob> => {
    try {
      const result: unknown = await executeGeneratedOperation(exportAccessReviewOperation, { path: { id }, query: { reason } });
      if (!(result instanceof Blob)) throw new Error('점검 증적 응답이 파일이 아닙니다.');
      return result;
    } catch (error) {
      throw await withJsonErrorBody(error);
    }
  },
};

/** 점검 하나를 바꾼 뒤. 저장이 돌려준 새 버전을 바로 쓰고 줄과 목록은 다시 읽는다. */
export function acceptAccessReview(queryClient: QueryClient, saved: AccessReviewDetail) {
  queryClient.setQueryData(accessReviewKeys.detail(saved.summary.id), saved);
  void queryClient.invalidateQueries({ queryKey: accessReviewKeys.targets(saved.summary.id) });
  void queryClient.invalidateQueries({ queryKey: accessReviewKeys.list });
  void queryClient.invalidateQueries({ queryKey: accessReviewKeys.lastCompletions });
}
