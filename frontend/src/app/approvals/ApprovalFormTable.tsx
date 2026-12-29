import type { ApprovalFormTable as TableContent } from '@/services/business/user/approval/ApprovalUserService';
import { cn } from '@/lib/utils';
import { tableCellText } from './approval-form-values';

/** 입력 양식의 표를 읽기로 보인다. 열 이름과 단위는 올릴 때 서버가 남긴 그대로다. 상세와 인쇄가 함께 쓴다. */
export function ApprovalFormTable({ table, label }: { table: TableContent; label: string | undefined }) {
  const columns = table.columns ?? [];
  const totalColumn = columns.find((column) => column.calculated);
  return (
    <table className="w-full border-collapse text-left text-sm">
      <caption className="sr-only">{label}</caption>
      <thead>
        <tr>{columns.map((column) => (
          <th key={column.key} scope="col" className={cn('border border-border px-2 py-1 text-xs font-semibold', column.number && 'text-right')}>{column.label}</th>
        ))}</tr>
      </thead>
      <tbody>{(table.rows ?? []).map((row, index) => (
        <tr key={index}>{columns.map((column, position) => (
          <td key={column.key} className={cn('border border-border px-2 py-1 align-top wrap-anywhere', column.number && 'text-right tabular-nums')}>
            {tableCellText(column, row[position] ?? '')}
          </td>
        ))}</tr>
      ))}</tbody>
      {totalColumn && table.total !== undefined && table.total !== null && (
        <tfoot><tr>
          <th scope="row" colSpan={columns.length - 1} className="border border-border px-2 py-1 text-right text-xs font-semibold">합계</th>
          <td className="border border-border px-2 py-1 text-right font-semibold tabular-nums">{tableCellText(totalColumn, table.total)}</td>
        </tr></tfoot>
      )}
    </table>
  );
}
