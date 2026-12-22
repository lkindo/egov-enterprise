'use client';

import { useRef, useState } from 'react';
import { getHttpStatus, isConflictError } from '@/lib/query/list-query-defaults';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { surveyParticipationService } from '@/services/foundation/survey/SurveyParticipationService';
import { invalidateAfterSurveyResponse } from '@/queries/survey-query-options';
import { FREE_TEXT_QUESTION_TYPE, type Survey, type SurveyQuestion, type SurveyResponseSubmit } from '@/types/business/survey';
import { useSurveyToday } from '../use-survey-today';
import {
  SURVEY_STATUS_LABEL,
  describeSurveyAvailability,
  displaySurveyYmd,
  getSurveyStatus,
} from '@/lib/survey-status';
import { SurveyStatsPanel } from '../components/SurveyStatsPanel';
import { surveyKeys } from '@/queries/survey-keys';
import { useAuth } from '@/contexts/AuthContext';
import { useServerInitialData } from '@/hooks/api/use-server-initial-data';
import type { InitialDataPrincipal } from '@/lib/auth/initial-data-principal';
import { canPermission } from '@/lib/auth/permissions';

function sameQuestion(a: SurveyQuestion, b: SurveyQuestion): boolean {
  const items = a.items ?? [];
  return a.qstnCn === b.qstnCn && a.qstnTypeCd === b.qstnTypeCd && a.maxChcCnt === b.maxChcCnt
    && items.length === (b.items ?? []).length
    && items.every((item, i) => {
      const other = b.items?.[i];
      return other && item.srvyArtclSn === other.srvyArtclSn && item.artclCn === other.artclCn
        && item.etcAnsYn === other.etcAnsYn;
    });
}

/**
 * 설문 응답 화면.
 *
 * <p><b>⚠ 종전에는 라우트 파라미터를 아예 쓰지 않았다.</b> `/survey/[id]` 인데 컴포넌트는
 * 구 문자열 설문 ID 쿼리를 읽었고 `page.tsx` 도 {@code params} 를 넘기지 않았다.
 * 이제 경로 세그먼트를 그대로 받아 쓴다.
 *
 * 설문 목록에서 상세로 들어온 사용자가 응답할 수 있는지는 이 화면에서 권한과 설문 상태로 판단한다.
 *
 * <p>필요한 것은 전부 이미 있었다 — 문항 조회 `GET /api/v1/surveys/{srvySn}/questions` 와
 * 제출 `POST /api/v1/surveys/{srvySn}/responses` 가 일반 사용자에게 열려 있고(지금은
 * 기능 권한 SURVEY_READ·SURVEY_SUBMIT, 기본 배정상 ROLE_USER 포함), 서버가 문항·항목 소속 검증과
 * 중복 제출 차단까지 수행한다. 프런트 서비스의
 * 제출 경로만 존재하지 않는 `/respond` 를 가리키고 있었고 호출부가 0건이라 아무도 몰랐다.
 *
 * <p>통계는 응답 아래에 그대로 남긴다 — 이미 응답한 사용자와 결과를 보러 온 사용자가 같은
 * 경로로 들어오기 때문이다.
 */
