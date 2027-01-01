'use client';

import type { MutableRefObject } from 'react';
import { useMutation, type QueryClient } from '@tanstack/react-query';
import { surveyAdminService } from '@/services/foundation/system/SurveyAdminService';
import type { Survey } from '@/types/business/survey';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { omitNulls } from '@/lib/api/omit-nulls';
import { surveyKeys } from '@/queries/survey-keys';
import type { ManualFormErrors } from '@/hooks/useManualFormValidation';
import type { useConfirm } from '@/app/components/ui/confirm-modal';
import type { SurveyInfoUpdate } from './survey-questions-model';
import type { SurveyQuestionsWithVersion } from './use-survey-questions-panel';

export type SurveyVersion = number | null | undefined;
export type DeleteConfirmation = { title: string; message: string };

export function useSurveyQuestionsMutations({
  queryClient,
  confirm,
  srvySn,
  setSrvySn,
  surveyOptions,
  questionsVersion,
  hasAnswerableQuestion,
  isQuestionsError,
  invalidate,
  surveysKey,
  setError,
  setDeletingTarget,
  setNewQuestion,
  setNewQuestionMultiple,
  setNewQuestionFreeText,
  setNewQuestionMaxChoice,
  setNewItemFor,
  setNewItemText,
  questionValidation,
  itemValidation,
  editSurveyPending,
  editPendingRef,
  advanceEditingVersion,
  questionPendingRef,
  itemPendingRef,
  deletePendingRef,
  surveyDeletePendingRef,
  releasePendingRef,
}: {
  queryClient: QueryClient;
  confirm: ReturnType<typeof useConfirm>;
  srvySn: number | null;
  setSrvySn: (sn: number | null) => void;
  surveyOptions: Survey[];
  questionsVersion: SurveyVersion;
  hasAnswerableQuestion: boolean;
  isQuestionsError: boolean;
  invalidate: () => Promise<unknown>;
  surveysKey: readonly unknown[];
  setError: (message: string | null) => void;
  setDeletingTarget: (target: string | null) => void;
  setNewQuestion: (value: string) => void;
  setNewQuestionMultiple: (value: boolean) => void;
  setNewQuestionFreeText: (value: boolean) => void;
  setNewQuestionMaxChoice: (value: string) => void;
  setNewItemFor: (value: number | null) => void;
  setNewItemText: (value: string) => void;
  questionValidation?: { setFormErrors: (errors: ManualFormErrors, focus?: boolean) => void };
  itemValidation?: { setFormErrors: (errors: ManualFormErrors, focus?: boolean) => void };
  editSurveyPending: boolean;
  editPendingRef: MutableRefObject<boolean>;
  advanceEditingVersion: (targetSrvySn: number, sent: SurveyVersion, returned: number) => void;
  questionPendingRef: MutableRefObject<boolean>;
  itemPendingRef: MutableRefObject<boolean>;
  deletePendingRef: MutableRefObject<boolean>;
  surveyDeletePendingRef: MutableRefObject<boolean>;
  releasePendingRef: MutableRefObject<boolean>;
}) {
  const removeSurvey = useMutation({
    mutationFn: (target: { srvySn: number; version: number }) => surveyAdminService.deleteSurvey(target.srvySn, target.version),
    onSuccess: () => {
      setSrvySn(null);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: surveysKey });
    },
    onError: (mutationError: unknown) => {
      setError(extractErrorMessage(mutationError, '설문지 삭제에 실패했습니다.'));
      if (isConflictError(mutationError)) void invalidate();
    },
    onSettled: () => { surveyDeletePendingRef.current = false; },
  });

  // 공개 전환 — 설문지 등록 직후에는 비공개로 시작해 문항 작성 중 응답 유입을 막는다.
  const releaseSurvey = useMutation({
    mutationFn: (payload: { srvySn: number; body: SurveyInfoUpdate }) =>
      surveyAdminService.updateSurvey(payload.srvySn, payload.body),
    onSuccess: async () => { setError(null); await invalidate(); },
    onError: (mutationError: unknown) => {
      setError(extractErrorMessage(mutationError, '설문지 공개 상태를 바꾸지 못했습니다.'));
      if (isConflictError(mutationError)) void invalidate();
    },
    onSettled: () => { releasePendingRef.current = false; },
  });

  const headWritePending = releaseSurvey.isPending || editSurveyPending;

  const handleToggleRelease = async (survey: Survey) => {
    if (releasePendingRef.current) return;
    if (questionPendingRef.current || itemPendingRef.current || deletePendingRef.current || editPendingRef.current) return;
    const releasing = survey.rlsYn === 'N';
    if (releasing && (isQuestionsError || questionsVersion == null || questionsVersion !== survey.version)) {
      setError('설문 내용이 바뀌었을 수 있어 문항과 설문지를 다시 불러왔습니다. 문항을 확인한 뒤 다시 공개해 주세요.');
      void invalidate();
      return;
    }
    if (releasing && !hasAnswerableQuestion) {
      setError('응답할 수 있는 문항을 하나 이상 추가한 뒤 공개해 주세요.');
      return;
    }
    releasePendingRef.current = true;
    const ok = await confirm({
      title: releasing ? '설문지 공개' : '설문지 공개 중단',
      message: releasing
        ? `'${survey.srvyTtl}' 설문지를 응답자에게 공개합니다. 공개한 뒤 응답이 모이면 문항을 더하거나 바꿀 수 없습니다.`
        : `'${survey.srvyTtl}' 설문지를 응답자 목록에서 숨깁니다. 이미 모인 응답은 그대로 남습니다.`,
      confirmText: releasing ? '공개' : '공개 중단',
    });
    if (!ok) { releasePendingRef.current = false; return; }
    releaseSurvey.mutate({
      srvySn: survey.srvySn,
      body: {
        srvyTtl: survey.srvyTtl,
        srvyTmpltSn: survey.srvyTmpltSn,
        ...omitNulls({
          srvyPrps: survey.srvyPrps,
          srvyWrtGdCn: survey.srvyWrtGdCn,
          srvyBgngYmd: survey.srvyBgngYmd,
          srvyEndYmd: survey.srvyEndYmd,
          srvyTrgt: survey.srvyTrgt,
        }),
        rlsYn: releasing ? 'Y' : 'N',
        version: survey.version ?? undefined,
      },
    });
  };

  const advanceAfterRefetch = (targetSrvySn: number, sent: SurveyVersion, returned: number) => {
    const refetched = queryClient.getQueryData<SurveyQuestionsWithVersion>(surveyKeys.adminQuestions(targetSrvySn));
    if (refetched?.srvyVersion !== returned) return;
    advanceEditingVersion(targetSrvySn, sent, returned);
  };

  const onError = (e: unknown) => {
    setError(extractErrorMessage(e, '처리에 실패했습니다.'));
    if (isConflictError(e)) void invalidate();
  };

  const addQuestion = useMutation({
    mutationFn: ({ srvyVersion, ...payload }: { srvySn: number; qstnCn: string; qstnTypeCd: string; qstnSn: number; maxChcCnt: number; srvyVersion: SurveyVersion }) =>
      surveyAdminService.createQuestion(payload.srvySn, payload, srvyVersion),
    onSuccess: async (result, { srvySn: targetSrvySn, srvyVersion }) => {
      setNewQuestion('');
      setNewQuestionMultiple(false);
      setNewQuestionFreeText(false);
      setNewQuestionMaxChoice('2');
      setError(null);
      questionValidation?.setFormErrors({}, false);
      await invalidate();
      advanceAfterRefetch(targetSrvySn, srvyVersion, result.srvyVersion);
    },
    onError: (mutationError: unknown) => {
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) questionValidation?.setFormErrors(fieldErrors);
      else onError(mutationError);
    },
    onSettled: () => {
      questionPendingRef.current = false;
    },
  });

  const removeQuestion = useMutation({
    mutationFn: ({ srvySn: targetSrvySn, srvyQstnSn, srvyVersion }: { srvySn: number; srvyQstnSn: number; srvyVersion: SurveyVersion }) =>
      surveyAdminService.deleteQuestion(targetSrvySn, srvyQstnSn, srvyVersion),
    onSuccess: async (result, { srvySn: targetSrvySn, srvyVersion }) => {
      setError(null);
      await invalidate();
      advanceAfterRefetch(targetSrvySn, srvyVersion, result.srvyVersion);
    },
    onError,
    onSettled: () => {
      deletePendingRef.current = false;
      setDeletingTarget(null);
    },
  });

  const addItem = useMutation({
    mutationFn: ({ srvyVersion, ...payload }: { srvyQstnSn: number; srvySn: number; artclCn: string; etcAnsYn?: string; srvyVersion: SurveyVersion }) =>
      surveyAdminService.createItem(payload.srvyQstnSn, payload, srvyVersion),
    onSuccess: async (result, { srvySn: targetSrvySn, srvyVersion }) => {
      setNewItemFor(null);
      setNewItemText('');
      setError(null);
      itemValidation?.setFormErrors({}, false);
      await invalidate();
      advanceAfterRefetch(targetSrvySn, srvyVersion, result.srvyVersion);
    },
    onError: (mutationError: unknown) => {
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) itemValidation?.setFormErrors(fieldErrors);
      else onError(mutationError);
    },
  });

  const removeItem = useMutation({
    mutationFn: ({ srvyArtclSn, srvyVersion }: { srvyArtclSn: number; srvySn: number; srvyVersion: SurveyVersion }) =>
      surveyAdminService.deleteItem(srvyArtclSn, srvyVersion),
    onSuccess: async (result, { srvySn: targetSrvySn, srvyVersion }) => {
      setError(null);
      await invalidate();
      advanceAfterRefetch(targetSrvySn, srvyVersion, result.srvyVersion);
    },
    onError,
    onSettled: () => {
      deletePendingRef.current = false;
      setDeletingTarget(null);
    },
  });

  const handleDeleteSurvey = async () => {
    if (surveyDeletePendingRef.current || srvySn === null) return;

    const target = surveyOptions.find((s) => s.srvySn === srvySn);
    const version = target?.version;
    if (typeof version !== 'number') {
      setError('설문지 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.');
      return;
    }
    // 삭제는 문항까지 지운다. 설문지 목록만 다시 읽혀 버전이 앞서면 화면의 문항은 그 전 내용이라 그 버전을 보내지 않는다.
    if (questionsVersion != null && questionsVersion !== version) {
      setError('설문 내용이 바뀌어 문항과 설문지를 다시 불러왔습니다. 문항을 확인한 뒤 다시 삭제해 주세요.');
      void invalidate();
      return;
    }
    const ok = await confirm({
      title: '설문지 삭제',
      message: `'${target?.srvyTtl ?? srvySn}' 설문지를 삭제하시겠습니까? 이 설문지의 문항·선택 항목과 이미 모인 응답이 함께 사라지며 되돌릴 수 없습니다.`,
      confirmText: '삭제',
      variant: 'destructive',
    });
    if (!ok) return;

    surveyDeletePendingRef.current = true;
    setError(null);
    removeSurvey.mutate({ srvySn, version });
  };

  return {
    removeSurvey,
    releaseSurvey,
    headWritePending,
    handleToggleRelease,
    addQuestion,
    removeQuestion,
    addItem,
    removeItem,
    handleDeleteSurvey,
  };
}
