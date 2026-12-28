'use client';

import type { ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ApprovalFormField } from '@/services/business/user/approval/ApprovalUserService';
import type { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { calculatedCell, inputColumns, previewTable, tableCellText, tableRows, type TableRow } from './approval-form-values';

type ValidationFieldProps = ReturnType<ReturnType<typeof useManualFormValidation>['fieldProps']>;

const EMPTY_ROW: TableRow = {};

/** 줄을 늘리며 적는 표 항목. 값은 줄의 목록을 담은 JSON 글 하나다. 계산 열은 미리 보일 뿐이고 저장하는 값은 서버가 센다. */
export function ApprovalFormTableInput({ field, name, value, fieldProps, renderFieldError, onChange }: {
  field: ApprovalFormField;
  /** 서버가 오류를 붙이는 이름(`formValues.items`). 칸은 여기에 줄 번호와 열 키를 잇는다. */
  name: string;
  value: string;
  fieldProps: (name: string) => ValidationFieldProps;
  renderFieldError: (name: string) => ReactNode;
  onChange: (value: string) => void;
}) {
  const saved = tableRows(value);
  const rows = saved.length > 0 ? saved : [EMPTY_ROW];
  const maxRows = field.maxRows ?? 1;
  const product = field.columns?.find((column) => column.type === 'PRODUCT');
  const total = previewTable(field, value).total;
  const save = (next: readonly TableRow[]) => onChange(JSON.stringify(next));
  return (
    <div className="space-y-3">
      <ol aria-label={`${field.label ?? ''} 목록`} className="space-y-3">
        {rows.map((row, index) => (
          <li key={index} className="grid items-end gap-2 rounded-md border border-border p-3 sm:grid-cols-6">
            {inputColumns(field).map((column) => {
              const key = column.key ?? '';
              const cellName = `${name}.${index}.${key}`;
              return (
                <div key={key} className={column.type === 'TEXT' ? 'min-w-0 space-y-1 sm:col-span-3' : 'min-w-0 space-y-1 sm:col-span-2'}>
                  <label className="block space-y-1 text-xs font-semibold">
                    <span>{column.label}{column.unit ? ` (${column.unit})` : ''} ({column.required ? '필수' : '선택'})</span>
                    <Input
                      {...fieldProps(cellName)}
                      aria-label={`${index + 1}번째 줄 ${column.label ?? ''}`}
                      inputMode={column.type === 'NUMBER' ? 'numeric' : undefined}
                      maxLength={column.type === 'NUMBER' ? 20 : column.maxLength ?? undefined}
                      value={row[key] ?? ''}
                      onChange={(event) => save(rows.map((current, position) => (position === index ? { ...current, [key]: event.target.value } : current)))}
                    />
                  </label>
                  {renderFieldError(cellName)}
                </div>
              );
            })}
            <div className="flex min-h-[var(--control-h)] items-center justify-between gap-2 sm:col-span-2">
              {product && (
                <p className="text-sm tabular-nums">
                  <span className="text-xs text-muted-foreground">{product.label} </span>
                  {tableCellText({ number: true, unit: product.unit }, String(calculatedCell(field, product, row) ?? '-'))}
                </p>
              )}
              {rows.length > 1 && (
                <Button type="button" variant="ghost" size="sm" aria-label={`${index + 1}번째 줄 삭제`}
                  onClick={() => save(rows.filter((_, position) => position !== index))}>
                  <Trash2 aria-hidden="true" /> 삭제
                </Button>
              )}
            </div>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" {...fieldProps(name)} disabled={rows.length >= maxRows} onClick={() => save([...rows, EMPTY_ROW])}>
          <Plus aria-hidden="true" /> 줄 추가 ({rows.length}/{maxRows})
        </Button>
        {product && <p className="text-sm font-semibold tabular-nums">합계 {total === undefined ? '-' : tableCellText({ number: true, unit: product.unit }, total)}</p>}
      </div>
    </div>
  );
}
