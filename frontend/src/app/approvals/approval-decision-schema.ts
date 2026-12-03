import { z } from 'zod';
import { ApprovalConfirmRequestSchema } from '@/types/generated-zod';
import { SANCTION_STATUS } from '@/services/business/user/approval/ApprovalUserService';

export const APPROVAL_DECISION_LABELS = {
  reason: '결재 의견',
  status: '결재 상태',
};

// 화면이 입력받는 것은 상태와 사유다 — 버전은 문서에서 와서 제출 때 싣는다(서버 필수, 2026-10-27).
export const approvalDecisionSchema = ApprovalConfirmRequestSchema.omit({ version: true })
  .transform((request) => ({ ...request, reason: request.reason?.trim() }))
  .superRefine((request, context) => {
    if (request.status === SANCTION_STATUS.REJECTED && !request.reason) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: '반려 사유를 입력해 주세요.',
      });
    }
  });
