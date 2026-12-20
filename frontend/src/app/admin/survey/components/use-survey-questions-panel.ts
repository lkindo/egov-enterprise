'use client';

import { useRef, useState } from 'react';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { surveyAdminService } from '@/services/foundation/system/SurveyAdminService';
import { Survey, SurveyQuestion } from '@/types/business/survey';
import { PageResponse } from '@/types/foundation/system';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useSurveyEditing } from './use-survey-editing';
import { surveyTitleEditSchema } from './survey-panel-form-validation';
import { PERIOD_FIELDS, SURVEYS_FOR_QUESTIONS_KEY } from './survey-questions-model';
import { surveyKeys } from '@/queries/survey-keys';
import { fetchAllPages } from '@/lib/api/fetch-all-pages';

/** 문항 목록과 그 내용보다 먼저 읽은 설문 버전. */
export interface SurveyQuestionsWithVersion {
  questions: SurveyQuestion[];
  srvyVersion: number | null;
}

/**
 * 문항 목록과 설문 버전을 한 쌍으로 읽는다. 문항이 있으면 서버가 문항보다 먼저 읽어 행마다 실은 버전을 쓴다. 문항이 없으면 버전을
 * 실을 행이 없으므로 설문을 먼저 읽고 문항을 다시 읽는다 — 버전을 내용보다 먼저 읽어야 내용이 버전보다 낡지 않는다. 설문지 목록의
 * 버전을 쓰면 그 목록만 다시 읽힌 사이 다른 관리자가 더한 첫 문항을 모른 채 같은 문항을 또 더한다.
 */
export async function loadSurveyQuestions(srvySn: number): Promise<SurveyQuestionsWithVersion> {
  const questions = await surveyAdminService.getQuestions(srvySn);
  if (questions.length > 0) return { questions, srvyVersion: questions[0]!.srvyVersion };
  const survey = await surveyAdminService.getSurvey(srvySn);
  const again = await surveyAdminService.getQuestions(srvySn);
  return { questions: again, srvyVersion: again[0]?.srvyVersion ?? survey.version ?? null };
}

