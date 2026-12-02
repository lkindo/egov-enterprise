'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { surveyAdminService } from '@/services/foundation/system/SurveyAdminService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { FormErrorSummary } from '@/components/ui/form';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { fromDateInputValue, toDateInputValue } from '@/lib/format-date';
import { surveyKeys } from '@/queries/survey-keys';
import {
  surveyInfoCreateSchema,
  surveyInfoValidationLabels,
} from './survey-panel-form-validation';
import {
  EMPTY_PERIOD,
  PERIOD_FIELDS,
  type SurveyInfoUpdate,
} from './survey-questions-model';

/**
 * 설문지 등록 폼 — 입력·검증·요청·동기 잠금을 소유하고, 미저장 입력과 처리 중 상태는 같은 미저장 확인에 등록한다.
 */
export function SurveyCreateForm({ templateOptions, setError, emptyTemplatesHint }: {
  templateOptions: NonNullable<Awaited<ReturnType<typeof surveyAdminService.getTemplateList>>['list']>;
  setError: (message: string | null) => void;
  emptyTemplatesHint?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const [newSurveyTitle, setNewSurveyTitle] = useState('');
  const [newSurveyTemplate, setNewSurveyTemplate] = useState('');
  const [newSurveyPeriod, setNewSurveyPeriod] = useState(EMPTY_PERIOD);
  const surveyPendingRef = useRef(false);
  const surveyValidation = useManualFormValidation(surveyInfoCreateSchema, {
    labels: surveyInfoValidationLabels,
  });
  useUnsavedChanges(() => ({
    dirty: Boolean(newSurveyTitle || newSurveyPeriod.srvyBgngYmd || newSurveyPeriod.srvyEndYmd),
    pending: surveyPendingRef.current,
  }));

  const addSurvey = useMutation({
    mutationFn: (payload: SurveyInfoUpdate) =>
      surveyAdminService.createSurvey(payload),
    onSuccess: () => {
      setNewSurveyTitle('');
      setNewSurveyPeriod(EMPTY_PERIOD);
      setError(null);
      surveyValidation.setFormErrors({}, false);
      void queryClient.invalidateQueries({ queryKey: surveyKeys.adminSurveysRoot });
    },
    onError: (mutationError: unknown) => {
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) surveyValidation.setFormErrors(fieldErrors);
      else setError(extractErrorMessage(mutationError, '설문지 등록에 실패했습니다.'));
    },
    onSettled: () => { surveyPendingRef.current = false; },
  });

  const submitSurvey = (event: React.FormEvent) => {
    event.preventDefault();
    if (surveyPendingRef.current) return;

    const validated = surveyValidation.validate({
      srvyTtl: newSurveyTitle,
      srvyTmpltSn: newSurveyTemplate ? Number(newSurveyTemplate) : 0,
      srvyPrps: '',
      ...newSurveyPeriod,
    });
    if (!validated) return;

    surveyPendingRef.current = true;
    setError(null);
    addSurvey.mutate({
      srvyTtl: validated.srvyTtl,
      srvyTmpltSn: validated.srvyTmpltSn,
      ...(validated.srvyBgngYmd ? { srvyBgngYmd: validated.srvyBgngYmd } : {}),
      ...(validated.srvyEndYmd ? { srvyEndYmd: validated.srvyEndYmd } : {}),
    });
  };

  return (
    <form onSubmit={submitSurvey} noValidate className="space-y-3 rounded-lg border border-border p-4">
      <h3 className="text-sm font-bold text-foreground">설문지 등록</h3>
      <FormErrorSummary
        errors={surveyValidation.errors}
        labels={surveyInfoValidationLabels}
        onNavigate={(name) => { surveyValidation.focusError(name); }}
      />
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex-1 space-y-1.5">
          <label htmlFor="new-survey-title" className="text-xs font-bold text-muted-foreground">설문지 제목</label>
          <Input
            id="new-survey-title"
            {...surveyValidation.fieldProps('srvyTtl')}
            value={newSurveyTitle}
            onChange={(e) => {
              surveyValidation.clearError('srvyTtl');
              setNewSurveyTitle(e.target.value);
            }}
            maxLength={256}
            placeholder="예: 2026년 사내 만족도 조사"
          />
          {surveyValidation.errors.srvyTtl ? (
            <p {...surveyValidation.messageProps('srvyTtl')} className="text-xs text-destructive-emphasis" />
          ) : null}
        </div>
        <div className="space-y-1.5 sm:w-64">
          <label htmlFor="new-survey-template" className="text-xs font-bold text-muted-foreground">템플릿</label>
          <NativeSelect
            id="new-survey-template"
            {...surveyValidation.fieldProps('srvyTmpltSn')}
            value={newSurveyTemplate}
            onChange={(e) => {
              surveyValidation.clearError('srvyTmpltSn');
              setNewSurveyTemplate(e.target.value);
            }}
            className="h-auto w-full rounded-lg bg-card py-2 text-sm"
          >
            <option value="">— 템플릿을 선택하세요 —</option>
            {templateOptions.map((template) => (
              <option key={template.srvyTmpltSn} value={template.srvyTmpltSn}>
                {template.srvyTmpltExpln || `템플릿 ${template.srvyTmpltSn}`}
              </option>
            ))}
          </NativeSelect>
          {surveyValidation.errors.srvyTmpltSn ? (
            <p {...surveyValidation.messageProps('srvyTmpltSn')} className="text-xs text-destructive-emphasis" />
          ) : null}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {PERIOD_FIELDS.map((name) => (
          <div key={name} className="space-y-1.5">
            <label htmlFor={`new-survey-${name}`} className="text-xs font-bold text-muted-foreground">{surveyInfoValidationLabels[name]}</label>
            <Input
              id={`new-survey-${name}`}
              type="date"
              {...surveyValidation.fieldProps(name)}
              value={toDateInputValue(newSurveyPeriod[name])}
              onChange={(event) => {
                surveyValidation.clearError(name);
                setNewSurveyPeriod((current) => ({ ...current, [name]: fromDateInputValue(event.target.value) }));
              }}
              disabled={addSurvey.isPending}
            />
            {surveyValidation.errors[name] ? <p {...surveyValidation.messageProps(name)} className="text-xs text-destructive-emphasis" /> : null}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">시작일을 비우면 즉시 시작하며, 종료일을 비우면 무기한 진행합니다. 시작일과 종료일 당일에도 응답할 수 있습니다.</p>
      <Button type="submit" disabled={addSurvey.isPending} aria-busy={addSurvey.isPending || undefined} className="gap-2">
        <Plus size={16} aria-hidden="true" /> {addSurvey.isPending ? '등록 중…' : '설문지 등록'}
      </Button>
      {templateOptions.length === 0 ? emptyTemplatesHint : null}
    </form>
  );
}
