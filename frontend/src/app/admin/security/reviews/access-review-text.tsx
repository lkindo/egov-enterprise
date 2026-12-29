import { Badge } from '@/components/ui/badge';
import type { AccessReviewDecision, AccessReviewStatus, AccessReviewSummary, AccessReviewTarget, AccessReviewType } from '@/services/foundation/system/AccessReviewAdminService';

export const REVIEW_TYPE_LABELS: Record<AccessReviewType, string> = { AUTHRT: '권한 점검', PRIVACY: '개인정보 조회 점검' };
export const REVIEW_STATUS_LABELS: Record<AccessReviewStatus, string> = { DOING: '진행 중', DONE: '완료', RTRCN: '취소' };
export const DECISION_LABELS: Record<AccessReviewDecision, string> = {
  KEEP: '유지', REVOKE: '회수', GONE: '이미 회수됨', CLEAR: '이상 없음', CHECK: '확인 필요',
};

export function ReviewStatusBadge({ status }: { status: AccessReviewStatus }) {
  return <Badge variant={status === 'DOING' ? 'default' : 'outline'}>{REVIEW_STATUS_LABELS[status]}</Badge>;
}

/** 끝내기까지 남은 줄. 판정하지 않은 줄과, 확인 필요로 두고 조치를 적지 않은 줄이다. */
export const remainingTargets = ({ counts }: AccessReviewSummary) => counts.undecided + counts.withoutAction;

/** 이름 뒤에 로그인 ID 를 붙인다. 지워진 계정은 로그인 ID 만 남아 있다. */
export const targetName = (target: AccessReviewTarget) => (target.userName ? `${target.userName}(${target.loginId})` : `지워진 계정(${target.loginId})`);

/** 그룹 이름은 겹칠 수 있어 코드를 늘 함께 적는다. */
export const groupLabel = (name: string | null | undefined, code: string | null | undefined) => (name ? `${name}(${code})` : code ?? '');

/** 회수했거나 이미 배정이 없던 줄. 판정을 바꿀 수 없다. */
export const isSettled = (target: AccessReviewTarget) => target.decision === 'REVOKE' || target.decision === 'GONE';
