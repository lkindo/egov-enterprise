import { DEPT_JOB_STATUS_OPTIONS } from '@/components/business/deptJob/dept-job-status';
import { Badge } from '@/components/ui/badge';
import { toDisplayYmd } from '@/lib/format-date';
import type { MeetingStatus, MeetingTodo } from '@/services/business/meeting/meetingService';

export function MeetingStatusBadge({ status }: { status: MeetingStatus }) {
  return <Badge variant={status === 'CFMTN' ? 'success-soft' : 'warning-soft'}>{status === 'CFMTN' ? '확정' : '작성 중'}</Badge>;
}

/** 저장 형식(HHmm)과 화면 형식(HH:mm). */
export const showTime = (hm?: string | null) => (hm?.length === 4 ? `${hm.slice(0, 2)}:${hm.slice(2)}` : '');
export const readTime = (value: string) => value.slice(0, 5).replace(':', '');

export const meetingWhen = (meeting: { mtgYmd?: string | null; mtgBgngHm?: string | null; mtgEndHm?: string | null }) =>
  `${toDisplayYmd(meeting.mtgYmd)} ${showTime(meeting.mtgBgngHm)}~${showTime(meeting.mtgEndHm)}`;

/** 계정이 지워진 사람은 이름이 오지 않는다. */
export const personName = (name?: string | null) => name || '삭제된 사용자';

/** 할 일의 진행. 업무로 만들었으면 그 업무가 진행을 말하고, 볼 수 없는 업무면 만들었다는 사실만 말한다. */
export function todoProgress(todo: Pick<MeetingTodo, 'job' | 'cmptnDt'>): string {
  if (todo.job?.present) {
    const status = DEPT_JOB_STATUS_OPTIONS.find((option) => option.value === todo.job?.deptTaskSttsCd);
    return status ? `부서 업무 · ${status.label}` : '부서 업무로 진행';
  }
  if (todo.job) return '업무가 지워졌습니다';
  return todo.cmptnDt ? '끝냄' : '남음';
}
