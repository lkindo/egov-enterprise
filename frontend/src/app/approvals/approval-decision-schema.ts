import { z } from 'zod';
import { ApprovalConfirmRequestSchema } from '@/types/generated-zod';
import { SANCTION_STATUS } from '@/services/business/user/approval/ApprovalUserService';
import type { ApprovalTab } from '@/queries/approval-query-options';

/**
 * 탭 이름은 실제 질의 축을 말한다.
 *
 * [2026-09-05] 종전 두 번째 탭은 라벨이 "처리 이력" 이면서 `/approvals/my` — 즉 **내가 올린
 * 결재(신청자 기준)** 를 불렀다. 결재자가 승인·반려한 문서를 다시 볼 탭은 없었고, 신청자는 자기
 * 신청서를 엉뚱한 이름 아래서 찾아야 했다. 서버가 처리한 결재만 주는 `/approvals/processed` 를
 * 신설해 분리한다.
 */
export const TAB_LABELS: Record<ApprovalTab, string> = {
  PENDING: '대기 중인 결재',
  SUBMITTED: '내가 올린 결재',
  PROCESSED: '내가 처리한 결재',
  // [2026-10-04 D4] 내가 참조자로 지정된 결재 — 읽기만 한다. 대기 건수·차례에는 섞이지 않는다.
  REFERENCED: '참조된 결재',
};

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
