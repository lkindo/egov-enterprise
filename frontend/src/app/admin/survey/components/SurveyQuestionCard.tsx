'use client';

import type { ReactNode, RefObject } from 'react';
import { Check, Loader2, MessageSquareText, Pencil, Plus, X } from 'lucide-react';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormErrorSummary } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { omitNulls } from '@/lib/api/omit-nulls';
import type { SurveyAnswer, SurveyQuestion } from '@/types/business/survey';
import { surveyItemCreateSchema, surveyItemValidationLabels } from './survey-panel-form-validation';
import { FREE_TEXT, FREE_TEXT_ANSWER_SLOT, type SurveyItemUpdate, type SurveyQuestionUpdate } from './survey-questions-model';
import type { SurveyEditing } from './use-survey-editing';
import type { SurveyVersion } from './use-survey-questions-mutations';

const DUPLICATE_ITEM_NAME_ERROR = '같은 문항에 동일한 이름의 선택 항목이 이미 있습니다. 다른 항목명을 입력해 주세요.';

function hasDuplicateItemContent(items: readonly SurveyAnswer[] | undefined, content: string, excludeArtclSn?: number): boolean {
  const normalized = content.trim();
  if (!normalized) return false;
  return (items ?? []).some((it) => it.srvyArtclSn !== excludeArtclSn && (it.artclCn ?? '').trim() === normalized);
}

type NewItem = { srvyQstnSn: number; srvySn: number; artclCn: string; etcAnsYn?: string; srvyVersion: SurveyVersion };

type Mutation<TVariables> = {
  mutate: (variables: TVariables, options?: { onSuccess?: () => void; onError?: (error: unknown) => void }) => void;
  isPending: boolean;
};

