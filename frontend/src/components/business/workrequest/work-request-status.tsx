import { Badge } from '@/components/ui/badge';
import type { WorkRequestStatus } from '@/services/business/workrequest/workRequestService';

const STATUS_LABELS: Record<WorkRequestStatus, string> = { WAIT: '접수 대기', DOING: '진행 중', DONE: '완료', RJCT: '반려', RTRCN: '취소' };
const STATUS_VARIANTS = {
  WAIT: 'warning-soft', DOING: 'info-soft', DONE: 'success-soft', RJCT: 'destructive-soft', RTRCN: 'muted',
} as const satisfies Record<WorkRequestStatus, string>;

export const statusLabel = (status: WorkRequestStatus) => STATUS_LABELS[status];

export function WorkRequestStatusBadge({ status }: { status: WorkRequestStatus }) {
  return <Badge variant={STATUS_VARIANTS[status]}>{STATUS_LABELS[status]}</Badge>;
}

/** 저장 형식(yyyyMMdd)과 화면 형식(yyyy-MM-dd). */
export const ymdToInput = (ymd?: string | null) => (ymd?.length === 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}` : '');
export const inputToYmd = (value: string) => value.replaceAll('-', '');

/** 계정이 지워진 사람은 이름이 오지 않는다. */
export const personName = (name?: string | null) => name || '삭제된 사용자';
