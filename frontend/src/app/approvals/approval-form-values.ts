import { z } from 'zod';
import type { ApprovalFormDefinition, ApprovalFormField } from '@/services/business/user/approval/ApprovalUserService';

/** 양식을 쓰지 않고 글로 쓰는 기안. */
export const NO_FORM = '';

export type ApprovalFormValues = Readonly<Record<string, string>>;

/** 서버가 필드별 오류를 붙이는 이름과 같다(`formValues.startYmd`). */
export const formFieldName = (key: string) => `formValues.${key}`;

/** 달력에 있는 날짜(yyyyMMdd)인가. 날짜 칸은 이런 값만 보일 수 있다. */
function isCalendarYmd(value: string) {
  if (!/^\d{8}$/.test(value)) return false;
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(iso);
}

/**
 * 검사하고 보내는 값. 세 자리마다 쉼표를 찍은 수만 쉼표를 뺀다 — `1,5` 나 `100,50` 처럼 잘못 찍은 것은 그대로 두어 형식 오류로 알린다.
 * 임시저장에 남은 덜 적은 날짜는 칸에 빈칸으로 보이므로 빈 값이다.
 */
function plainValue(field: ApprovalFormField, raw: string | undefined) {
  const value = raw?.trim() ?? '';
  if (field.type === 'DATE') return isCalendarYmd(value) ? value : '';
  return field.type === 'NUMBER' && /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(value) ? value.replace(/,/g, '') : value;
}

/** 요청에 싣는 값 — 정의의 순서대로, 빈 값은 뺀다. */
export function toFormValueRequests(definition: ApprovalFormDefinition | undefined, values: ApprovalFormValues) {
  return (definition?.fields ?? []).flatMap((field) => {
    const value = plainValue(field, values[field.key ?? '']);
    return field.key && value ? [{ key: field.key, value }] : [];
  });
}

/** 저장한 항목을 입력칸의 값으로 옮긴다(재상신·복제·이어 쓰기). */
export function fromFormItems(items: readonly { key?: string; value?: string }[] | undefined): ApprovalFormValues {
  return Object.fromEntries((items ?? []).flatMap((item) => (item.key ? [[item.key, item.value ?? '']] : [])));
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

/** 양식의 정의로 만든 검사. 반차처럼 항목끼리 얽힌 규칙은 서버가 상신할 때 본다. */
export function formValuesSchema(definition: ApprovalFormDefinition | undefined) {
  const fields = definition?.fields ?? [];
  return z.record(z.string(), z.string()).superRefine((values, context) => {
    for (const field of fields) {
      const key = field.key ?? '';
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
