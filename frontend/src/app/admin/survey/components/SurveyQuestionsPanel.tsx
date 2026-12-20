'use client';

import Link from 'next/link';
import { Check, ListChecks, Loader2, Trash2, X } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { omitNulls } from '@/lib/api/omit-nulls';
import { fromDateInputValue, toDateInputValue } from '@/lib/format-date';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { SurveyCopyDialog } from './SurveyCopyDialog';
import { SurveyCreateForm } from './SurveyCreateForm';
import { SurveyQuestionCard } from './SurveyQuestionCard';
import { SurveyQuestionCreateForm } from './SurveyQuestionCreateForm';
import { SurveySelectionBar } from './SurveySelectionBar';
import { surveyInfoValidationLabels, surveyTitleEditSchema } from './survey-panel-form-validation';
import { PERIOD_FIELDS } from './survey-questions-model';
import { useSurveyQuestionsMutations, type DeleteConfirmation } from './use-survey-questions-mutations';
import { useSurveyQuestionsPanel } from './use-survey-questions-panel';

/**
 * 문항·항목 관리 패널 — 허브의 `questions` 탭에서 렌더한다.
 * 항목(`tb_srvy_artcl`)은 문항 하위 자원이며, 문항 목록은 항목을 중첩해 단일 조회로 가져온다.
 */
