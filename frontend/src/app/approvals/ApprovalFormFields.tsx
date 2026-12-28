'use client';

import type { ReactNode } from 'react';
import { RefreshCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ApprovalForm, ApprovalFormDefinition } from '@/services/business/user/approval/ApprovalUserService';
import type { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { formatReqYmdForInput } from './approval-draft-helpers';
import { ApprovalFormSummary } from './ApprovalFormSummary';
import { ApprovalFormTableInput } from './ApprovalFormTableInput';
import { NO_FORM, formFieldName, type ApprovalFormValues } from './approval-form-values';

type ValidationFieldProps = ReturnType<ReturnType<typeof useManualFormValidation>['fieldProps']>;

/** 선택 상자는 빈 값을 항목으로 둘 수 없어, 양식을 쓰지 않는 기안을 이 값으로 나타낸다. */
const FREE_TEXT = 'FREE_TEXT';

/** 입력 양식 고르기와 그 양식의 항목. 항목은 서버가 준 정의대로 그린다. */
export function ApprovalFormFields({
  forms,
  formsLoading,
  formsError,
  onRetryForms,
  formCode,
  retiredForm,
  values,
  fieldProps,
  renderFieldError,
  onFormChange,
  onValueChange,
}: {
  forms: readonly ApprovalFormDefinition[];
  formsLoading: boolean;
  formsError: boolean;
  onRetryForms: () => void;
  formCode: string;
  /** 앞 문서의 양식을 지금은 쓸 수 없을 때, 그 문서에 적혀 있던 내용. */
  retiredForm: ApprovalForm | undefined;
  values: ApprovalFormValues;
  fieldProps: (name: string) => ValidationFieldProps;
  renderFieldError: (name: string) => ReactNode;
  onFormChange: (code: string) => void;
  /** `part` 는 표에서 바뀐 칸(줄 번호.열 키)이나 줄(줄 번호)이다. */
  onValueChange: (key: string, value: string, part?: string) => void;
}) {
  const selected = forms.find((form) => form.code === formCode);
  if (formsError) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm">{formCode ? '입력 양식을 불러오지 못했습니다. 다시 불러온 뒤 이어 쓰세요.' : '입력 양식을 불러오지 못했습니다. 글로 쓰는 기안은 그대로 올릴 수 있습니다.'}</p>
        <Button type="button" variant="outline" size="sm" onClick={onRetryForms}>
          <RefreshCcw aria-hidden="true" /> 다시 시도
        </Button>
      </div>
    );
  }
  return (
    <>
      <div className="space-y-2">
        <label htmlFor="approval-draft-form" className="text-sm font-semibold">입력 양식</label>
        {/* 앞 문서의 양식을 확인하지 못했으면 비워 둔다. 글로 쓰기로 보이면 다시 고를 수 없고 값이 빠진 것도 알 수 없다. */}
        <Select value={selected?.code ?? (formCode ? '' : FREE_TEXT)} disabled={formsLoading} onValueChange={(value) => onFormChange(value === FREE_TEXT ? NO_FORM : value)}>
          <SelectTrigger id="approval-draft-form" {...fieldProps('formSeCd')} className="w-full">
            <SelectValue placeholder="입력 양식을 선택하세요" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={FREE_TEXT}>양식 없이 글로 쓰기</SelectItem>
            {forms.map((form) => (
              <SelectItem key={form.code} value={form.code ?? ''}>{form.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selected?.description && <p className="text-xs text-muted-foreground">{selected.description}</p>}
        {retiredForm && (
          <div role="status" className="space-y-2">
            <p className="text-sm">{`앞 문서의 입력 양식(${retiredForm.name})을 지금은 쓸 수 없습니다. 아래 내용을 참고해 다른 양식을 고르거나 글로 써 주세요.`}</p>
            <ApprovalFormSummary form={retiredForm} />
          </div>
        )}
        {renderFieldError('formSeCd')}
      </div>
      {selected && (
        <fieldset className="grid gap-4 rounded-md border border-border p-4 sm:grid-cols-2">
          <legend className="px-1 text-sm font-semibold">{selected.name} 항목</legend>
          {(selected.fields ?? []).map((field) => {
            const key = field.key ?? '';
            const name = formFieldName(key);
            const id = `approval-draft-form-${key}`;
            const value = values[key] ?? '';
            if (field.type === 'TABLE') {
              return (
                <fieldset key={key} className="min-w-0 space-y-2 sm:col-span-2">
                  <legend className="text-sm font-semibold">{field.label} ({field.required ? '필수' : '선택'})</legend>
                  {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
                  <ApprovalFormTableInput field={field} name={name} value={value} fieldProps={fieldProps} renderFieldError={renderFieldError}
                    onChange={(next, part) => onValueChange(key, next, part)} />
                  {renderFieldError(name)}
                </fieldset>
              );
            }
            return (
              <div key={key} className="min-w-0 space-y-2">
                <label htmlFor={id} className="text-sm font-semibold">
                  {field.label}{field.unit ? ` (${field.unit})` : ''} ({field.required ? '필수' : '선택'})
                </label>
                {field.type === 'SELECT' ? (
                  <Select value={value} onValueChange={(next) => onValueChange(key, next)}>
                    <SelectTrigger id={id} {...fieldProps(name)} className="w-full">
                      <SelectValue placeholder={`${field.label ?? ''} 선택`} />
                    </SelectTrigger>
                    <SelectContent>
                      {(field.options ?? []).map((option) => (
                        <SelectItem key={option.value} value={option.value ?? ''}>{option.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : field.type === 'DATE' ? (
                  <Input
                    id={id}
                    {...fieldProps(name)}
                    type="date"
                    value={formatReqYmdForInput(value)}
                    onChange={(event) => onValueChange(key, event.target.value.replace(/-/g, ''))}
                  />
                ) : (
                  <Input
                    id={id}
                    {...fieldProps(name)}
                    inputMode={field.type === 'NUMBER' ? 'decimal' : undefined}
                    value={value}
                    maxLength={field.type === 'NUMBER' ? 20 : field.maxLength ?? undefined}
                    onChange={(event) => onValueChange(key, event.target.value)}
                  />
                )}
                {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
                {renderFieldError(name)}
              </div>
            );
          })}
        </fieldset>
      )}
    </>
  );
}
