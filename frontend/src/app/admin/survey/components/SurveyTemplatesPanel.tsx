'use client';

import { useEffect, useRef, useState } from 'react';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { surveyAdminService, SurveyTemplate } from '@/services/foundation/system/SurveyAdminService';
import { PageResponse } from '@/types/foundation/system';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Plus, Trash2, LayoutTemplate, Pencil } from 'lucide-react';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import {
  surveyTemplateCreateSchema,
  surveyTemplateValidationLabels,
} from './survey-panel-form-validation';
import { surveyKeys } from '@/queries/survey-keys';
import { fetchAllPages } from '@/lib/api/fetch-all-pages';
import { isConflictError } from '@/lib/query/list-query-defaults';

/**
 * 설문 템플릿 관리 패널 — 허브의 `templates` 탭에서 렌더한다.
 *
 * <p>백엔드 CRUD 4종은 처음부터 있었고 화면만 없었다. 타입은 생성 타입을 SSOT 로 삼는다 —
 * 종전 서비스는 템플릿을 `Survey` 타입 별칭으로 선언했는데 두 DTO 는 필드가 전혀 겹치지 않는다.
 */
export default function SurveyTemplatesPanel() {
  const queryClient = useQueryClient();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다. 이 패널은 조회 권한만으로 들어올 수 있어, 종전에는
  //   추가·수정·삭제가 모두 보였고 누른 뒤에야 403 을 만났다. 표시 판정일 뿐이며 서버 인가는 그대로 집행된다(H3).
  const { user } = useAuth();
  const canCreateTemplate = canPermission(user, 'SURVEY_CREATE_ALL');
  const canUpdateTemplate = canPermission(user, 'SURVEY_UPDATE_ALL');
  const canDeleteTemplate = canPermission(user, 'SURVEY_DELETE_ALL');
  const [newType, setNewType] = useState('');
  const [newExpln, setNewExpln] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<{ sn: number; latest: SurveyTemplate | null; status: 'loaded' | 'reload_failed'; message: string } | null>(null);
  const [editing, setEditing] = useState<SurveyTemplate | null>(null);
  const [loadingTemplate, setLoadingTemplate] = useState<number | null>(null);
  const editSessionRef = useRef(0);
  const editPendingRef = useRef(false);
  const reloadingConflictRef = useRef(false);
  const [deletingTemplate, setDeletingTemplate] = useState<number | null>(null);
  const createPendingRef = useRef(false);
  const deletePendingRef = useRef(false);
  useEffect(() => () => {
    editSessionRef.current += 1;
    reloadingConflictRef.current = false;
  }, []);
  const navigate = useUnsavedChanges(() => ({
    dirty: newType !== (editing?.srvyTmpltTypeCd ?? '') || newExpln !== (editing?.srvyTmpltExpln ?? ''),
    pending: createPendingRef.current || editPendingRef.current || deletePendingRef.current,
  }));
  const validation = useManualFormValidation(surveyTemplateCreateSchema, {
    labels: surveyTemplateValidationLabels,
  });

  const { data, isPending, isError, refetch } = useQuery<PageResponse<SurveyTemplate>>({
    queryKey: surveyKeys.adminTemplatesList(),
    // 선택지는 전부여야 맞다 — 한 쪽만 읽으면 그보다 오래된 항목을 고를 수 없다. 상한 크기로 끝까지 따라간다(건수가 어긋나면 던진다).
    queryFn: async () => {
      const list = await fetchAllPages((page, size) => surveyAdminService.getTemplateList({ page, size }));
      return { list, total: list.length, page: 1, size: list.length, totalPage: 1 };
    },
  });

  const templates = data?.list ?? [];
  const invalidate = () => queryClient.invalidateQueries({ queryKey: surveyKeys.adminTemplatesRoot });
  const confirm = useConfirm();
  const onError = (e: unknown) => setError(extractErrorMessage(e, '처리에 실패했습니다.'));

  const reloadConflictTemplate = async (targetSn: number, conflictMessage?: string) => {
    if (reloadingConflictRef.current) return;
    const seq = ++editSessionRef.current;
    reloadingConflictRef.current = true;
    setLoadingTemplate(targetSn);
    setError(null);
    setConflictNotice({
      sn: targetSn,
      latest: null,
      status: 'reload_failed',
      message: conflictMessage ?? '다른 사용자가 먼저 수정했거나 삭제했습니다. 최신 버전을 불러오는 중입니다.',
    });
    try {
      const latest = await surveyAdminService.getSurveyTemplate(targetSn);
      if (editSessionRef.current !== seq) return;
      // 최신 버전과 숨김 경로만 갱신하고 사용자가 입력 중인 유형 코드·설명은 보존한다.
      setEditing({ ...latest, srvyTmpltSn: targetSn });
      setConflictNotice({
        sn: targetSn,
        latest,
        status: 'loaded',
        message: conflictMessage ?? '다른 사용자가 먼저 수정했습니다. 최신 버전을 불러왔으며 입력한 내용은 유지됩니다.',
      });
    } catch {
      if (editSessionRef.current !== seq) return;
      setConflictNotice({
        sn: targetSn,
        latest: null,
        status: 'reload_failed',
        message: conflictMessage ?? '다른 사용자가 먼저 수정했거나 삭제했습니다. 최신 버전을 다시 불러와 주세요.',
      });
    } finally {
      if (editSessionRef.current === seq) {
        reloadingConflictRef.current = false;
        setLoadingTemplate(null);
      }
    }
  };

  const create = useMutation({
    // 수정 대상도 변수로 받는다 — 클로저의 editing 은 '수정'을 누른 직후 저장하면 한 렌더 전 값(null)이라 새로 만든다.
    mutationFn: ({ payload, target }: { payload: { srvyTmpltTypeCd: string; srvyTmpltExpln: string }; target: SurveyTemplate | null }) =>
      target?.srvyTmpltSn
        ? surveyAdminService.updateTemplate(target.srvyTmpltSn, {
          ...payload,
          /*
            화면에 입력칸이 없는 이미지 경로를 상세에서 읽어 되돌려 싣는다 — 전체 치환이라
            빠뜨리면 지워진다.

            ⚠ null 이면 **보내지 않는다.** 생성 계약이 이 필드를 요청에서 `.optional()`(null
            거부), 응답에서 `.optional().nullable()` 로 선언하기 때문이다(방향
            비대칭 — omit-nulls.ts). 등록 폼은 유형 코드·설명 2개만 보내고 서버
            `insertTmplat` 이 경로를 dto 값 그대로(=null) 저장하므로, **이 화면으로 만든
            템플릿은 전부 null 이다** — 걸러 내지 않으면 그 템플릿은 수정이 영영 막힌다.
            차단은 `parseGeneratedOperationRequest` 안이라 서버 로그에 흔적이 없다.
          */
          srvyTmpltPathNm: target.srvyTmpltPathNm ?? undefined,
          ...(target.version != null ? { version: target.version } : {}),
        })
        : surveyAdminService.createTemplate(payload),
    onSuccess: () => {
      editSessionRef.current += 1;
      reloadingConflictRef.current = false;
      setNewType('');
      setNewExpln('');
      setEditing(null);
      setConflictNotice(null);
      setError(null);
      validation.setFormErrors({}, false);
      invalidate();
    },
    onError: (mutationError: unknown, variables) => {
      if (isConflictError(mutationError)) {
        void invalidate();
        const targetSn = variables.target?.srvyTmpltSn;
        if (targetSn != null) {
          void reloadConflictTemplate(
            targetSn,
            extractErrorMessage(mutationError, '다른 사용자가 먼저 수정했거나 삭제했습니다. 최신 버전을 확인해 주세요.'),
          );
          return;
        }
      }
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else onError(mutationError);
    },
    onSettled: () => {
      createPendingRef.current = false;
    },
  });

  const remove = useMutation({
    mutationFn: (target: { srvyTmpltSn: number; version: number }) => surveyAdminService.deleteTemplate(target.srvyTmpltSn, target.version),
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: (mutationError: unknown) => {
      if (isConflictError(mutationError)) void invalidate();
      setError(extractErrorMessage(mutationError, '처리에 실패했습니다.'));
    },
    onSettled: () => {
      deletePendingRef.current = false;
      setDeletingTemplate(null);
    },
  });

  /*
   * [2026-10-01] 삭제 전에 확인한다. 종전에는 휴지통 한 번 클릭으로 곧바로 요청이 나가, 쓰이지 않는 템플릿이
   * 되돌릴 수 없이 사라졌다(쓰이는 템플릿은 서버가 건수를 밝혀 거부한다).
   * 잠금은 확인 대화보다 먼저 건다 — 확인이 떠 있는 동안 같은 tick 의 두 번째 클릭이 또 확인을 띄우지 않는다.
   */
  const beginDelete = async (srvyTmpltSn: number, version: number | undefined, label: string) => {
    if (deletePendingRef.current || editPendingRef.current || createPendingRef.current) return;
    if (typeof version !== 'number') {
      setError('템플릿 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.');
      return;
    }
    deletePendingRef.current = true;
    const approved = await confirm({
      title: '설문 템플릿 삭제',
      message: `「${label}」 템플릿을 삭제합니다. 삭제한 템플릿은 되돌릴 수 없습니다. 이 템플릿으로 만든 설문이 있으면 삭제되지 않습니다.`,
      confirmText: '삭제',
      variant: 'destructive',
    }).catch(() => false);
    if (!approved) {
      deletePendingRef.current = false;
      return;
    }
    setDeletingTemplate(srvyTmpltSn);
    setError(null);
    remove.mutate({ srvyTmpltSn, version });
  };

  const beginEdit = async (srvyTmpltSn: number) => {
    if (editPendingRef.current || createPendingRef.current || deletePendingRef.current) return;
    const seq = ++editSessionRef.current;
    reloadingConflictRef.current = false;
    editPendingRef.current = true;
    setLoadingTemplate(srvyTmpltSn);
    setError(null);
    try {
      const detail = await surveyAdminService.getSurveyTemplate(srvyTmpltSn);
      if (editSessionRef.current !== seq) return;
      setEditing({ ...detail, srvyTmpltSn });
      setConflictNotice(null);
      setNewType(detail.srvyTmpltTypeCd ?? '');
      setNewExpln(detail.srvyTmpltExpln ?? '');
      validation.setFormErrors({}, false);
    } catch (loadError) {
      if (editSessionRef.current !== seq) return;
      setError(extractErrorMessage(loadError, '템플릿 상세 조회에 실패했습니다. 다시 시도해 주세요.'));
    } finally {
      editPendingRef.current = false;
      if (editSessionRef.current === seq) setLoadingTemplate(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* 추가와 수정이 이 폼 하나를 같이 쓴다 — 추가 권한이 없으면 수정 중일 때만 폼을 둔다. */}
      {(canCreateTemplate || editing) && (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (createPendingRef.current || editPendingRef.current || deletePendingRef.current || conflictNotice?.status === 'reload_failed') return;
          const validated = validation.validate({
            srvyTmpltTypeCd: newType,
            srvyTmpltExpln: newExpln,
          });
          if (!validated) return;
          setError(null);
          createPendingRef.current = true;
          create.mutate({ payload: validated, target: editing });
        }}
        noValidate
        className="space-y-2"
      >
        <FormErrorSummary
          errors={validation.errors}
          labels={surveyTemplateValidationLabels}
          onNavigate={validation.focusError}
        />
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="space-y-1 sm:max-w-[180px] w-full">
            <Input
              {...validation.fieldProps('srvyTmpltTypeCd')}
              value={newType}
              disabled={loadingTemplate !== null || create.isPending}
              onChange={(e) => {
                validation.clearError('srvyTmpltTypeCd');
                setNewType(e.target.value);
              }}
              placeholder="유형 코드"
              aria-label="템플릿 유형 코드"
              maxLength={12}
              required
            />
            {validation.errors.srvyTmpltTypeCd ? (
              <p {...validation.messageProps('srvyTmpltTypeCd')} className="text-xs font-bold text-destructive-emphasis" />
            ) : null}
          </div>
          <div className="space-y-1 flex-1">
            <Input
              {...validation.fieldProps('srvyTmpltExpln')}
              value={newExpln}
              disabled={loadingTemplate !== null || create.isPending}
              onChange={(e) => {
                validation.clearError('srvyTmpltExpln');
                setNewExpln(e.target.value);
              }}
              placeholder="설명"
              aria-label="템플릿 설명"
              maxLength={4000}
            />
            {validation.errors.srvyTmpltExpln ? (
              <p {...validation.messageProps('srvyTmpltExpln')} className="text-xs font-bold text-destructive-emphasis" />
            ) : null}
          </div>
          <Button type="submit" disabled={create.isPending || loadingTemplate !== null || deletingTemplate !== null || conflictNotice?.status === 'reload_failed'} className="shrink-0">
            {editing ? <Pencil className="h-4 w-4 mr-1" aria-hidden="true" /> : <Plus className="h-4 w-4 mr-1" aria-hidden="true" />}
            {editing ? '템플릿 수정 저장' : '템플릿 추가'}
          </Button>
          {editing && (
            <Button type="button" variant="outline" disabled={create.isPending || loadingTemplate !== null}
              onClick={() => {
                editSessionRef.current += 1;
                reloadingConflictRef.current = false;
                setLoadingTemplate(null);
                setConflictNotice(null);
                setEditing(null); setNewType(''); setNewExpln('');
                validation.setFormErrors({}, false);
              }}>
              수정 취소
            </Button>
          )}
        </div>
      </form>
      )}

      {conflictNotice && (
        <div role="alert" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
          <p className="font-medium text-destructive-emphasis">{conflictNotice.message}</p>
          {conflictNotice.latest ? (
            <>
              <div className="rounded border border-border bg-card p-2 text-xs text-muted-foreground space-y-1">
                <p className="font-semibold text-foreground">최신 유형 코드: {conflictNotice.latest.srvyTmpltTypeCd || '-'}</p>
                <p className="whitespace-pre-wrap">{conflictNotice.latest.srvyTmpltExpln || '(설명 없음)'}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={create.isPending || loadingTemplate !== null}
                onClick={() => {
                  const latest = conflictNotice.latest;
                  if (!latest) return;
                  setNewType(latest.srvyTmpltTypeCd ?? '');
                  setNewExpln(latest.srvyTmpltExpln ?? '');
                  setConflictNotice(null);
                  validation.setFormErrors({}, false);
                }}
              >
                최신 내용 불러오기
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={create.isPending || loadingTemplate !== null}
              onClick={() => { void reloadConflictTemplate(conflictNotice.sn); }}
            >
              최신 버전 다시 불러오기
            </Button>
          )}
        </div>
      )}

      {error &&<p role="alert" className="text-sm text-destructive-emphasis">{error}</p>}

      {isPending ? (
        <div role="status" className="flex justify-center py-16">
          <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-primary" />
          <span className="sr-only">템플릿 목록을 불러오는 중입니다.</span>
        </div>
      ) : isError ? (
        // 조회 실패를 '템플릿 없음'으로 말하지 않는다 — 전량 조회는 건수가 어긋나거나 상한을 넘으면 실패로 끝난다.
        <div role="alert" className="p-16 text-center bg-card rounded-lg border-2 border-dashed space-y-3">
          <p className="text-muted-foreground">템플릿 목록을 불러오지 못했습니다.</p>
          <Button type="button" variant="outline" onClick={() => void refetch()}>다시 시도</Button>
        </div>
      ) : templates.length === 0 ? (
        <div className="p-16 text-center bg-card rounded-lg border-2 border-dashed">
          <LayoutTemplate size={36} className="mx-auto text-muted-foreground/30 mb-3" aria-hidden="true" />
          <p className="text-muted-foreground">등록된 템플릿이 없습니다.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {templates.map((t) => (
            <li
              key={t.srvyTmpltSn}
              className="flex items-center gap-3 p-3 border rounded-lg bg-card"
            >
              <code className="px-2 py-0.5 bg-muted rounded text-xs font-mono shrink-0">
                {t.srvyTmpltTypeCd || '-'}
              </code>
              <span className="flex-1 min-w-0 text-sm break-words">{t.srvyTmpltExpln || '(설명 없음)'}</span>
              <span className="text-xs text-muted-foreground font-mono tabular-nums shrink-0">
                {t.crtDt ? t.crtDt.substring(0, 10) : ''}
              </span>
              {canUpdateTemplate && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={`${t.srvyTmpltExpln || t.srvyTmpltSn} 템플릿 수정`}
                aria-busy={loadingTemplate === t.srvyTmpltSn}
                disabled={loadingTemplate !== null || create.isPending || deletingTemplate !== null}
                onClick={() => { if (t.srvyTmpltSn && (editing?.srvyTmpltSn !== t.srvyTmpltSn || conflictNotice?.sn === t.srvyTmpltSn)) void navigate(() => { void beginEdit(t.srvyTmpltSn!); }); }}
              >
                {loadingTemplate === t.srvyTmpltSn
                  ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  : <Pencil className="h-4 w-4" aria-hidden="true" />}
              </Button>
              )}
              {canDeleteTemplate && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={deletingTemplate === t.srvyTmpltSn
                  ? `${t.srvyTmpltExpln || t.srvyTmpltSn} 템플릿 삭제 중`
                  : `${t.srvyTmpltExpln || t.srvyTmpltSn} 템플릿 삭제`}
                aria-busy={deletingTemplate === t.srvyTmpltSn}
                disabled={deletingTemplate !== null || loadingTemplate !== null || create.isPending || editing?.srvyTmpltSn === t.srvyTmpltSn}
                className="text-destructive-emphasis hover:bg-destructive/10 shrink-0"
                onClick={() => { if (t.srvyTmpltSn) void beginDelete(t.srvyTmpltSn, t.version, String(t.srvyTmpltExpln || t.srvyTmpltSn)); }}
              >
                {deletingTemplate === t.srvyTmpltSn
                  ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  : <Trash2 className="h-4 w-4" aria-hidden="true" />}
              </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