export default function SurveyDetailClient({
  srvySn,
  initialSurvey,
  initialQuestions,
  initialPrincipal,
  initialTodayYmd,
}: {
  srvySn: number;
  initialSurvey?: Survey;
  initialQuestions?: SurveyQuestion[];
  /** 서버가 첫 자료를 계산한 계정·권한. 지금 사용자와 다르면 첫 자료를 쓰지 않는다(useServerInitialData). */
  initialPrincipal?: InitialDataPrincipal | null;
  initialTodayYmd?: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { user, loading: authLoading } = useAuth();
  /*
   * 서버가 그린 첫 자료는 그것을 계산한 계정의 것이다. 설문 정보의 '이미 응답함'은 로그인 ID 로 계산하고, 배포 전 설문은 설문 수정
   * 권한(SURVEY_UPDATE_ALL)이 있어야 정보와 문항을 읽는다. 지금 사용자와 다르거나 화면이 떠 있는 동안 계정·권한이 바뀌면 둘 다
   * 지금 인증으로 다시 읽는다.
   */
  const serverInitial = useServerInitialData(initialPrincipal, user);

  /** 문항별 선택 항목 목록. key = srvyQstnSn, value = srvyArtclSn[]. 복수선택(maxChcCnt > 1) 지원 */
  const [selected, setSelected] = useState<Record<number, number[]>>({});
  /**
   * 고른 '기타' 항목의 직접 입력. key = srvyArtclSn — 서버는 답 행(항목)마다 기타 답을 받으므로, 한 문항에 '기타' 항목이 둘
   * 이상이어도 각 항목의 글이 따로 나간다.
   */
  const [etcText, setEtcText] = useState<Record<number, string>>({});
  /** 주관식 문항의 답. key = srvyQstnSn. 답은 그 문항의 답변 칸(첫 항목)에 담겨 제출된다. */
  const [writtenAnswer, setWrittenAnswer] = useState<Record<number, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  /**
   * 동기 잠금 — 같은 tick 의 연속 제출이 응답 행을 두 벌 만들지 않게 한다.
   * 이름이 `...Ref` 로 끝나야 폼 validation census 의 동기 잠금 탐지가 인식한다(저장소 규약).
   */
  const submitPendingRef = useRef(false);

  const {
    data: questions,
    isLoading,
    error,
    refetch,
  } = useQuery<SurveyQuestion[]>({
    queryKey: surveyKeys.questions(srvySn),
    queryFn: () => surveyParticipationService.getQuestions(srvySn),
    initialData: serverInitial.initialData(initialQuestions),
  });

  /*
   * [2026-09-05] 설문 자체(제목·기간)를 함께 읽는다. 종전에는 제목 대신 일련번호를 보여 줬고,
   * 기간을 보지 않아 종료된 설문에도 제출 버튼이 열려 있었다 — 서버도 기간을 검사하지 않아
   * 응답이 실제로 저장됐다. 판정 규칙은 서버(SurveyResultService.assertWithinPeriod)와 같다.
   */
  const {
    data: survey,
    isLoading: isSurveyLoading,
    isError: isSurveyError,
    refetch: refetchSurvey,
  } = useQuery<Survey>({
    queryKey: surveyKeys.detail(srvySn),
    queryFn: () => surveyParticipationService.getSurvey(srvySn),
    initialData: serverInitial.initialData(initialSurvey),
  });
  const today = useSurveyToday(initialTodayYmd);
  const surveyStatus = survey ? getSurveyStatus(survey, today) : null;
  const availability = survey ? describeSurveyAvailability(survey, today) : null;
  const isOpen = surveyStatus === 'active';
  // [2026-09-26 DIP V8] 화면을 열 때 이미 응답했는지 안다 — 다 고르고 제출해야 비로소 거부되지 않게.
  const alreadyResponded = survey?.responded === true;
  const answered = isSubmitted || alreadyResponded;
  const queryClient = useQueryClient();

  // 답을 쓰기 시작한 문항 묶음을 고정한다. 백그라운드 재조회가 옛 답에 새 버전을 붙이면 안 된다.
  const [draftQuestions, setDraftQuestions] = useState<SurveyQuestion[]>();
  const questionList = draftQuestions ?? questions ?? [];
  const srvyVersion = questionList[0]?.srvyVersion;
  // [2026-09-26 DIP B4 P6, D4] 전 문항 응답이 필수다 — 고를 선택지가 있는 문항에 모두 답해야 제출할 수 있다(서버도 400).
  //   종전에는 한 문항만 골라도 제출돼 통계의 문항별 응답 수가 설문 응답 수와 어긋났다.
  const answerableQuestions = questionList.filter((question) => (question.items ?? []).length > 0);
  // 주관식은 글을 적어야 답한 것이다 — 빈 답은 서버도 400 이다.
  const isFreeText = (question: SurveyQuestion) => question.qstnTypeCd === FREE_TEXT_QUESTION_TYPE;
  const unansweredCount = answerableQuestions
    .filter((question) => (isFreeText(question)
      ? !(writtenAnswer[question.srvyQstnSn] ?? '').trim()
      : (selected[question.srvyQstnSn] ?? []).length === 0)).length;
  // 제출은 조회와 권한이 다르다(SURVEY_SUBMIT). 조회 권한만 있는 사람이 모든 문항에 답한 뒤에야 서버 거부를 만나지 않게 화면이 먼저
  //   닫는다 — 표시 판정이며 서버 인가는 그대로 집행된다.
  const maySubmit = !authLoading && canPermission(user, 'SURVEY_SUBMIT');
  const canSubmit = srvyVersion != null && maySubmit && isOpen && answerableQuestions.length > 0 && unansweredCount === 0 && !isSubmitting && !answered;

  const handleSelectOption = (question: SurveyQuestion, articleSn: number) => {
    setDraftQuestions(questionList);
    const maxChoice = question.maxChcCnt ?? 1;
    const currentList = selected[question.srvyQstnSn] ?? [];
    setSubmitError(null);

    if (maxChoice <= 1) {
      setSelected((prev) => ({ ...prev, [question.srvyQstnSn]: [articleSn] }));
      return;
    }

    // 복수 선택 지원
    if (currentList.includes(articleSn)) {
      setSelected((prev) => ({
        ...prev,
        [question.srvyQstnSn]: currentList.filter((sn) => sn !== articleSn),
      }));
    } else {
      if (currentList.length >= maxChoice) {
        toast(`최대 ${maxChoice}개까지 선택할 수 있습니다.`, 'info');
        return;
      }
      setSelected((prev) => ({
        ...prev,
        [question.srvyQstnSn]: [...currentList, articleSn],
      }));
    }
  };

  const handleSubmit = async () => {
    if (submitPendingRef.current || !canSubmit || srvyVersion == null) return;
    submitPendingRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const payload: SurveyResponseSubmit = {
        srvyVersion,
        answers: [
          ...answerableQuestions.filter(isFreeText).flatMap((question) => {
            // answerableQuestions 는 항목이 하나 이상인 문항만 남기므로 첫 항목은 늘 있다 — 없으면 보낼 항목 번호가 없어 뺀다.
            const [firstItem] = question.items ?? [];
            if (!firstItem) return [];
            return [{
              srvyQstnSn: question.srvyQstnSn,
              srvyArtclSn: firstItem.srvyArtclSn,
              rspdntAnsCn: (writtenAnswer[question.srvyQstnSn] ?? '').trim(),
            }];
          }),
          ...Object.entries(selected).flatMap(([questionSn, articleSns]) => {
            const srvyQstnSn = Number(questionSn);
            const question = questionList.find((q) => q.srvyQstnSn === srvyQstnSn);
            if (question && isFreeText(question)) return [];

            return articleSns.map((articleSn) => {
              const item = question?.items?.find((it) => it.srvyArtclSn === articleSn);
              const isEtc = item?.etcAnsYn === 'Y';
              const etc = etcText[articleSn]?.trim();
              return {
                srvyQstnSn,
                srvyArtclSn: articleSn,
                ...(isEtc && etc ? { etcAnsCn: etc } : {}),
              };
            });
          }),
        ],
      };

      await surveyParticipationService.submitAnswers(srvySn, payload);
      setIsSubmitted(true);
      // 제출한 응답이 바로 아래 통계와, 목록의 '응답함'·홈 카드·내 응답 목록에 반영되게 한다.
      invalidateAfterSurveyResponse(queryClient, srvySn);
      toast('설문 응답을 제출했습니다.', 'success');
    } catch (submitException) {
      if (isConflictError(submitException)) {
        const latest = await refetch();
        if (!latest.isSuccess) {
          setSubmitError('변경된 설문을 불러오지 못했습니다. 다시 시도해 주세요.');
          return;
        }
        const previous = new Map(questionList.map(q => [q.srvyQstnSn, q]));
        const keep = new Set(latest.data.filter(q => {
          const before = previous.get(q.srvyQstnSn);
          return before && sameQuestion(before, q);
        }).map(q => q.srvyQstnSn));
        function unchanged<T>(answers: Record<number, T>): Record<number, T> {
          return Object.fromEntries(Object.entries(answers).filter(([id]) => keep.has(Number(id))));
        }
        setSelected(unchanged(selected));
        setWrittenAnswer(unchanged(writtenAnswer));
        // 기타 입력은 항목 번호로 보관한다 — 그대로인 문항은 항목까지 같으므로 그 문항의 항목 글만 남긴다.
        const keptArticles = new Set(latest.data.filter(q => keep.has(q.srvyQstnSn))
          .flatMap(q => (q.items ?? []).map(item => item.srvyArtclSn)));
        setEtcText(Object.fromEntries(Object.entries(etcText).filter(([id]) => keptArticles.has(Number(id)))));
        setDraftQuestions(latest.data);
        void queryClient.invalidateQueries({ queryKey: surveyKeys.detail(srvySn) });
        setSubmitError('설문이 변경되었습니다. 변경된 문항을 확인하고 다시 제출해 주세요.');
        return;
      }
      /*
       * 서버는 중복 제출·소속 위반을 사유가 담긴 메시지로 돌려준다('이미 응답한 설문입니다.' 등).
       * 일반 문구로 덮으면 사용자가 왜 막혔는지 알 수 없으므로 그대로 보여 준다.
       */
      const message = getHttpStatus(submitException) === 503
        ? `${extractErrorMessage(submitException, '지금은 설문을 제출할 수 없습니다.')} 입력한 답변은 이 화면에 남아 있습니다. 잠시 후 다시 제출해 주세요.`
        : extractErrorMessage(submitException, '응답 제출에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      setSubmitError(message);
      toast(message, 'error');
    } finally {
      submitPendingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="container mx-auto py-8 max-w-5xl space-y-6">
      <div className="flex items-center space-x-4">
        <Button variant="ghost" size="icon" aria-label="설문 목록으로" onClick={() => router.push('/survey')}>
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </Button>
        <div className="min-w-0">
          <h1 className="text-3xl font-bold tracking-tight">설문 응답</h1>
          {/* 종전에는 제목 자리에 일련번호만 있었다 — 사용자는 어떤 설문인지 번호로 알 수 없다. */}
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {isSurveyLoading ? (
              <span>설문 정보를 불러오는 중입니다.</span>
            ) : isSurveyError || !survey ? (
              <span className="text-destructive-emphasis">설문 정보를 불러오지 못했습니다.</span>
            ) : (
              <>
                <span className="font-semibold text-foreground">{survey.srvyTtl || `${srvySn}번 설문`}</span>
                {surveyStatus ? (
                  <Badge
                    variant={surveyStatus === 'active' ? 'success' : surveyStatus === 'closed' ? 'secondary' : 'outline'}
                    className="text-xs font-bold"
                  >
                    {SURVEY_STATUS_LABEL[surveyStatus]}
                  </Badge>
                ) : null}
                {survey.srvyBgngYmd || survey.srvyEndYmd ? (
                  <span className="tabular-nums">
                    {displaySurveyYmd(survey.srvyBgngYmd) || '시작일 없음'} ~ {displaySurveyYmd(survey.srvyEndYmd) || '종료일 없음'}
                  </span>
                ) : null}
              </>
            )}
          </p>
        </div>
      </div>

      <section aria-labelledby="survey-response-heading" className="space-y-4">
        <h2 id="survey-response-heading" className="text-lg font-semibold text-foreground">문항</h2>

        {availability ? (
          <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm font-medium text-foreground">
            {availability}
          </p>
        ) : null}
        {alreadyResponded && !isSubmitted ? (
          <p role="status" className="rounded-lg border border-border bg-muted/40 p-4 text-sm font-medium text-foreground">
            이미 응답한 설문입니다. 설문에는 한 번만 응답할 수 있으며, 결과 통계는 아래에서 볼 수 있습니다.
          </p>
        ) : null}

        {isLoading ? (
          <p className="text-sm text-muted-foreground">문항을 불러오는 중입니다…</p>
        ) : error ? (
          <div className="space-y-3 rounded-lg border border-border p-6">
            <p className="text-sm font-medium text-destructive-emphasis">문항을 불러오지 못했습니다.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
              다시 시도
            </Button>
          </div>
        ) : questionList.length === 0 ? (
          // 문항이 없으면 응답할 것도 없다. '제출' 버튼만 남겨 두면 눌러도 아무 일이 없다.
          <p className="rounded-lg border border-border p-6 text-sm text-muted-foreground">
            이 설문에는 아직 등록된 문항이 없습니다. 관리자가 문항을 등록하면 응답할 수 있습니다.
          </p>
        ) : (
          <ol className="space-y-6">
            {questionList.map((question, index) => {
              const items = question.items ?? [];
              const groupName = `survey-question-${question.srvyQstnSn}`;
              const chosenList = selected[question.srvyQstnSn] ?? [];
              const isMultiple = !isFreeText(question) && (question.maxChcCnt ?? 1) > 1;

              return (
                <li key={question.srvyQstnSn} className="rounded-lg border border-border p-6">
                  {/* 기간 밖·판정 불가면 입력을 잠근다 — 골라 놓고 제출에서 거부당하는 경험을 만들지 않는다. */}
                  <fieldset disabled={!maySubmit || answered || !isOpen || isSubmitting}>
                    <legend className="mb-4 text-sm font-bold text-foreground flex flex-wrap items-center gap-2">
                      <span>
                        {index + 1}. {question.qstnCn}
                      </span>
                      {isMultiple && (
                        <Badge variant="secondary" className="text-xs font-normal">
                          복수 선택 가능 (최대 {question.maxChcCnt}개)
                        </Badge>
                      )}
                    </legend>

                    {items.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {isFreeText(question)
                          ? '답변 칸이 아직 없어 응답할 수 없는 문항입니다. 설문 관리자에게 알려 주세요.'
                          : '선택 항목이 없어 응답할 수 없는 문항입니다.'}
                      </p>
                    ) : isFreeText(question) ? (
                      <div className="space-y-1.5">
                        <label htmlFor={`${groupName}-written`} className="sr-only">
                          {question.qstnCn} 답변
                        </label>
                        <Textarea
                          id={`${groupName}-written`}
                          value={writtenAnswer[question.srvyQstnSn] ?? ''}
                          onChange={(event) => {
                            setSubmitError(null);
                            setDraftQuestions(questionList);
                            setWrittenAnswer((prev) => ({ ...prev, [question.srvyQstnSn]: event.target.value }));
                          }}
                          maxLength={4000}
                          placeholder="답을 적어 주세요 (최대 4000자)"
                          className="min-h-[96px]"
                        />
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {(() => {
                          const contentCounts = new Map<string, number>();
                          for (const it of items) {
                            const key = it.artclCn?.trim();
                            if (key) contentCounts.set(key, (contentCounts.get(key) ?? 0) + 1);
                          }
                          return items.map((item, itemIndex) => {
                            const optionId = `${groupName}-${item.srvyArtclSn}`;
                            const isChecked = chosenList.includes(item.srvyArtclSn);
                            const trimmed = item.artclCn?.trim() ?? '';
                            // 이름이 같은 기존 항목은 순번 표식으로 구별한다 — '기타' 직접 입력 칸의 이름도 같은 라벨을 쓴다.
                            const optionLabel = !trimmed
                              ? `내용이 없는 항목 ${itemIndex + 1}`
                              : (contentCounts.get(trimmed) ?? 0) > 1
                                ? `${trimmed} (항목 ${itemIndex + 1})`
                                : trimmed;
                            const etcInputId = `${optionId}-etc`;

                            return (
                              <div key={item.srvyArtclSn}>
                                <div className="flex items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                                  <input
                                    id={optionId}
                                    type={isMultiple ? 'checkbox' : 'radio'}
                                    name={groupName}
                                    value={item.srvyArtclSn}
                                    aria-label={optionLabel}
                                    checked={isChecked}
                                    onChange={() => handleSelectOption(question, item.srvyArtclSn)}
                                    className="size-4"
                                  />
                                  <label htmlFor={optionId} className="cursor-pointer">
                                    {optionLabel}
                                  </label>
                                </div>
                                {isChecked && item.etcAnsYn === 'Y' && (
                                  <div className="mt-1 mb-2 space-y-1.5 pl-9">
                                    <label htmlFor={etcInputId} className="text-xs font-bold text-foreground">
                                      {optionLabel} 답변
                                    </label>
                                    <Textarea
                                      id={etcInputId}
                                      value={etcText[item.srvyArtclSn] ?? ''}
                                      onChange={(event) =>
                                        setEtcText((prev) => ({ ...prev, [item.srvyArtclSn]: event.target.value }))
                                      }
                                      maxLength={4000}
                                      placeholder="직접 입력해 주세요 (최대 4000자)"
                                      className="min-h-[80px]"
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          });
                        })()}
                      </div>
                    )}
                  </fieldset>
                </li>
              );
            })}
          </ol>
        )}

        {submitError && (
          <p role="alert" className="text-sm font-medium text-destructive-emphasis">
            {submitError}
          </p>
        )}

        {questionList.length > 0 && isOpen && answerableQuestions.length === 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            응답할 수 있는 문항이 없습니다. 설문 관리자에게 알려 주세요.
          </p>
        )}
        {answerableQuestions.length > 0 && isOpen && (
          <div className="flex items-center gap-4">
            <Button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={!canSubmit}
              aria-busy={isSubmitting || undefined}
              aria-describedby="survey-submit-hint"
            >
              {isSubmitted ? '제출 완료' : alreadyResponded ? '응답 완료' : isSubmitting ? '제출 중…' : '응답 제출'}
            </Button>
            <span id="survey-submit-hint" className="text-xs text-muted-foreground">
              {answered
                ? '이 설문에는 한 번만 응답할 수 있습니다.'
                : !maySubmit
                  // 사용자 정보를 받는 중인 순간을 거부로 단정하지 않는다.
                  ? (authLoading ? '응답 권한을 확인하는 중입니다.' : '설문 응답 권한이 없어 제출할 수 없습니다.')
                  : unansweredCount > 0
                    ? `${answerableQuestions.length}개 문항 중 ${answerableQuestions.length - unansweredCount}개 답함 — 모든 문항에 답해야 제출할 수 있습니다.`
                    : `${answerableQuestions.length}개 문항에 모두 답했습니다.`}
            </span>
          </div>
        )}
      </section>

      <section aria-labelledby="survey-stats-heading" className="space-y-4">
        <h2 id="survey-stats-heading" className="text-lg font-semibold text-foreground">결과 통계</h2>
        {/* 진행 중인 설문의 결과는 응답한 사람, 설문 전체 조회·수정 권한자, 또는 종료된 설문에서 보인다. */}
        {answered
          || canPermission(user, 'SURVEY_READ_ALL')
          || canPermission(user, 'SURVEY_UPDATE_ALL')
          || (surveyStatus !== null && !isOpen) ? (
          <SurveyStatsPanel srvySn={srvySn} />
        ) : surveyStatus !== null ? (
          <p className="rounded-lg border border-border bg-muted/40 p-4 text-sm font-medium text-foreground">
            진행 중인 설문의 결과는 응답한 뒤나 설문이 끝난 뒤에 볼 수 있습니다.
          </p>
        ) : isSurveyError ? (
          <div className="space-y-3 rounded-lg border border-border p-6">
            <p className="text-sm font-medium text-destructive-emphasis">설문 정보를 불러오지 못해 결과 통계를 보일 수 없습니다.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void refetchSurvey()}>
              설문 정보 다시 불러오기
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
