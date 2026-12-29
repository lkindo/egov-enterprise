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
  /** `part` 는 바뀐 곳이다 — 칸 하나(줄 번호.열 키)나 줄 하나(줄 번호). 줄을 지워 뒤의 줄 번호가 밀렸으면 없다. */
  onChange: (value: string, part?: string) => void;
}) {
  const saved = tableRows(value);
  const rows = saved.length > 0 ? saved : [EMPTY_ROW];
  const maxRows = field.maxRows ?? 1;
  const product = field.columns?.find((column) => column.type === 'PRODUCT');
  const total = previewTable(field, value).total;
  const save = (next: readonly TableRow[], part?: string) => onChange(JSON.stringify(next), part);
  const changeCell = (index: number, key: string, text: string) => {
    const changed = { ...rows[index], [key]: text };
    // 모두 비운 줄은 검사하지 않으므로 그 줄의 오류를 함께 지운다.
    const blank = Object.values(changed).every((cell) => !cell?.trim());
    save(rows.map((row, position) => (position === index ? changed : row)), blank ? String(index) : `${index}.${key}`);
  };
  const firstKey = inputColumns(field)[0]?.key;
  const tableInvalid = fieldProps(name)['aria-invalid'];
  return (
    <div className="space-y-3">
      <ol aria-label={`${field.label ?? ''} 목록`} className="space-y-3">
        {rows.map((row, index) => (
          <li key={index} className="grid items-end gap-2 rounded-md border border-border p-3 sm:grid-cols-6">
            {inputColumns(field).map((column) => {
              const key = column.key ?? '';
              const cellName = `${name}.${index}.${key}`;
              const caption = `${column.label ?? ''}${column.unit ? ` (${column.unit})` : ''} (${column.required ? '필수' : '선택'})`;
              // 표 전체의 오류(한 줄도 없음, 줄이 너무 많음)는 늘 누를 수 있는 첫 칸으로 옮겨 준다. 줄 추가 단추는 가득 차면 초점을 받지 못한다.
              const holdsTableError = index === 0 && key === firstKey;
              return (
                <div key={key} className={column.type === 'TEXT' ? 'min-w-0 space-y-1 sm:col-span-3' : 'min-w-0 space-y-1 sm:col-span-2'}>
                  <label className="block space-y-1 text-xs font-semibold">
                    <span>{caption}</span>
                    <Input
                      {...fieldProps(cellName)}
                      {...(holdsTableError && tableInvalid ? fieldProps(name) : {})}
                      aria-label={`${index + 1}번째 줄 ${caption}`}
                      aria-required={column.required || undefined}
                      inputMode={column.type === 'NUMBER' ? 'numeric' : undefined}
                      maxLength={column.type === 'NUMBER' ? 20 : column.maxLength ?? undefined}
                      value={row[key] ?? ''}
                      onChange={(event) => changeCell(index, key, event.target.value)}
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
        <Button type="button" variant="outline" size="sm" disabled={rows.length >= maxRows} onClick={() => save([...rows, EMPTY_ROW], String(rows.length))}>
          <Plus aria-hidden="true" /> 줄 추가 ({rows.length}/{maxRows})
        </Button>
        {product && <p className="text-sm font-semibold tabular-nums">합계 {total === undefined ? '-' : tableCellText({ number: true, unit: product.unit }, total)}</p>}
      </div>
    </div>
  );
}
