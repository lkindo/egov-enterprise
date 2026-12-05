'use client';

import type { RefObject } from 'react';
import { Plus } from 'lucide-react';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import type { SurveyQuestion } from '@/types/business/survey';
import { surveyQuestionCreateSchema, surveyQuestionValidationLabels } from './survey-panel-form-validation';
import { FREE_TEXT, MULTIPLE_CHOICE } from './survey-questions-model';
import type { SurveyVersion } from './use-survey-questions-mutations';

type Mutation<TVariables> = {
  mutate: (variables: TVariables, options?: { onSuccess?: () => void; onError?: (error: unknown) => void }) => void;
  isPending: boolean;
};

/** 새 문항 추가 폼. 검증 어댑터는 이 폼이 직접 소유한다. */
export function SurveyQuestionCreateForm({
  srvySn,
  surveyVersion,
  headWritePending,
  questions,
  newQuestion,
  setNewQuestion,
  newQuestionMultiple,
  setNewQuestionMultiple,
  newQuestionFreeText,
  setNewQuestionFreeText,
  newQuestionMaxChoice,
  setNewQuestionMaxChoice,
  questionPendingRef,
  itemPendingRef,
  deletePendingRef,
  addQuestion,
  addItem,
  deletingTarget,
  setError,
}: {
  srvySn: number;
  surveyVersion: SurveyVersion;
  headWritePending: boolean;
  questions: SurveyQuestion[];
  newQuestion: string;
  setNewQuestion: (value: string) => void;
  newQuestionMultiple: boolean;
  setNewQuestionMultiple: (value: boolean) => void;
  newQuestionFreeText: boolean;
  setNewQuestionFreeText: (value: boolean) => void;
  newQuestionMaxChoice: string;
  setNewQuestionMaxChoice: (value: string) => void;
  questionPendingRef: RefObject<boolean>;
  itemPendingRef: RefObject<boolean>;
  deletePendingRef: RefObject<boolean>;
  addQuestion: Mutation<{ srvySn: number; qstnCn: string; qstnTypeCd: string; qstnSn: number; maxChcCnt: number; srvyVersion: SurveyVersion }>;
  addItem: { isPending: boolean };
  deletingTarget: string | null;
  setError: (message: string | null) => void;
}) {
  const questionValidation = useManualFormValidation(surveyQuestionCreateSchema, {
    labels: surveyQuestionValidationLabels,
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (questionPendingRef.current || itemPendingRef.current || deletePendingRef.current) return;
        // 순번은 '문항 수 + 1' 이 아니라 가장 큰 순번 다음이다 — 중간 문항을 지운 뒤 추가할 때 겹치지 않게 한다.
        const nextQstnSn = questions.reduce((max, question) => Math.max(max, question.qstnSn ?? 0), 0) + 1;
        const validated = questionValidation.validate({
          srvySn,
          qstnCn: newQuestion,
          qstnTypeCd: newQuestionFreeText ? FREE_TEXT : MULTIPLE_CHOICE,
          qstnSn: nextQstnSn,
          maxChcCnt: !newQuestionFreeText && newQuestionMultiple ? Number(newQuestionMaxChoice) : 1,
        });
        if (!validated) return;
        setError(null);
        questionPendingRef.current = true;
        addQuestion.mutate(
          { ...validated, srvyVersion: surveyVersion },
          {
            onSuccess: () => questionValidation.setFormErrors({}, false),
            onError: (mutationError) => {
              const fieldErrors = extractFieldErrors(mutationError);
              if (fieldErrors) questionValidation.setFormErrors(fieldErrors);
            },
          },
        );
      }}
      noValidate
      className="space-y-2"
    >
      <FormErrorSummary
        errors={questionValidation.errors}
        labels={surveyQuestionValidationLabels}
        onNavigate={questionValidation.focusError}
      />
      <div className="flex gap-2">
        <Input
          {...questionValidation.fieldProps('qstnCn')}
          value={newQuestion}
          onChange={(e) => {
            questionValidation.clearError('qstnCn');
            setNewQuestion(e.target.value);
          }}
          placeholder="새 문항 내용"
          aria-label="새 문항 내용"
          maxLength={4000}
          required
        />
        <Button
          type="submit"
          disabled={addQuestion.isPending || addItem.isPending || deletingTarget !== null || headWritePending}
          className="shrink-0"
        >
          <Plus className="h-4 w-4 mr-1" /> 문항 추가
        </Button>
      </div>
      {questionValidation.errors.qstnCn ? (
        <p {...questionValidation.messageProps('qstnCn')} className="text-xs font-bold text-destructive-emphasis" />
      ) : null}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          <span className="text-muted-foreground">선택 방식</span>
          <NativeSelect
            aria-label="선택 방식"
            className="px-2 text-sm"
            value={newQuestionFreeText ? 'free-text' : newQuestionMultiple ? 'multiple' : 'single'}
            onChange={(e) => {
              questionValidation.clearError('maxChcCnt');
              setNewQuestionFreeText(e.target.value === 'free-text');
              setNewQuestionMultiple(e.target.value === 'multiple');
            }}
          >
            <option value="single">하나만 고르기</option>
            <option value="multiple">여러 개 고르기</option>
            <option value="free-text">글로 답하기(주관식)</option>
          </NativeSelect>
        </label>
        {newQuestionMultiple && (
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">최대 선택 수</span>
            <Input
              {...questionValidation.fieldProps('maxChcCnt')}
              type="number"
              min={2}
              max={20}
              className="w-20"
              value={newQuestionMaxChoice}
              onChange={(e) => {
                questionValidation.clearError('maxChcCnt');
                setNewQuestionMaxChoice(e.target.value);
              }}
              aria-label="최대 선택 수"
            />
          </label>
        )}
        <span className="text-xs text-muted-foreground">응답이 모인 뒤에는 문구와 선택 방식을 바꿀 수 없습니다.</span>
      </div>
      {questionValidation.errors.maxChcCnt ? (
        <p {...questionValidation.messageProps('maxChcCnt')} className="text-xs font-bold text-destructive-emphasis" />
      ) : null}
    </form>
  );
}
