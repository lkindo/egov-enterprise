'use client';

import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { surveyAdminService } from '@/services/foundation/system/SurveyAdminService';
import {
  EMPTY_PERIOD,
  type SurveyInfoUpdate,
  type SurveyItemUpdate,
  type SurveyQuestionUpdate,
} from './survey-questions-model';
import {
  surveyItemEditSchema,
  surveyQuestionEditSchema,
  surveyTitleEditSchema,
} from './survey-panel-form-validation';

/**
 * 문항·항목 관리 패널의 '한 번에 하나만 고치기' 상태(2026-10-18 패널 분해 때 SurveyQuestionsPanel 에서 옮겼다 — 동작 변경 없음).
 *
 * <p>설문지 제목·기간, 문항 내용, 선택 항목 내용의 수정은 같은 상태를 나눠 쓴다 — 고치는 대상(`editingTarget`)은 하나뿐이고
 * 입력값도 하나다. 이 훅은 편집을 열고 닫는 일, 검증을 지난 값만 쓰기로 넘기는 {@link submitEdit} 의 동기 잠금
 * (`editPendingRef`), 세 수정 요청(editSurvey·editQuestion·editItem)을 갖는다. 폼과 그 제출 처리기는 패널 파일에 있다.
 *
 * <p>[2026-09-07] 수정 배선. 2026-08-28 에 등록·삭제만 배선하고 update 3본은 남겨 뒀는데,
 * 그래서 오타 하나를 고치려면 지우고 다시 만들어야 했다(축 2 실측: 소비자 0).
 *
 * <p>⚠ 서버의 update 는 전부 **전체 치환**이다 —
 *   · updateSurvey  → srvyTtl·srvyPrps·srvyWrtGdCn·srvyBgngYmd·srvyEndYmd·srvyTrgt·srvyTmpltSn 7필드
 *   · updateQuestion→ qstnSn·qstnTypeCd·qstnCn·maxChcCnt 4필드
 *   · updateItem    → artclSn·artclCn·etcAnsYn 3필드
 * 바꾸는 필드만 보내면 나머지가 null 로 지워진다. 그래서 목록 행이 가진 나머지 값을 그대로
 * 함께 실어 보낸다(round-trip). 목록 projection 이 SurveyInfoDto·SurveyQuestionDto·
 * SurveyArticleDto 전체를 주므로 별도 상세 조회 없이 가능하다.
 *
 * <p>편집 검증도 등록과 같은 규격을 쓴다 — 오류 요약·첫 오류 포커스·서버 필드 오류 매핑·동기 잠금이 폼 검증 census 의
 * native-form 계약이다(임시 trim 검사로는 그 계약을 못 지킨다).
 *
 * <p>설문 버전: 편집을 열 때 고치는 내용과 같은 응답에서 온 설문 버전을 그 설문 번호와 함께 붙잡아(`editingToken`) 저장에 싣는다 —
 * 제목은 설문지 목록 행의 version, 문항·선택 항목은 문항 목록이 내용과 함께 실은 srvyVersion 이다. 다른 조회의 버전을 쓰면 낡은
 * 내용에 새 버전이 붙어, 저장 시점의 값을 쓰면 편집하는 사이 다시 읽힌 버전이 붙어 다른 관리자의 변경을 조용히 덮는다. 저장이 끝나면
 * 문항과 설문지 목록을 다시 읽은 뒤에 편집을 닫는다 — 다음 편집이 오른 버전을 붙잡게 한다.
 */