export default function SurveyQuestionsPanel() {
  const { user } = useAuth();
  const canCreateSurvey = canPermission(user, 'SURVEY_CREATE_ALL');
  const canUpdateSurvey = canPermission(user, 'SURVEY_UPDATE_ALL');
  const canDeleteSurvey = canPermission(user, 'SURVEY_DELETE_ALL');
  const titleEditValidation = useManualFormValidation(surveyTitleEditSchema, {
    labels: surveyInfoValidationLabels,
  });

  const {
    queryClient, confirm, srvySn, setSrvySn, copySource, setCopySource,
    newQuestion, setNewQuestion, newQuestionMultiple, setNewQuestionMultiple,
    newQuestionFreeText, setNewQuestionFreeText, newQuestionMaxChoice, setNewQuestionMaxChoice,
    newItemFor, setNewItemFor, newItemText, setNewItemText, newItemOther, setNewItemOther, error, setError,
    deletingTarget, setDeletingTarget, questionPendingRef, itemPendingRef,
    deletePendingRef, surveyDeletePendingRef, releasePendingRef, surveysKey, invalidate,
    editing, navigate, questions, questionsVersion, isLoading, isQuestionsError,
    questionsError, refetchQuestions, templateOptions, templatesLoaded, isTemplatesError, refetchTemplates,
    surveysPending, isSurveysError, refetchSurveys, surveyOptions, selectedSurvey,
  } = useSurveyQuestionsPanel(titleEditValidation);

  const {
    editSurvey, editQuestion, editItem, editingTarget, setEditingTarget, editingText, setEditingText,
    editingPeriod, setEditingPeriod, originalEditingPeriod, setOriginalEditingPeriod,
    editingVersion, beginEdit, cancelEdit, submitEdit, advanceEditingVersion, editPendingRef,
  } = editing;

  const {
    removeSurvey, releaseSurvey, headWritePending, handleToggleRelease,
    addQuestion, removeQuestion, addItem, removeItem, handleDeleteSurvey,
  } = useSurveyQuestionsMutations({
    queryClient, confirm, srvySn, setSrvySn, surveyOptions, questionsVersion, isQuestionsError,
    hasAnswerableQuestion: questions.some(question => (question.items?.length ?? 0) > 0),
    invalidate, surveysKey, setError, setDeletingTarget, setNewQuestion,
    setNewQuestionMultiple, setNewQuestionFreeText, setNewQuestionMaxChoice,
    setNewItemFor, setNewItemText, editSurveyPending: editSurvey.isPending,
    editPendingRef, advanceEditingVersion, questionPendingRef, itemPendingRef,
    deletePendingRef, surveyDeletePendingRef, releasePendingRef,
  });

  const beginDelete = async (target: string, confirmation: DeleteConfirmation, remove: () => void) => {
    if (deletePendingRef.current || questionPendingRef.current || itemPendingRef.current) return;
    deletePendingRef.current = true;
    const ok = await confirm({ ...confirmation, confirmText: '삭제', variant: 'destructive' });
    if (!ok) { deletePendingRef.current = false; return; }
    setDeletingTarget(target);
    setError(null);
    remove();
  };

  const childWritePending = addQuestion.isPending || addItem.isPending || removeQuestion.isPending || removeItem.isPending
    || editQuestion.isPending || editItem.isPending;

  return (
    <div className="space-y-6">
      {canCreateSurvey && (
        <SurveyCreateForm
          templateOptions={templateOptions}
          setError={setError}
          emptyTemplatesHint={isTemplatesError ? (
            // 조회 실패를 '템플릿 없음'으로 말하지 않는다 — 있는 템플릿을 새로 만들라고 안내하게 된다.
            <p role="alert" className="text-xs text-destructive-emphasis">
              템플릿 목록을 불러오지 못했습니다.{' '}
              <button type="button" className="underline" onClick={() => void refetchTemplates()}>다시 불러오기</button>
            </p>
          ) : templatesLoaded ? (
            <p className="text-xs text-muted-foreground">
              등록된 템플릿이 없습니다. <Link href="/admin/survey/hub?tab=templates" className="text-primary underline">템플릿 만들기</Link> 후 설문지를 등록하세요.
            </p>
          ) : null}
        />
      )}

      {isSurveysError && (
        <p role="alert" className="text-sm text-destructive-emphasis">
          설문 목록을 불러오지 못했습니다.{' '}
          <button type="button" className="underline" onClick={() => void refetchSurveys()}>설문 목록 다시 불러오기</button>
        </p>
      )}
      <SurveySelectionBar
        surveyOptions={surveyOptions}
        srvySn={srvySn}
        selectedSurvey={selectedSurvey}
        onSelect={(next) => {
          void navigate(() => {
            setSrvySn(next);
            setNewQuestion(''); setNewItemFor(null); setNewItemText('');
            setEditingTarget(null); setEditingText('');
            setError(null);
            titleEditValidation.setFormErrors({}, false);
          });
        }}
        canCreateSurvey={canCreateSurvey}
        canUpdateSurvey={canUpdateSurvey}
        editing={editingTarget !== null}
        deletePending={removeSurvey.isPending}
        onBeginSurveyEdit={(survey) => {
          const period = { srvyBgngYmd: survey.srvyBgngYmd ?? '', srvyEndYmd: survey.srvyEndYmd ?? '' };
          setEditingPeriod(period);
          setOriginalEditingPeriod(period);
          beginEdit('survey', survey.srvyTtl ?? '', survey.version);
        }}
        onCopy={setCopySource}
        releaseAction={canUpdateSurvey && selectedSurvey && (
          <Button
            type="button" variant="outline" size="sm"
            disabled={removeSurvey.isPending || releaseSurvey.isPending || childWritePending || editingTarget !== null}
            aria-busy={releaseSurvey.isPending || undefined}
            onClick={() => { void handleToggleRelease(selectedSurvey); }}
            className="shrink-0"
          >
            {selectedSurvey.rlsYn === 'N' ? '응답자에게 공개' : '공개 중단'}
          </Button>
        )}
        deleteAction={canDeleteSurvey && (
          <Button
            type="button" variant="outline" size="sm"
            disabled={srvySn === null || removeSurvey.isPending || editingTarget !== null}
            aria-busy={removeSurvey.isPending || undefined}
            onClick={() => { void handleDeleteSurvey(); }}
            className="shrink-0 border-destructive/30 text-destructive-emphasis hover:bg-destructive hover:text-destructive-foreground"
          >
            <Trash2 size={14} aria-hidden="true" /> {removeSurvey.isPending ? '삭제 중…' : '설문지 삭제'}
          </Button>
        )}
      />

      {editingTarget === 'survey' && selectedSurvey ? (
        <form
          className="space-y-3 rounded-lg border border-border p-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submitEdit(titleEditValidation, { srvyTtl: editingText, ...editingPeriod }, (validated) =>
              editSurvey.mutate({
                srvySn: selectedSurvey.srvySn!,
                body: {
                  srvyTtl: validated.srvyTtl,
                  srvyTmpltSn: selectedSurvey.srvyTmpltSn,
                  ...omitNulls({
                    srvyPrps: selectedSurvey.srvyPrps,
                    srvyWrtGdCn: selectedSurvey.srvyWrtGdCn,
                    srvyBgngYmd: editingPeriod.srvyBgngYmd === originalEditingPeriod.srvyBgngYmd ? selectedSurvey.srvyBgngYmd : validated.srvyBgngYmd,
                    srvyEndYmd: editingPeriod.srvyEndYmd === originalEditingPeriod.srvyEndYmd ? selectedSurvey.srvyEndYmd : validated.srvyEndYmd,
                    srvyTrgt: selectedSurvey.srvyTrgt,
                  }),
                  version: editingVersion ?? undefined,
                },
              }));
          }}
        >
          <FormErrorSummary errors={titleEditValidation.errors} labels={surveyInfoValidationLabels} onNavigate={(name) => { titleEditValidation.focusError(name); }} />
          <Input
            {...titleEditValidation.fieldProps('srvyTtl')}
            value={editingText}
            onChange={(e) => { titleEditValidation.clearError('srvyTtl'); setEditingText(e.target.value); }}
            aria-label="설문지 제목 수정"
            maxLength={256}
            autoFocus
          />
          <div className="grid gap-3 sm:grid-cols-2">
            {PERIOD_FIELDS.map((name) => (
              <div key={name} className="space-y-1.5">
                <label htmlFor={`edit-survey-${name}`} className="text-xs font-bold text-muted-foreground">{surveyInfoValidationLabels[name]} 수정</label>
                <Input
                  id={`edit-survey-${name}`}
                  type="date"
                  {...titleEditValidation.fieldProps(name)}
                  value={toDateInputValue(editingPeriod[name])}
                  onChange={(event) => {
                    titleEditValidation.clearError(name);
                    setEditingPeriod((current) => ({ ...current, [name]: fromDateInputValue(event.target.value) }));
                  }}
                  disabled={editSurvey.isPending}
                />
                {titleEditValidation.errors[name] ? <p {...titleEditValidation.messageProps(name)} className="text-xs text-destructive-emphasis" /> : null}
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">시작일을 비우면 즉시 시작하며, 종료일을 비우면 무기한 진행합니다.</p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={editSurvey.isPending} aria-busy={editSurvey.isPending || undefined} className="shrink-0">
              {editSurvey.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} 저장
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={editSurvey.isPending} onClick={cancelEdit} className="shrink-0">
              <X size={14} aria-hidden="true" /> 취소
            </Button>
          </div>
        </form>
      ) : null}
      {editingTarget === 'survey' && titleEditValidation.errors.srvyTtl ? (
        <p {...titleEditValidation.messageProps('srvyTtl')} className="text-xs font-bold text-destructive-emphasis" />
      ) : null}

      {error && <p role="alert" className="text-sm text-destructive-emphasis">{error}</p>}

      {surveysPending ? (
        <p role="status" className="text-sm text-muted-foreground">설문 목록을 불러오는 중입니다.</p>
      ) : srvySn === null && surveyOptions.length === 0 ? (
        !isSurveysError && <p role="status" className="text-sm text-muted-foreground">등록된 설문이 없습니다.</p>
      ) : srvySn === null ? (
        <div className="p-16 text-center bg-card rounded-lg border-2 border-dashed">
          <ListChecks size={36} className="mx-auto text-muted-foreground/30 mb-3" aria-hidden="true" />
          <p className="text-muted-foreground">설문을 선택하면 문항과 선택 항목을 관리할 수 있습니다.</p>
        </div>
      ) : isLoading ? (
        <div role="status" className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden="true" />
          <span className="sr-only">문항을 불러오는 중입니다.</span>
        </div>
      ) : isQuestionsError ? (
        <ErrorStateDisplay error={questionsError} onRetry={() => { void refetchQuestions(); }} />
      ) : (
        <>
          {canCreateSurvey && (
            <SurveyQuestionCreateForm
              key={srvySn}
              srvySn={srvySn}
              surveyVersion={questionsVersion}
              headWritePending={headWritePending}
              questions={questions}
              newQuestion={newQuestion}
              setNewQuestion={setNewQuestion}
              newQuestionMultiple={newQuestionMultiple}
              setNewQuestionMultiple={setNewQuestionMultiple}
              newQuestionFreeText={newQuestionFreeText}
              setNewQuestionFreeText={setNewQuestionFreeText}
              newQuestionMaxChoice={newQuestionMaxChoice}
              setNewQuestionMaxChoice={setNewQuestionMaxChoice}
              questionPendingRef={questionPendingRef}
              itemPendingRef={itemPendingRef}
              deletePendingRef={deletePendingRef}
              addQuestion={addQuestion}
              addItem={addItem}
              deletingTarget={deletingTarget}
              setError={setError}
            />
          )}

          {questions.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-12">등록된 문항이 없습니다.</p>
          ) : (
            <ul className="space-y-4">
              {questions.map((q, idx) => (
                <SurveyQuestionCard
                  key={`${srvySn}-${q.srvyQstnSn}`}
                  q={q}
                  idx={idx}
                  srvySn={srvySn}
                  headWritePending={headWritePending}
                  canCreateSurvey={canCreateSurvey}
                  canUpdateSurvey={canUpdateSurvey}
                  editing={editing}
                  editQuestion={editQuestion}
                  editItem={editItem}
                  addQuestion={addQuestion}
                  addItem={addItem}
                  deletingTarget={deletingTarget}
                  deleteQuestionAction={canDeleteSurvey && (
                    <Button
                      variant="ghost" size="icon-sm"
                      aria-label={deletingTarget === `question-${q.srvyQstnSn}` ? `${q.qstnCn} 문항 삭제 중` : `${q.qstnCn} 문항 삭제`}
                      aria-busy={deletingTarget === `question-${q.srvyQstnSn}`}
                      disabled={deletingTarget !== null || addQuestion.isPending || addItem.isPending || headWritePending}
                      className="text-destructive-emphasis hover:bg-destructive/10 shrink-0"
                      onClick={() => {
                        void beginDelete(
                          `question-${q.srvyQstnSn}`,
                          { title: '문항 삭제', message: `'${q.qstnCn ?? q.srvyQstnSn}' 문항을 삭제하시겠습니까? 이 문항의 선택 항목도 함께 사라지며 되돌릴 수 없습니다.` },
                          () => removeQuestion.mutate({ srvySn, srvyQstnSn: q.srvyQstnSn, srvyVersion: q.srvyVersion }),
                        );
                      }}
                    >
                      {deletingTarget === `question-${q.srvyQstnSn}` ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                    </Button>
                  )}
                  renderDeleteItemAction={(item) => canDeleteSurvey && (
                    <Button
                      variant="ghost" size="icon"
                      aria-label={deletingTarget === `item-${item.srvyArtclSn}` ? `${item.artclCn} 항목 삭제 중` : `${item.artclCn} 항목 삭제`}
                      aria-busy={deletingTarget === `item-${item.srvyArtclSn}`}
                      disabled={deletingTarget !== null || addQuestion.isPending || addItem.isPending || headWritePending}
                      className="h-7 w-7 text-destructive-emphasis hover:bg-destructive/10"
                      onClick={() => {
                        void beginDelete(
                          `item-${item.srvyArtclSn}`,
                          { title: '선택 항목 삭제', message: `'${q.qstnCn ?? q.srvyQstnSn}' 문항의 '${item.artclCn ?? item.srvyArtclSn}' 항목을 삭제하시겠습니까? 삭제하면 되돌릴 수 없습니다.` },
                          () => removeItem.mutate({ srvyArtclSn: item.srvyArtclSn, srvySn, srvyVersion: item.srvyVersion }),
                        );
                      }}
                    >
                      {deletingTarget === `item-${item.srvyArtclSn}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                    </Button>
                  )}
                  newItemFor={newItemFor}
                  setNewItemFor={setNewItemFor}
                  newItemOther={newItemOther}
                  setNewItemOther={setNewItemOther}
                  newItemText={newItemText}
                  setNewItemText={setNewItemText}
                  itemPendingRef={itemPendingRef}
                  questionPendingRef={questionPendingRef}
                  deletePendingRef={deletePendingRef}
                  setError={setError}
                  navigate={navigate}
                />
              ))}
            </ul>
          )}
        </>
      )}
      {copySource ? (
        <SurveyCopyDialog
          source={copySource}
          onClose={() => setCopySource(null)}
          onCopied={(copySn) => {
            void queryClient.invalidateQueries({ queryKey: surveysKey });
            setSrvySn(copySn);
            setNewQuestion(''); setNewItemFor(null); setNewItemText('');
            setEditingTarget(null); setEditingText('');
            setError(null);
          }}
        />
      ) : null}
    </div>
  );
}
