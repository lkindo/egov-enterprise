'use client';

import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { satisfactionService, Satisfaction } from '@/services/business/board/SatisfactionService';
import { PagePagination } from '@/components/common/PagePagination';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { Button } from '@/components/ui/button';
import { Trash2, Loader2, Pencil } from 'lucide-react';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useAuthorizedConfirm } from '@/hooks/use-authorized-confirm';
import {
  satisfactionCreateSchema,
  satisfactionValidationLabels,
} from './satisfaction-form-validation';
import { Stars } from './Stars';
import { SatisfactionEditForm } from './SatisfactionEditForm';
import { failureMessage } from '@/lib/safe-error-log';


/**
 * 화면은 동작별 기본 권한과 게시판 설정을 확인한다. 평가자는 비공개이므로 일반 수정·삭제의
 * 소유자 또는 대행 권한 판정은 서버의 assertCanModify 에 맡긴다.
 * @param acceptsNewRatings 게시판이 새 평가를 받는지 나타낸다. 기존 평가와 평균은 항상 보인다.
 */
export default function SatisfactionSection({ bbsId, pstSn, acceptsNewRatings = true, boardInUse = true }: { bbsId: string; pstSn: number; acceptsNewRatings?: boolean; boardInUse?: boolean }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canCreate = boardInUse && acceptsNewRatings && canPermission(user, 'SATISFY_CREATE');
  const canUpdate = boardInUse && canPermission(user, 'SATISFY_UPDATE');
  // 작성자 정보가 없는 평가도 삭제할 수 있는 운영 경로는 일반 삭제와 독립적이다.
  const canModerate = boardInUse && canPermission(user, 'SATISFY_MODERATE');
  const canDelete = canModerate || (boardInUse && canPermission(user, 'SATISFY_DELETE'));
  const moderateConfirm = useAuthorizedConfirm(user, canModerate, `${bbsId}:${pstSn}`);
  const deleteConfirm = useAuthorizedConfirm(user, canDelete && !canModerate, `${bbsId}:${pstSn}`);
  const [score, setScore] = useState(0);
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const createPendingRef = useRef(false);
  const deletePendingRef = useRef(false);
  const [deletingSatisfactionId, setDeletingSatisfactionId] = useState<number | null>(null);
  const scoreGroupRef = useRef<HTMLDivElement>(null);
  const validation = useManualFormValidation(satisfactionCreateSchema, {
    labels: satisfactionValidationLabels,
    focusTargets: { dgstfnScr: () => scoreGroupRef.current },
  });

  // 편집 대상만 부모가 갖는다 — 값·검증·서버 오류 표시는 SatisfactionEditForm 이 소유한다.
  const [selectedEditId, setEditingId] = useState<number | null>(null);
  const editingId = canUpdate ? selectedEditId : null;
  const editPendingRef = useRef(false);

  const [page, setPage] = useState(1);
  const listKey = ['satisfactions', bbsId, pstSn];
  const keyForPage = (value: number) => [...listKey, value];
  const changePage = (value: number) => {
    setEditingId(null);
    setPage(value);
  };

  // 게시글 상세의 보조 구획이다 — 첫 5xx 도 오류 경계로 올리지 않고 아래 인라인 실패 안내가 말한다.
  const listQuery = useQuery({
    queryKey: keyForPage(page),
    queryFn: () => satisfactionService.list(bbsId, pstSn, page),
    throwOnError: false,
  });
  const { data, isError, refetch } = listQuery;
  const correctingPage = useQueryPageClamp({
    query: listQuery, page, size: data?.size ?? 10, keyForPage, onPageChange: changePage,
  });
  const list = data?.list ?? [];
  // 한 번도 읽지 못한 목록은 '없음'이 아니다 — 빈 목록 문구와 0명으로 그리면 실패가 평가 없음으로 읽힌다.
  const listUnavailable = isError && data === undefined;
  // 대기는 isLoading 이 아니라 '값 없음'으로 가른다 — 오프라인으로 멈춘 조회는 isLoading 이 거짓이라 빈 목록으로 보인다.
  const listPending = correctingPage || (data === undefined && !isError);

  // 평균을 읽지 못하면 머리글이 비고(전역 안내가 실패를 알린다) 목록은 그대로 쓴다.
  const { data: avg } = useQuery({
    queryKey: ['satisfaction-average', bbsId, pstSn],
    queryFn: () => satisfactionService.average(bbsId, pstSn),
    throwOnError: false,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: listKey });
    queryClient.invalidateQueries({ queryKey: ['satisfaction-average', bbsId, pstSn] });
  };

  const createMutation = useMutation({
    mutationFn: (payload: { dgstfnScr: number; dgstfnCn: string; useYn: string }) =>
      satisfactionService.create(bbsId, pstSn, payload as Satisfaction),
    onSuccess: () => {
      changePage(1);
      setScore(0);
      setContent('');
      setError(null);
      validation.setFormErrors({}, false);
      invalidate();
    },
    onError: (mutationError: unknown) => {
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else setError(extractErrorMessage(mutationError, '등록에 실패했습니다.'));
    },
    onSettled: () => {
      createPendingRef.current = false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (dgstfnSn: number) => (canModerate
      ? satisfactionService.moderate(bbsId, pstSn, dgstfnSn)
      : satisfactionService.remove(bbsId, pstSn, dgstfnSn)),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    // 서버가 소유자·권한 판정에 실패하면 403 이다. 그 사실을 그대로 알린다.
    onError: (e) => setError(failureMessage(e, '삭제 권한이 없습니다.')),
    onSettled: () => {
      deletePendingRef.current = false;
      setDeletingSatisfactionId(null);
    },
  });

  const startEdit = (item: Satisfaction) => {
    if (!canUpdate || editPendingRef.current || deletePendingRef.current) return;
    setEditingId(item.dgstfnSn ?? null);
    setError(null);
  };

  const cancelEdit = () => {
    if (editPendingRef.current) return;
    setEditingId(null);
  };

  /** 실패는 그대로 올려보낸다 — 자식 폼이 필드 오류·안내로 처리하고 편집 값을 지킨다. */
  const saveEdit = async (dgstfnSn: number, body: Satisfaction) => {
    if (!canUpdate || editPendingRef.current) return;
    editPendingRef.current = true;
    try {
      await satisfactionService.update(bbsId, pstSn, dgstfnSn, body);
      setEditingId(null);
      setError(null);
      invalidate();
    } finally {
      editPendingRef.current = false;
    }
  };

  const handleDelete = async (dgstfnSn: number, authorName: string) => {
    if (!canDelete || deletePendingRef.current) return;
    deletePendingRef.current = true;
    setDeletingSatisfactionId(dgstfnSn);
    setError(null);
    try {
      // 대리 삭제·일반 삭제 모두 되돌릴 수 없으므로 확인을 받는다.
      const ok = canModerate
        ? await moderateConfirm({
            title: '만족도 삭제',
            message: `${authorName} 님의 만족도를 삭제합니다. 되돌릴 수 없습니다.`,
            variant: 'destructive',
            confirmText: '삭제',
          })
        : await deleteConfirm({
            title: '만족도 삭제',
            message: '이 만족도 평가를 삭제합니다. 되돌릴 수 없습니다.',
            variant: 'destructive',
            confirmText: '삭제',
          });
      if (!ok) {
        deletePendingRef.current = false;
        setDeletingSatisfactionId(null);
        return;
      }
      deleteMutation.mutate(dgstfnSn);
    } catch (mutationError) {
      deletePendingRef.current = false;
      setDeletingSatisfactionId(null);
      setError(failureMessage(mutationError, '삭제 권한이 없습니다.'));
    }
  };

  // ⚠ `?? 0` 으로 뭉개지 않는다 — 서버는 평가가 하나도 없으면 average 를 싣지 않는다.
  //   0 으로 바꾸면 "아무도 평가하지 않음" 과 "모두 최하점" 이 화면에서 같아진다.
  // ⚠ `== null` 이다(`=== undefined` 아님). 생성 타입은 average 를 optional 로 선언하지만
  //   서버 설정에 따라 null 이 실려 올 수 있고, 그때 `=== undefined` 는 놓쳐 toFixed 에서 터진다
  //   (2026-08-29 CI e2e 실측). 선언과 전송이 어긋날 수 있는 경계에서는 둘 다 받는다.
  const hasAverage = avg?.average != null;
  const average = avg?.average;
  // 읽지 못한 평균은 '평가 없음'이 아니다 — 평균을 읽은 뒤에만 없다고 말한다.
  const averageKnown = avg !== undefined;

  return (
    <section className="mt-10 border-t pt-8" aria-label="게시글 만족도">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-bold tracking-tight">만족도</h3>
        <div className="flex items-center gap-2">
          {!averageKnown ? null : !hasAverage ? (
            <span className="text-sm text-muted-foreground">아직 평가가 없습니다</span>
          ) : (
            <>
              <Stars score={Math.round(average!)} decorative />
              <span className="text-sm font-bold text-foreground tabular-nums">
                {average!.toFixed(1)}
              </span>
              {data !== undefined ? <span className="text-xs text-muted-foreground">({data.total.toLocaleString('ko-KR')}명)</span> : null}
            </>
          )}
        </div>
      </div>

      {!canCreate ? (
        <p role="note" className="text-[length:var(--font-size-body)] text-muted-foreground">
          {!boardInUse || !acceptsNewRatings ? '이 게시판은 새 만족도 평가를 받지 않습니다.' : '만족도를 등록할 권한이 없습니다.'}
        </p>
      ) : (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!canCreate || createPendingRef.current) return;
          const validated = validation.validate({
            dgstfnScr: score,
            dgstfnCn: content,
            useYn: 'Y',
          });
          if (!validated) return;
          setError(null);
          createPendingRef.current = true;
          createMutation.mutate(validated);
        }}
        noValidate
        className="mb-6 p-4 bg-card border rounded-lg space-y-3"
      >
        <FormErrorSummary
          errors={validation.errors}
          labels={satisfactionValidationLabels}
          onNavigate={validation.focusError}
        />
        <div className="flex items-center gap-3">
          <span id="satisfaction-score-label" className="text-sm font-medium shrink-0">별점</span>
          <div
            ref={scoreGroupRef}
            role="radiogroup"
            aria-labelledby="satisfaction-score-label"
            aria-required="true"
            aria-invalid={validation.errors.dgstfnScr ? 'true' : undefined}
            aria-describedby={validation.errors.dgstfnScr ? 'dgstfnScr-error' : undefined}
            aria-errormessage={validation.errors.dgstfnScr ? 'dgstfnScr-error' : undefined}
            tabIndex={-1}
          >
            <Stars
              score={score}
              onSelect={(nextScore) => {
                validation.clearError('dgstfnScr');
                setScore(nextScore);
              }}
              size={20}
            />
          </div>
        </div>
        {validation.errors.dgstfnScr ? (
          <p {...validation.messageProps('dgstfnScr')} className="text-xs font-bold text-destructive-emphasis" />
        ) : null}
        {/* placeholder 는 라벨이 아니다 — 입력 중에 사라지고 스크린리더가 라벨로 읽지 않는다. */}
        <textarea
          {...validation.fieldProps('dgstfnCn')}
          aria-label="만족도 의견"
          value={content}
          onChange={(e) => {
            validation.clearError('dgstfnCn');
            setContent(e.target.value);
          }}
          placeholder="의견을 남겨 주세요 (선택)"
          rows={2}
          maxLength={4000}
          className="w-full text-sm border border-input rounded-md p-2 bg-background resize-none aria-invalid:border-destructive-emphasis"
        />
        {validation.errors.dgstfnCn ? (
          <p {...validation.messageProps('dgstfnCn')} className="text-xs font-bold text-destructive-emphasis" />
        ) : null}
        <div className="flex justify-end">
          {/*
            라벨을 '만족도 등록' 으로 한정한다. 이 위젯은 게시글 상세(BoardDetailClient)에서
            댓글 섹션과 **나란히** 놓이므로, 제출 버튼 이름이 겹치면 사용자도 접근성 트리도
            어느 폼의 버튼인지 구분할 수 없다.

            ⚠ 단, **이 개명만으로는 E2E 파손이 해결되지 않았다.**
            22-deep-security-guard 의 셀렉터가 `/Commit Response|등록/i` 로 **앵커 없는 부분
            일치**여서 '만족도 등록' 도 그대로 걸렸다(2026-08-06 CI 실측 — 개명 후에도 동일한
            strict mode violation). 실제 수정은 그 테스트의 셀렉터에서 이 버튼을 맞춘 적조차
            없는 '등록' 대안을 제거한 것이다. 이 라벨 변경은 UI 명료성 목적으로 남긴다.
          */}
          <Button type="submit" size="sm" disabled={createMutation.isPending} aria-busy={createMutation.isPending || undefined}>
            {createMutation.isPending ? '만족도 등록 중…' : '만족도 등록'}
          </Button>
        </div>
      </form>
      )}
      {/* 등록 실패와 삭제 실패를 함께 알린다 — 새 평가를 받지 않아 폼이 없을 때도 삭제 실패가 보이게 폼 밖에 둔다. */}
      {error && <p role="alert" className="mb-4 text-sm text-destructive-emphasis">{error}</p>}

      {listPending ? (
        <div role="status" className="flex justify-center py-8">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
          <span className="sr-only">만족도를 불러오는 중입니다.</span>
        </div>
      ) : listUnavailable ? (
        <div role="alert" className="flex flex-col items-center gap-3 py-8 text-sm text-destructive-emphasis">
          <p>만족도 목록을 불러오지 못했습니다.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => { void refetch(); }}>다시 시도</Button>
        </div>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-8">
          아직 등록된 만족도가 없습니다.
        </p>
      ) : (
        <ul className="space-y-3">
          {list.map((item) => (
            <li key={item.dgstfnSn} className="flex items-start gap-3 p-3 border rounded-lg bg-card">
              {editingId === item.dgstfnSn ? (
                <SatisfactionEditForm
                  item={item}
                  isPending={deletingSatisfactionId !== null}
                  onCancel={cancelEdit}
                  onSubmit={(body) => saveEdit(item.dgstfnSn!, body)}
                />
              ) : (
                <>
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <Stars score={item.dgstfnScr ?? 0} size={14} />
                      <span className="text-xs font-bold text-foreground">평가자 비공개</span>
                      <span className="text-xs text-muted-foreground font-mono tabular-nums">
                        {item.crtDt ? item.crtDt.substring(0, 10) : ''}
                      </span>
                    </div>
                    {item.dgstfnCn && (
                      <p className="text-sm text-muted-foreground break-words">{item.dgstfnCn}</p>
                    )}
                  </div>
                  {canUpdate && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="비공개 평가자의 만족도 수정"
                      className="shrink-0"
                      disabled={deletingSatisfactionId !== null || editingId !== null}
                      onClick={() => startEdit(item)}
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`비공개 평가자의 만족도 ${deletingSatisfactionId === item.dgstfnSn ? '삭제 중…' : '삭제'}`}
                      aria-busy={deletingSatisfactionId === item.dgstfnSn || undefined}
                      className="text-destructive-emphasis hover:bg-destructive/10 shrink-0"
                      disabled={deletingSatisfactionId !== null || editingId !== null}
                      onClick={() => item.dgstfnSn && handleDelete(item.dgstfnSn, '비공개 평가자')}
                    >
                      {deletingSatisfactionId === item.dgstfnSn
                        ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                    </Button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && !correctingPage && editingId === null && (
        <PagePagination total={data.total} page={data.page} size={data.size} onPageChange={changePage} />
      )}
    </section>
  );
}