/** 문항 하나 — 머리(순번·내용·유형·수정·삭제), 선택 항목 목록(수정·삭제), 항목 추가. */
export function SurveyQuestionCard({
  q,
  idx,
  srvySn,
  headWritePending,
  canCreateSurvey,
  canUpdateSurvey,
  editing,
  editQuestion,
  editItem,
  addQuestion,
  addItem,
  deletingTarget,
  deleteQuestionAction,
  renderDeleteItemAction,
  newItemFor,
  setNewItemFor,
  newItemOther,
  setNewItemOther,
  newItemText,
  setNewItemText,
  itemPendingRef,
  questionPendingRef,
  deletePendingRef,
  setError,
  navigate,
}: {
  q: SurveyQuestion;
  idx: number;
  srvySn: number;
  headWritePending: boolean;
  canCreateSurvey: boolean;
  canUpdateSurvey: boolean;
  editing: SurveyEditing;
  editQuestion: Mutation<{ srvyQstnSn: number; srvyVersion: number | null; body: SurveyQuestionUpdate }>;
  editItem: Mutation<{ srvyArtclSn: number; srvyVersion: number | null; body: SurveyItemUpdate }>;
  addQuestion: { isPending: boolean };
  addItem: { mutateAsync: (item: NewItem) => Promise<unknown>; isPending: boolean; variables?: NewItem };
  deletingTarget: string | null;
  deleteQuestionAction: ReactNode;
  renderDeleteItemAction: (item: SurveyAnswer) => ReactNode;
  newItemFor: number | null;
  setNewItemFor: (value: number | null) => void;
  newItemOther: boolean;
  setNewItemOther: (value: boolean) => void;
  newItemText: string;
  setNewItemText: (value: string) => void;
  itemPendingRef: RefObject<boolean>;
  questionPendingRef: RefObject<boolean>;
  deletePendingRef: RefObject<boolean>;
  setError: (message: string | null) => void;
  navigate: (action: () => void) => Promise<boolean>;
}) {
  const itemValidation = useManualFormValidation(surveyItemCreateSchema, {
    labels: surveyItemValidationLabels,
  });
  const {
    editingTarget,
    editingOther,
    setEditingOther,
    editingText,
    setEditingText,
    editingVersion,
    questionEditValidation,
    itemEditValidation,
    beginEdit,
    cancelEdit,
    submitEdit,
  } = editing;

  const submitItem = async (item: NewItem) => {
    if (itemPendingRef.current || questionPendingRef.current || deletePendingRef.current) return;
    itemPendingRef.current = true;
    setError(null);
    try {
      await addItem.mutateAsync(item);
      itemValidation.setFormErrors({}, false);
    } catch (error) {
      // 일반 오류와 버전 충돌은 훅이 처리한다. 주관식 답변 칸에는 필드 오류를 붙일 입력란이 없다.
      const fieldErrors = extractFieldErrors(error);
      if (fieldErrors && q.qstnTypeCd === FREE_TEXT) setError(extractErrorMessage(error, '답변 칸을 만들지 못했습니다.'));
      else if (fieldErrors) itemValidation.setFormErrors(fieldErrors);
    } finally {
      itemPendingRef.current = false;
    }
  };

  return (
    <li className="border rounded-lg bg-card overflow-hidden">
      <div className="flex items-center gap-3 p-4 border-b bg-muted/30">
        <span className="bg-primary text-primary-foreground w-6 h-6 rounded-md flex items-center justify-center text-xs font-bold shrink-0">
          {idx + 1}
        </span>
        {editingTarget === `question-${q.srvyQstnSn}` ? (
          <form
            className="flex items-center gap-2 flex-1 min-w-0"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitEdit(questionEditValidation, { qstnCn: editingText }, (validated) =>
                editQuestion.mutate({
                  srvyQstnSn: q.srvyQstnSn!,
                  srvyVersion: editingVersion,
                  body: {
                    qstnCn: validated.qstnCn,
                    ...omitNulls({
                      qstnSn: q.qstnSn,
                      qstnTypeCd: q.qstnTypeCd,
                      maxChcCnt: q.maxChcCnt,
                    }),
                  },
                }));
            }}
          >
            <Input
              {...questionEditValidation.fieldProps('qstnCn')}
              value={editingText}
              onChange={(e) => { questionEditValidation.clearError('qstnCn'); setEditingText(e.target.value); }}
              aria-label="문항 내용"
              maxLength={4000}
              autoFocus
            />
            <Button type="submit" size="sm" disabled={editQuestion.isPending} aria-busy={editQuestion.isPending || undefined} className="shrink-0">
              {editQuestion.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} 저장
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={editQuestion.isPending} onClick={cancelEdit} className="shrink-0">
              <X size={14} aria-hidden="true" /> 취소
            </Button>
          </form>
        ) : (
          <>
            <span className="font-bold text-foreground flex-1 min-w-0 break-words">{q.qstnCn}</span>
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-hub-blue/10 text-hub-blue shrink-0">
              {q.qstnTypeCd === FREE_TEXT ? '주관식' : '객관식'}
            </span>
            {canUpdateSurvey && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${q.qstnCn} 문항 수정`}
                disabled={deletingTarget !== null || editingTarget !== null || addQuestion.isPending || addItem.isPending || headWritePending}
                className="shrink-0"
                onClick={() => beginEdit(`question-${q.srvyQstnSn}`, q.qstnCn ?? '', q.srvyVersion)}
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
          </>
        )}
        {deleteQuestionAction}
      </div>

      <div className="p-4 space-y-2">
        {(q.items ?? []).length === 0 ? (
          q.qstnTypeCd === FREE_TEXT ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <p className="font-bold text-destructive-emphasis flex items-center gap-2">
                <MessageSquareText size={12} /> 답변 칸이 없어 응답자가 이 문항에 답할 수 없습니다.
              </p>
              {canCreateSurvey && (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-xs"
                  disabled={addItem.isPending || addQuestion.isPending || deletingTarget !== null || headWritePending}
                  aria-busy={addItem.isPending && addItem.variables?.srvyQstnSn === q.srvyQstnSn}
                  onClick={() => void submitItem({
                    srvyQstnSn: q.srvyQstnSn, srvySn, artclCn: FREE_TEXT_ANSWER_SLOT, srvyVersion: q.srvyVersion,
                  })}
                >
                  답변 칸 만들기
                </Button>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground flex items-center gap-2">
              <MessageSquareText size={12} /> 선택 항목이 없습니다 — 항목을 추가해야 응답자가 이 문항에 답할 수 있습니다.
            </p>
          )
        ) : q.qstnTypeCd === FREE_TEXT ? (
          <p className="text-xs text-muted-foreground flex items-center gap-2">
            <MessageSquareText size={12} /> 응답자는 이 문항에 글로 답합니다.
          </p>
        ) : (
          <ul className="space-y-1">
            {(q.items ?? []).map((item) => (
              <li key={item.srvyArtclSn} className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground/50" aria-hidden="true">·</span>
                {editingTarget === `item-${item.srvyArtclSn}` ? (
                  <form
                    className="flex flex-wrap items-center gap-2 flex-1 min-w-0"
                    noValidate
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (editing.editPendingRef.current) return;
                      const validated = itemEditValidation.validate({ artclCn: editingText });
                      if (!validated) return;
                      const nameChanged = validated.artclCn.trim() !== (item.artclCn ?? '').trim();
                      if (nameChanged && hasDuplicateItemContent(q.items, validated.artclCn, item.srvyArtclSn)) {
                        itemEditValidation.setFormErrors({ artclCn: DUPLICATE_ITEM_NAME_ERROR });
                        return;
                      }
                      submitEdit(itemEditValidation, { artclCn: validated.artclCn }, (checked) =>
                        editItem.mutate({
                          srvyArtclSn: item.srvyArtclSn!,
                          srvyVersion: editingVersion,
                          body: {
                            artclCn: checked.artclCn,
                            ...omitNulls({
                              artclSn: item.artclSn,
                              etcAnsYn: editing.otherChanged ? (editingOther ? 'Y' : 'N') : item.etcAnsYn,
                            }),
                          },
                        }));
                    }}
                  >
                    <Input
                      {...itemEditValidation.fieldProps('artclCn')}
                      value={editingText}
                      onChange={(e) => { itemEditValidation.clearError('artclCn'); setEditingText(e.target.value); }}
                      aria-label="선택 항목 내용"
                      maxLength={4000}
                      autoFocus
                    />
                    <label className="flex items-center gap-2">
                      <Checkbox checked={editingOther} disabled={editItem.isPending}
                        onCheckedChange={(value) => setEditingOther(value === true)} />
                      기타 직접 입력 허용
                    </label>
                    <Button type="submit" size="sm" disabled={editItem.isPending} aria-busy={editItem.isPending || undefined} className="shrink-0">
                      {editItem.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} 저장
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={editItem.isPending} onClick={cancelEdit} className="shrink-0">
                      <X size={14} aria-hidden="true" /> 취소
                    </Button>
                    {itemEditValidation.errors.artclCn ? (
                      <p {...itemEditValidation.messageProps('artclCn')} className="text-xs font-bold text-destructive-emphasis w-full" />
                    ) : null}
                  </form>
                ) : (
                  <>
                    <span className="flex-1 min-w-0 break-words">{item.artclCn}{item.etcAnsYn === 'Y' && ' (직접 입력 허용)'}</span>
                    {canUpdateSurvey && (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${item.artclCn} 항목 수정`}
                        disabled={deletingTarget !== null || editingTarget !== null || addQuestion.isPending || addItem.isPending || headWritePending}
                        className="h-7 w-7"
                        onClick={() => beginEdit(`item-${item.srvyArtclSn}`, item.artclCn ?? '', item.srvyVersion, item.etcAnsYn === 'Y')}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                  </>
                )}
                {renderDeleteItemAction(item)}
              </li>
            ))}
          </ul>
        )}

        {newItemFor === q.srvyQstnSn ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (itemPendingRef.current || questionPendingRef.current || deletePendingRef.current) return;
              const validated = itemValidation.validate({
                srvyQstnSn: q.srvyQstnSn,
                srvySn,
                artclCn: newItemText,
              });
              if (!validated) return;
              if (hasDuplicateItemContent(q.items, validated.artclCn)) {
                itemValidation.setFormErrors({ artclCn: DUPLICATE_ITEM_NAME_ERROR });
                return;
              }
              void submitItem({ ...validated, srvyVersion: q.srvyVersion, ...(newItemOther && { etcAnsYn: 'Y' }) });
            }}
            noValidate
            className="space-y-2 pt-2"
          >
            <FormErrorSummary
              errors={itemValidation.errors}
              labels={surveyItemValidationLabels}
              onNavigate={itemValidation.focusError}
            />
            <div className="flex gap-2">
              <Input
                {...itemValidation.fieldProps('artclCn')}
                autoFocus
                value={newItemText}
                onChange={(e) => {
                  itemValidation.clearError('artclCn');
                  setNewItemText(e.target.value);
                }}
                placeholder="항목 내용"
                aria-label="새 항목 내용"
                className="text-sm h-[var(--control-h-sm)]"
                maxLength={4000}
                required
              />
              <Button
                type="submit"
                size="sm"
                disabled={addItem.isPending || addQuestion.isPending || deletingTarget !== null || headWritePending}
              >
                추가
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={addItem.isPending || addQuestion.isPending || deletingTarget !== null}
                onClick={() => {
                  if (itemPendingRef.current || questionPendingRef.current || deletePendingRef.current) return;
                  itemValidation.setFormErrors({}, false);
                  setNewItemFor(null);
                  setNewItemText('');
                }}
              >
                취소
              </Button>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={newItemOther} disabled={addItem.isPending}
                onCheckedChange={(value) => setNewItemOther(value === true)} />
              기타 직접 입력 허용
            </label>
            {itemValidation.errors.artclCn ? (
              <p {...itemValidation.messageProps('artclCn')} className="text-xs font-bold text-destructive-emphasis" />
            ) : null}
          </form>
        ) : canCreateSurvey && q.qstnTypeCd !== FREE_TEXT ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-xs h-7"
            disabled={addQuestion.isPending || addItem.isPending || deletingTarget !== null || headWritePending}
            onClick={() => {
              const open = () => {
                itemValidation.setFormErrors({}, false);
                setNewItemFor(q.srvyQstnSn);
                setNewItemText('');
              };
              if (newItemText || newItemOther) void navigate(open);
              else open();
            }}
          >
            <Plus className="h-3 w-3 mr-1" /> 항목 추가
          </Button>
        ) : null}
      </div>
    </li>
  );
}
