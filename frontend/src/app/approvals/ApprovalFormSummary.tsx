import type { ApprovalForm } from '@/services/business/user/approval/ApprovalUserService';
import { ApprovalFormTable } from './ApprovalFormTable';

/** 입력 양식으로 올린 값. 이름과 글은 올릴 때 서버가 남긴 그대로다. 값이 없는 목록 응답이면 그리지 않는다. */
export function ApprovalFormSummary({ form }: { form: ApprovalForm | null | undefined }) {
  const items = form?.items ?? [];
  if (items.length === 0) return null;
  return (
    <dl aria-label={form?.name} className="grid gap-x-6 gap-y-3 rounded-md bg-muted/30 p-3 sm:grid-cols-2">
      {items.map((item) => (
        <div key={item.key} className={item.table ? 'min-w-0 sm:col-span-2' : 'min-w-0'}>
          <dt className="text-xs font-semibold text-muted-foreground">{item.label}</dt>
          <dd className="mt-0.5 break-words text-sm text-foreground">{item.table ? <ApprovalFormTable table={item.table} label={item.label} /> : item.text}</dd>
        </div>
      ))}
    </dl>
  );
}
