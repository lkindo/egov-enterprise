import { z } from 'zod';
import type { ApprovalFormColumn, ApprovalFormDefinition, ApprovalFormField, ApprovalFormTable } from '@/services/business/user/approval/ApprovalUserService';

/** 양식을 쓰지 않고 글로 쓰는 기안. */
export const NO_FORM = '';

export type ApprovalFormValues = Readonly<Record<string, string>>;

/** 서버가 필드별 오류를 붙이는 이름과 같다(`formValues.startYmd`). */
export const formFieldName = (key: string) => `formValues.${key}`;

/** 표의 한 줄 — 열 키와 칸의 짝. */
export type TableRow = Readonly<Record<string, string>>;

/** 사람이 채우는 열. 계산 열은 서버가 채우므로 보내지 않는다. */
export const inputColumns = (field: ApprovalFormField) => (field.columns ?? []).filter((column) => column.type !== 'PRODUCT');

/** 표 항목의 값(줄의 목록을 담은 JSON 글)을 줄로 읽는다. */
export function tableRows(value: string | undefined): TableRow[] {
  return value ? JSON.parse(value) as TableRow[] : [];
}

/** 세 자리마다 쉼표를 찍은 수만 쉼표를 뺀다 — `1,5` 나 `100,50` 처럼 잘못 찍은 것은 그대로 두어 형식 오류로 알린다. */
const plainNumber = (value: string) => (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(value) ? value.replace(/,/g, '') : value);

function plainCell(column: ApprovalFormColumn, row: TableRow) {
  const value = row[column.key ?? '']?.trim() ?? '';
  return column.type === 'NUMBER' ? plainNumber(value) : value;
}

/** 표의 모든 줄을 보낼 모양으로. 빈 줄은 빈 채로 두어 서버가 알리는 줄 번호가 화면과 같게 한다. */
function plainRows(field: ApprovalFormField, value: string | undefined): TableRow[] {
  return tableRows(value).map((row) => Object.fromEntries(inputColumns(field)
    .map((column) => [column.key ?? '', plainCell(column, row)] as const).filter(([, cell]) => cell !== '')));
}

const isBlankRow = (row: TableRow) => Object.keys(row).length === 0;

/** 계산 열의 값. 곱할 칸이 아직 숫자가 아니면 null 이다. */
export function calculatedCell(field: ApprovalFormField, column: ApprovalFormColumn, row: TableRow): number | null {
  const factors = (column.factors ?? []).map((key) => {
    const factor = field.columns?.find((candidate) => candidate.key === key);
    const cell = factor ? plainCell(factor, row) : '';
    return /^\d{1,15}$/.test(cell) ? Number(cell) : null;
  });
  return factors.length > 0 && factors.every((factor) => factor !== null) ? factors.reduce<number>((product, factor) => product * (factor ?? 0), 1) : null;
}

/** 입력한 표를 결재자에게 보일 모양으로. 모두 빈 줄은 상신할 때처럼 뺀다. */
export function previewTable(field: ApprovalFormField, value: string | undefined): ApprovalFormTable {
  const rows = plainRows(field, value).filter((row) => !isBlankRow(row));
  const product = field.columns?.find((column) => column.type === 'PRODUCT');
  const amounts = product ? rows.map((row) => calculatedCell(field, product, row)) : [];
  return {
    columns: (field.columns ?? []).map((column) => ({
      key: column.key, label: column.label, number: column.type !== 'TEXT', unit: column.unit, calculated: column.type === 'PRODUCT',
    })),
    rows: rows.map((row, index) => (field.columns ?? []).map((column) => (
      column === product ? String(amounts[index] ?? '') : row[column.key ?? ''] ?? ''))),
    total: product && amounts.every((amount) => amount !== null) ? String(amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0)) : undefined,
  };
}

/** 표의 칸을 보이는 글로 — 숫자는 세 자리마다 쉼표를 찍고 단위를 붙인다. */
export function tableCellText(column: { number?: boolean; unit?: string | null }, value: string) {
  return column.number && /^\d+$/.test(value) ? `${Number(value).toLocaleString('ko-KR')}${column.unit ?? ''}` : value;
}

/** 달력에 있는 날짜(yyyyMMdd)인가. 날짜 칸은 이런 값만 보일 수 있다. */
function isCalendarYmd(value: string) {
  if (!/^\d{8}$/.test(value)) return false;
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(iso);
}

/** 검사하고 보내는 값. 임시저장에 남은 덜 적은 날짜는 칸에 빈칸으로 보이므로 빈 값이다. */
function plainValue(field: ApprovalFormField, raw: string | undefined) {
  if (field.type === 'TABLE') {
    const rows = plainRows(field, raw);
    return rows.every(isBlankRow) ? '' : JSON.stringify(rows);
  }
  const value = raw?.trim() ?? '';
  if (field.type === 'DATE') return isCalendarYmd(value) ? value : '';
  return field.type === 'NUMBER' ? plainNumber(value) : value;
}

/** 요청에 싣는 값 — 정의의 순서대로, 빈 값은 뺀다. 임시저장은 늘려 둔 빈 줄도 그대로 보낸다. */
export function toFormValueRequests(definition: ApprovalFormDefinition | undefined, values: ApprovalFormValues, { keepBlankRows = false } = {}) {
  return (definition?.fields ?? []).flatMap((field) => {
    const raw = values[field.key ?? ''];
    const rows = keepBlankRows && field.type === 'TABLE' ? plainRows(field, raw) : [];
    const value = rows.length > 1 ? JSON.stringify(rows) : plainValue(field, raw);
    return field.key && value ? [{ key: field.key, value }] : [];
  });
}

