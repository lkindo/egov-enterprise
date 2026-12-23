import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { toDisplayYmd } from '@/lib/format-date';
import type { DeptJobStatusCode, DeptJobVO } from '@/types/business/deptJob';

/** 상태 코드 ↔ 표시. 목록·상세가 같은 표를 쓴다. 순서는 상세의 상태 단추 순서다. */
export const DEPT_JOB_STATUS_OPTIONS: ReadonlyArray<{ value: DeptJobStatusCode; label: string }> = [
  { value: 'TODO', label: '할 일' },
  { value: 'DOING', label: '진행 중' },
  { value: 'DONE', label: '완료' },
];

const STATUS_VARIANT: Record<DeptJobStatusCode, BadgeVariant> = {
  TODO: 'outline',
  DOING: 'info-soft',
  DONE: 'success-soft',
};

/** 기한 판정은 서버가 한국 날짜로 한다. 화면은 코드를 글자로 옮기기만 한다. */
const DUE_STATE: Record<string, { label: string; variant: BadgeVariant }> = {
  OVERDUE: { label: '기한 지남', variant: 'destructive-soft' },
  TODAY: { label: '오늘 마감', variant: 'warning-soft' },
  TOMORROW: { label: '내일 마감', variant: 'outline' },
};

export function DeptJobStatusBadge({ code }: { code: DeptJobVO['deptTaskSttsCd'] }) {
  const option = DEPT_JOB_STATUS_OPTIONS.find((item) => item.value === code);
  if (!option) return <span className="text-muted-foreground">-</span>;
  return <Badge size="sm" variant={STATUS_VARIANT[option.value]} className="font-bold">{option.label}</Badge>;
}

export function DeptJobDeadline({ job }: { job: Pick<DeptJobVO, 'ddlnYmd' | 'dueState'> }) {
  const due = DUE_STATE[job.dueState ?? ''];
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs font-bold tracking-tight">
      <span className="whitespace-nowrap">{toDisplayYmd(job.ddlnYmd, '없음')}</span>
      {due && <Badge size="sm" variant={due.variant} className="font-bold">{due.label}</Badge>}
    </span>
  );
}