export function useSurveyEditing({ setError, srvySn, invalidateQuestions, titleEditValidation }: {
  setError: (message: string | null) => void;
  /** 고른 설문지 — 문항 수정 요청의 경로이고, 편집을 열 때 버전과 함께 붙잡는다. */
  srvySn: number | null;
  /** 고른 설문지의 문항 목록과 설문지 목록을 다시 읽는다 — 다시 읽기가 끝나면 풀린다. */
  invalidateQuestions: () => Promise<unknown>;
  titleEditValidation: ReturnType<typeof useManualFormValidation<typeof surveyTitleEditSchema>>;
}) {
  const [editingTarget, setEditingTarget] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [originalEditingText, setOriginalEditingText] = useState('');
  const [editingOther, setEditingOther] = useState(false);
  const [originalOther, setOriginalOther] = useState(false);
  const [editingPeriod, setEditingPeriod] = useState(EMPTY_PERIOD);
  const [originalEditingPeriod, setOriginalEditingPeriod] = useState(EMPTY_PERIOD);
  const [editingToken, setEditingToken] = useState<{ srvySn: number | null; version: number | null } | null>(null);
  const editingVersion = editingToken?.version ?? null;
  const editPendingRef = useRef(false);

  const questionEditValidation = useManualFormValidation(surveyQuestionEditSchema, {
    labels: { qstnCn: '문항 내용' },
  });
  const itemEditValidation = useManualFormValidation(surveyItemEditSchema, {
    labels: { artclCn: '항목 내용' },
  });

  const clearEditErrors = () => {
    titleEditValidation.setFormErrors({}, false);
    questionEditValidation.setFormErrors({}, false);
    itemEditValidation.setFormErrors({}, false);
  };

  /** `version` 은 고치는 내용과 같은 응답의 설문 버전이다(제목: 설문지 행의 version, 문항·항목: 그 행의 srvyVersion). */
  const beginEdit = (target: string, current: string, version: number | null | undefined, allowOther = false) => {
    if (editPendingRef.current) return;
    setEditingTarget(target);
    setEditingText(current);
    setOriginalEditingText(current);
    setEditingOther(allowOther);
    setOriginalOther(allowOther);
    setEditingToken({ srvySn, version: version ?? null });
    setError(null);
    clearEditErrors();
  };
  /**
   * 이 화면의 다른 문항·선택 항목 쓰기가 설문 버전을 올렸을 때 부른다. 같은 설문에 보낸 버전이 편집을 열 때 붙잡은 버전과 같으면 그 사이
   * 바뀐 것은 이 화면의 쓰기뿐이므로 서버가 돌려준 새 버전으로 옮긴다. 버전이 다르면 다른 관리자가 먼저 고친 것이라, 설문이 다르면
   * 다른 설문의 버전이라 그대로 둔다 — 저장이 409 가 된다.
   */
  const advanceEditingVersion = (targetSrvySn: number, sent: number | null | undefined, returned: number) => {
    setEditingToken((current) => (current !== null && current.srvySn === targetSrvySn && current.version !== null
      && current.version === sent ? { ...current, version: returned } : current));
  };
  /** 다른 관리자가 먼저 고쳐 거부됐으면(409) 목록을 다시 읽는다 — 편집을 닫고 다시 열면 새 버전을 붙잡는다. */
  const refreshOnConflict = (mutationError: unknown) => {
    if (isConflictError(mutationError)) void invalidateQuestions();
  };
  const cancelEdit = () => {
    if (editPendingRef.current) return;
    setEditingTarget(null);
    setEditingText('');
    clearEditErrors();
  };
  const finishEdit = () => {
    editPendingRef.current = false;
    setEditingTarget(null);
    setEditingText('');
    clearEditErrors();
  };

  /**
   * 빈 값은 서버에 보내지 않는다 — 전체 치환이라 빈 문자열이 그대로 저장된다.
   * 검증은 각 편집 폼의 스키마가 하고, 통과한 값만 sink 로 넘긴다.
   */
  const submitEdit = <TInput, TOutput>(
    validation: { validate: (values: TInput) => TOutput | null },
    input: TInput,
    run: (validated: TOutput) => void,
  ) => {
    if (editPendingRef.current) return;
    const validated = validation.validate(input);
    if (!validated) return;
    editPendingRef.current = true;
    setError(null);
    run(validated);
  };

  const editSurvey = useMutation({
    mutationFn: (payload: { srvySn: number; body: SurveyInfoUpdate }) =>
      surveyAdminService.updateSurvey(payload.srvySn, payload.body),
    onSuccess: async () => {
      setError(null);
      // 문항 목록도 설문 버전을 싣는다 — 함께 다시 읽지 않으면 다음 하위 쓰기가 자기 저장 전의 버전으로 409 를 받는다.
      await invalidateQuestions();
      finishEdit();
    },
    onError: (mutationError: unknown) => {
      editPendingRef.current = false;
      refreshOnConflict(mutationError);
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) titleEditValidation.setFormErrors(fieldErrors);
      else setError(extractErrorMessage(mutationError, '설문지 수정에 실패했습니다.'));
    },
  });

  const editQuestion = useMutation({
    mutationFn: (payload: { srvyQstnSn: number; srvyVersion: number | null; body: SurveyQuestionUpdate }) =>
      surveyAdminService.updateQuestion(srvySn!, payload.srvyQstnSn, payload.body, payload.srvyVersion),
    onSuccess: async () => { setError(null); await invalidateQuestions(); finishEdit(); },
    onError: (mutationError: unknown) => {
      editPendingRef.current = false;
      refreshOnConflict(mutationError);
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) questionEditValidation.setFormErrors(fieldErrors);
      else setError(extractErrorMessage(mutationError, '문항 수정에 실패했습니다.'));
    },
  });

  const editItem = useMutation({
    mutationFn: (payload: { srvyArtclSn: number; srvyVersion: number | null; body: SurveyItemUpdate }) =>
      surveyAdminService.updateItem(payload.srvyArtclSn, payload.body, payload.srvyVersion),
    onSuccess: async () => { setError(null); await invalidateQuestions(); finishEdit(); },
    onError: (mutationError: unknown) => {
      editPendingRef.current = false;
      refreshOnConflict(mutationError);
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) itemEditValidation.setFormErrors(fieldErrors);
      else setError(extractErrorMessage(mutationError, '선택 항목 수정에 실패했습니다.'));
    },
  });

  return {
    editSurvey,
    editQuestion,
    editItem,
    editingTarget,
    setEditingTarget,
    editingText,
    setEditingText,
    originalEditingText,
    editingOther,
    setEditingOther,
    otherChanged: editingTarget?.startsWith('item-') && editingOther !== originalOther,
    editingPeriod,
    setEditingPeriod,
    originalEditingPeriod,
    setOriginalEditingPeriod,
    editingVersion,
    advanceEditingVersion,
    editPendingRef,
    titleEditValidation,
    questionEditValidation,
    itemEditValidation,
    beginEdit,
    cancelEdit,
    finishEdit,
    submitEdit,
  };
}

export type SurveyEditing = ReturnType<typeof useSurveyEditing>;