/** 저장한 항목을 입력칸의 값으로 옮긴다(재상신·복제·이어 쓰기). */
export function fromFormItems(items: readonly { key?: string; value?: string; table?: ApprovalFormTable }[] | undefined): ApprovalFormValues {
  return Object.fromEntries((items ?? []).flatMap((item) => (
    item.key ? [[item.key, item.table ? JSON.stringify(fromTable(item.table)) : item.value ?? '']] : [])));
}

function fromTable(table: ApprovalFormTable): TableRow[] {
  return (table.rows ?? []).map((row) => Object.fromEntries((table.columns ?? []).flatMap((column, index) => (
    column.key && !column.calculated ? [[column.key, row[index] ?? '']] : []))));
}

function fieldIssue(field: ApprovalFormField, value: string, values: ApprovalFormValues, fields: readonly ApprovalFormField[]) {
  const label = field.label ?? '';
  if (!value) {
    if (!field.required) return null;
    return field.type === 'DATE' || field.type === 'SELECT' ? `${label} 항목을 선택해 주세요.` : `${label} 항목을 입력해 주세요.`;
  }
  if (field.type === 'NUMBER') {
    const unit = field.unit ?? '';
    const number = /^\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
    if (Number.isNaN(number)) return `${label} 항목은 숫자로 입력해 주세요.`;
    if (number < (field.min ?? 0) || number > (field.max ?? Number.MAX_SAFE_INTEGER)) {
      return `${label} 항목은 ${(field.min ?? 0).toLocaleString('ko-KR')}${unit} 이상 ${(field.max ?? 0).toLocaleString('ko-KR')}${unit} 이하로 입력해 주세요.`;
    }
    if (field.step && !Number.isInteger(number / field.step)) return `${label} 항목은 ${field.step}${unit} 단위로 입력해 주세요.`;
  }
  if (field.type === 'DATE' && field.notBefore) {
    const earlier = fields.find((candidate) => candidate.key === field.notBefore);
    const earlierValue = earlier && plainValue(earlier, values[field.notBefore]);
    if (earlierValue && value < earlierValue) return `${label} 항목은 ${earlier.label ?? ''}과 같거나 그 뒤여야 합니다.`;
  }
  return null;
}

function cellIssue(column: ApprovalFormColumn, value: string, index: number) {
  const name = `${index + 1}번째 줄의 ${column.label ?? ''} 항목`;
  if (!value) return column.required ? `${name}을 입력해 주세요.` : null;
  if (column.type === 'TEXT') return null;
  const number = /^\d{1,15}$/.test(value) ? Number(value) : Number.NaN;
  return number >= (column.min ?? 0) && number <= (column.max ?? Number.MAX_SAFE_INTEGER) ? null
    : `${name}은 ${(column.min ?? 0).toLocaleString('ko-KR')} 이상 ${(column.max ?? 0).toLocaleString('ko-KR')} 이하의 정수로 입력해 주세요.`;
}

/** 양식의 정의로 만든 검사. 반차처럼 항목끼리 얽힌 규칙은 서버가 상신할 때 본다. */
export function formValuesSchema(definition: ApprovalFormDefinition | undefined) {
  const fields = definition?.fields ?? [];
  return z.record(z.string(), z.string()).superRefine((values, context) => {
    for (const field of fields) {
      const key = field.key ?? '';
      if (field.type === 'TABLE') {
        const rows = plainRows(field, values[key]);
        if (field.required && rows.every(isBlankRow)) {
          context.addIssue({ code: 'custom', path: [key], message: `${field.label ?? ''} 항목을 한 줄 이상 입력해 주세요.` });
        }
        rows.forEach((row, index) => {
          if (isBlankRow(row)) return;
          for (const column of inputColumns(field)) {
            const cell = cellIssue(column, row[column.key ?? ''] ?? '', index);
            if (cell) context.addIssue({ code: 'custom', path: [key, index, column.key ?? ''], message: cell });
          }
        });
        continue;
      }
      const message = fieldIssue(field, plainValue(field, values[key]), values, fields);
      if (message) context.addIssue({ code: 'custom', path: [key], message });
    }
  });
}

/** 상신 전 확인에 보일 항목. 저장되는 글은 서버가 같은 방식으로 다시 채운다. */
export function previewForm(definition: ApprovalFormDefinition | undefined, values: ApprovalFormValues) {
  if (!definition) return undefined;
  return {
    code: definition.code,
    name: definition.name,
    items: toFormValueRequests(definition, values).map(({ key, value }) => {
      const field = definition.fields?.find((candidate) => candidate.key === key);
      if (field?.type === 'TABLE') return { key, label: field.label, table: previewTable(field, value) };
      return { key, label: field?.label, value, text: displayText(field, value) };
    }),
  };
}

function displayText(field: ApprovalFormField | undefined, value: string) {
  if (field?.type === 'DATE') return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
  if (field?.type === 'NUMBER') return /^\d+(\.\d+)?$/.test(value) ? `${Number(value).toLocaleString('ko-KR')}${field.unit ?? ''}` : value;
  if (field?.type === 'SELECT') return field.options?.find((option) => option.value === value)?.label ?? value;
  return value;
}