export function useSurveyQuestionsPanel(
  titleEditValidation: ReturnType<typeof useManualFormValidation<typeof surveyTitleEditSchema>>,
) {
  const queryClient = useQueryClient();
  // 파괴적 액션은 native confirm 대신 useConfirm — 본문에 대상과 소실 범위를 노출한다.
  const confirm = useConfirm();
  const [srvySn, setSrvySn] = useState<number | null>(null);
  /** [2026-09-26 DIP B5 F6] 복제 대화상자를 연 원본 설문. */
  const [copySource, setCopySource] = useState<{ srvySn: number; srvyTtl?: string | null } | null>(null);
  const [newQuestion, setNewQuestion] = useState('');
  /** [DIP B4 P6] 새 문항의 선택 방식 — 하나만 고르기(1) 또는 여러 개 고르기(2 이상). */
  const [newQuestionMultiple, setNewQuestionMultiple] = useState(false);
  const [newQuestionFreeText, setNewQuestionFreeText] = useState(false);
  const [newQuestionMaxChoice, setNewQuestionMaxChoice] = useState('2');
  const [newItemFor, selectItemQuestion] = useState<number | null>(null);
  const [newItemOther, setNewItemOther] = useState(false);
  const setNewItemFor = (question: number | null) => {
    selectItemQuestion(question);
    setNewItemOther(false);
  };
  const [newItemText, setNewItemText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deletingTarget, setDeletingTarget] = useState<string | null>(null);
  const questionPendingRef = useRef(false);
  const itemPendingRef = useRef(false);
  const deletePendingRef = useRef(false);
  const surveyDeletePendingRef = useRef(false);
  const releasePendingRef = useRef(false);

  const { data: surveys, isPending: surveysPending, isError: isSurveysError, refetch: refetchSurveys } = useQuery<PageResponse<Survey>>({
    queryKey: SURVEYS_FOR_QUESTIONS_KEY,
    // 목록만 다시 불러올 때 고른 설문과 아직 저장하지 않은 문항을 보존한다.
    throwOnError: false,
    // 선택지는 전부여야 맞다 — 한 쪽만 읽으면 그보다 오래된 항목을 고를 수 없다. 상한 크기로 끝까지 따라간다(건수가 어긋나면 던진다).
    queryFn: async () => {
      const list = await fetchAllPages((page, size) => surveyAdminService.getSurveyList({ page, size }));
      return { list, total: list.length, page: 1, size: list.length, totalPage: 1 };
    },
  });

  const surveysKey = surveyKeys.adminSurveysRoot;
  /** 템플릿은 설문지 등록의 필수 입력이다(SurveyInfoDto.srvyTmpltSn @NotNull). */
  const { data: templates, isError: isTemplatesError, refetch: refetchTemplates } = useQuery({
    queryKey: surveyKeys.adminTemplatesOptions(),
    queryFn: async () => {
      const list = await fetchAllPages((page, size) => surveyAdminService.getTemplateList({ page, size }));
      return { list, total: list.length, page: 1, size: list.length, totalPage: 1 };
    },
    // 템플릿은 이 패널의 보조 선택지다 — 첫 5xx 를 라우트 오류 경계로 올리면 문항 편집 화면 전체가 오류 화면이 된다.
    //   실패는 등록 폼 아래의 안내와 다시 불러오기로 다룬다.
    throwOnError: false,
  });

  const templateOptions = templates?.list ?? [];
  const surveyOptions = surveys?.list ?? [];
  const selectedSurvey = surveyOptions.find((s) => s.srvySn === srvySn) ?? null;

  const questionsKey = surveyKeys.adminQuestions(srvySn);
  /**
   * 문항·선택 항목을 바꾸면 설문 버전도 오르므로 문항과 설문지 목록(버전을 가진 행)을 함께 다시 읽는다. 쓰기는 이 약속이 끝난 뒤에
   * 잠금을 풀어, 다음 쓰기가 다시 읽은 버전을 싣는다.
   */
  const invalidate = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: questionsKey }),
    queryClient.invalidateQueries({ queryKey: surveyKeys.adminSurveysRoot }),
  ]);
  // 수정(제목·기간·문항·항목) 상태와 요청 — 한 번에 하나만 고친다(use-survey-editing.ts).
  const editing = useSurveyEditing({ setError, srvySn, invalidateQuestions: invalidate, titleEditValidation });
  const {
    editingTarget,
    editingText,
    originalEditingText,
    editingPeriod,
    originalEditingPeriod,
    editPendingRef,
  } = editing;
  // 설문지 등록 폼의 입력·처리 중 상태는 SurveyCreateForm 이 따로 등록한다(같은 미저장 확인에 모인다).
  const navigate = useUnsavedChanges(() => ({
    dirty: Boolean(newQuestion || newItemText || newItemOther || editing.otherChanged || (editingTarget && editingText !== originalEditingText)
      || (editingTarget === 'survey' && PERIOD_FIELDS.some((name) => editingPeriod[name] !== originalEditingPeriod[name]))),
    pending: surveyDeletePendingRef.current || questionPendingRef.current || itemPendingRef.current || deletePendingRef.current || editPendingRef.current,
  }));

  const {
    data: questionsData,
    isLoading,
    isError: isQuestionsError,
    error: questionsError,
    refetch: refetchQuestions,
  } = useQuery<SurveyQuestionsWithVersion>({
    queryKey: questionsKey,
    queryFn: () => loadSurveyQuestions(srvySn!),
    enabled: srvySn !== null,
    // 실패는 이 패널의 오류 표시와 다시 시도로 다룬다 — 라우트 오류 경계로 올리면 고른 설문이 초기화된다.
    throwOnError: false,
  });
  const questions = questionsData?.questions ?? [];
  /**
   * 문항을 더하고 설문을 공개할 때 싣는 설문 버전 — 화면에 보이는 문항과 같은 조회에서 온 값이다(loadSurveyQuestions). 설문지 목록만
   * 다시 읽혀 버전이 앞서도 화면의 문항은 그 전 내용이라 목록의 버전을 쓰지 않는다.
   */
  const questionsVersion = questionsData?.srvyVersion;

  return {
    queryClient,
    confirm,
    srvySn,
    setSrvySn,
    copySource,
    setCopySource,
    newQuestion,
    setNewQuestion,
    newQuestionMultiple,
    setNewQuestionMultiple,
    newQuestionFreeText,
    setNewQuestionFreeText,
    newQuestionMaxChoice,
    setNewQuestionMaxChoice,
    newItemFor,
    setNewItemFor,
    newItemOther,
    setNewItemOther,
    newItemText,
    setNewItemText,
    error,
    setError,
    deletingTarget,
    setDeletingTarget,
    questionPendingRef,
    itemPendingRef,
    deletePendingRef,
    surveyDeletePendingRef,
    releasePendingRef,
    surveysKey,
    invalidate,
    editing,
    navigate,
    questions,
    questionsVersion,
    isLoading,
    isQuestionsError,
    questionsError,
    refetchQuestions,
    templateOptions,
    templatesLoaded: templates !== undefined,
    isTemplatesError,
    refetchTemplates,
    surveysPending,
    isSurveysError,
    refetchSurveys,
    surveyOptions,
    selectedSurvey,
  };
}
