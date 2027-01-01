'use client';

import { useLayoutEffect, useOptimistic, useRef, useState, useTransition, type FormEvent } from 'react';
import { MessageSquare, User, Clock, Trash2, Edit2, Send, X, Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { CommentVO } from '@/types/business/comment';
import { commentService } from '@/services/business/comment/commentService';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { createComment, deleteComment, updateComment } from '@/app/actions/commentActions';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import {
  commentCreateFormSchema,
  commentCreateValidationLabels,
  commentEditFormSchema,
  commentEditValidationLabels,
  mapCommentEditFieldErrors,
} from './comment-form-validation';

interface CommentSectionProps {
  pstSn: number;
  bbsId: string;
  initialComments: CommentVO[];
  /** 서버가 센 전체 댓글 수. 상세 화면은 첫 100개만 받으므로 불러온 수와 다를 수 있다. */
  totalComments?: number;
  /**
   * 게시판이 새 댓글을 받는가(게시판 설정 ansYn). 거짓이면 입력란 대신 사유를 보인다.
   * 이미 달린 댓글은 그대로 보이고 작성자가 고치거나 지울 수 있다(서버도 새 댓글만 막는다).
   */
  acceptsNewComments?: boolean;
  /**
   * 게시판이 사용 중인가(ADR-0040 결정 1 — 게시판 메타의 inUse). 거짓이면 운영자가 열람만 하는 상태다 — 서버가 댓글 등록·수정·삭제를
   * 모두 거부하므로 입력란과 수정·삭제 단추를 감추고 사유를 보인다. 모르면(메타 조회 전) 참으로 두고 판정은 서버가 한다.
   */
  boardInUse?: boolean;
  /**
   * 댓글을 읽지 못한 사유. 있으면 `initialComments` 는 실제 목록이 아니므로 '댓글 0개'·빈 목록 문구 대신 사유를 보이고,
   * 결과를 목록에 비출 수 없는 등록 폼도 내지 않는다.
   */
  unavailable?: 'forbidden' | 'error';
}

type CommentView = CommentVO & { isOptimistic?: boolean };
type OptimisticCommentAction =
  | { type: 'add'; payload: CommentView }
  | { type: 'delete'; payload: number }
  | { type: 'update'; payload: Pick<CommentVO, 'ansSn' | 'ansCn'> };

import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

const PAGE_SIZE = 100;

export default function CommentScope(props: CommentSectionProps) {
  const { user } = useAuth();
  const scope = [props.bbsId, props.pstSn, props.unavailable, user?.esntlId, user?.authorizationVersion];
  return <CommentSection key={JSON.stringify(scope)} {...props} />;
}

function CommentSection({ pstSn, bbsId, initialComments, totalComments, acceptsNewComments = true, boardInUse = true, unavailable }: CommentSectionProps) {
  const [, startTransition] = useTransition();
  const { toast } = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();

  const canCreateComment = boardInUse && acceptsNewComments && canPermission(user, 'COMMENT_CREATE');

  // 응답에 로그인 ID를 싣지 않는다. 서버 판정과 현재 기능권한을 모두 충족해야 버튼을 보인다.
  const canManageComment = (comment: CommentView, action: 'UPDATE' | 'DELETE') =>
    action === 'UPDATE'
      ? canPermission(user, 'COMMENT_UPDATE') && comment.editable === true
      : canPermission(user, 'COMMENT_DELETE') && comment.deletable === true;
  
  // 첫 쪽은 서버가 갱신한다. 앞 댓글을 지워 첫 쪽으로 당겨진 행은 서버 본문과 권한을 우선한다.
  const [extra, setExtra] = useState<CommentVO[]>([]);
  // 방금 등록한 댓글은 연속 페이지(extra)와 분리해 둔다. extra에 섞으면 이어 읽기 커서가 중간 쪽을 건너뛴다.
  const [recentCreated, setRecentCreated] = useState<CommentVO[]>([]);
  // 등록 직후 서버 totalComments가 아직 늘기 전에는 recentCreated를 중복 차감하지 않는다.
  const [awaitingTotalBump, setAwaitingTotalBump] = useState(0);
  const [prevTotal, setPrevTotal] = useState(totalComments);
  const [prevInitial, setPrevInitial] = useState(initialComments);
  const [finishedAtTotal, setFinishedAtTotal] = useState<number | undefined | null>(null);
  const [reading, setReading] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const readingRef = useRef(false);
  // 첫 쪽에 전체가 다시 들어오면 이어 읽기 상태만 버리고 작성 중인 초안은 보존한다.
  // recentCreated는 revalidatePath 전 깜빡임을 막기 위해 loadedIds 가지치기로 정리한다.
  const count = initialComments.length;
  const complete = count < PAGE_SIZE && (totalComments ?? count) <= count;
  if (complete && (extra.length > 0 || finishedAtTotal !== null || readFailed)) {
    setExtra([]);
    setFinishedAtTotal(null);
    setReadFailed(false);
  }
  const firstEnd = initialComments.at(-1)?.ansSn ?? 0;
  const readVersion = useRef(0);
  useLayoutEffect(() => {
    // 첫 쪽의 경계가 바뀌거나 화면을 나가면 이전 커서로 시작한 조회를 버린다.
    const nextVersion = readVersion.current + 1;
    return () => { readVersion.current = nextVersion; };
  }, [firstEnd, totalComments, complete]);
  const loaded = [...initialComments, ...extra.filter(row => row.ansSn > firstEnd)];
  const loadedIds = new Set(loaded.map(row => row.ansSn));
  const initialChanged = initialComments !== prevInitial;
  const visibleRecent = initialChanged && complete
    ? []
    : recentCreated.filter(row => !loadedIds.has(row.ansSn));
  if (visibleRecent.length !== recentCreated.length) {
    setRecentCreated(visibleRecent);
  }
  const totalChanged = totalComments !== prevTotal;
  let nextAwaiting = awaitingTotalBump;
  if (totalChanged) {
    if (typeof totalComments === 'number' && typeof prevTotal === 'number' && totalComments > prevTotal && nextAwaiting > 0) {
      nextAwaiting = Math.max(0, nextAwaiting - (totalComments - prevTotal));
    }
    setPrevTotal(totalComments);
  }
  if (initialChanged) {
    // 새 서버 렌더가 도착했으면 방금 등록한 댓글은 이미 서버 totalComments에 반영되어 있다.
    nextAwaiting = 0;
    setPrevInitial(initialComments);
  }
  nextAwaiting = Math.min(nextAwaiting, visibleRecent.length);
  if (nextAwaiting !== awaitingTotalBump) {
    setAwaitingTotalBump(nextAwaiting);
  }
  const countedRecent = Math.max(0, visibleRecent.length - nextAwaiting);
  const serverTotalWithoutCountedRecent = typeof totalComments === 'number'
    ? Math.max(0, totalComments - countedRecent)
    : undefined;
  if (typeof finishedAtTotal === 'number' && typeof totalComments === 'number') {
    if (totalChanged && totalComments > loaded.length + visibleRecent.length) {
      setFinishedAtTotal(null);
    } else if (serverTotalWithoutCountedRecent !== undefined && serverTotalWithoutCountedRecent < finishedAtTotal) {
      setFinishedAtTotal(serverTotalWithoutCountedRecent);
    }
  }
  const displayed = [...loaded, ...visibleRecent];
  const endReached = finishedAtTotal === undefined
    ? totalComments === undefined
    : finishedAtTotal !== null &&
      (totalComments === undefined || totalComments <= finishedAtTotal + countedRecent);
  const cursor = loaded.at(-1)?.ansSn;
  const remaining = Math.max(0, (totalComments ?? 0) - displayed.length);
  const canReadMore = !unavailable && !endReached && cursor != null &&
    (remaining > 0 || initialComments.length === PAGE_SIZE || extra.length > 0);

  const [optimisticComments, addOptimisticComment] = useOptimistic<CommentView[], OptimisticCommentAction>(
    displayed,
    (state, action) => {
      switch (action.type) {
        // 서버는 댓글을 등록순으로 준다. 새 댓글을 맨 앞에 두면 새로고침 뒤 맨 뒤로 튄다.
        case 'add':
          return [...state, action.payload];
        case 'delete':
          return state.filter(c => c.ansSn !== action.payload);
        case 'update':
          return state.map(c => c.ansSn === action.payload.ansSn ? { ...c, ansCn: action.payload.ansCn } : c);
        default:
          return state;
      }
    }
  );

  const [ansCn, setAnsCn] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editCn, setEditCn] = useState('');
  const [createPending, setCreatePending] = useState(false);
  const [editPendingId, setEditPendingId] = useState<number | null>(null);
  const [deletePendingId, setDeletePendingId] = useState<number | null>(null);
  const createPendingRef = useRef(false);
  const editPendingRef = useRef(false);
  const deletePendingRef = useRef(false);
  const createInputRef = useRef<HTMLTextAreaElement>(null);
  const editInputRef = useRef<HTMLTextAreaElement>(null);
  const createValidation = useManualFormValidation(commentCreateFormSchema, {
    labels: commentCreateValidationLabels,
    focusTargets: { ansCn: () => createInputRef.current },
  });
  const editValidation = useManualFormValidation(commentEditFormSchema, {
    labels: commentEditValidationLabels,
    focusTargets: { editCn: () => editInputRef.current },
  });
  const hasWritePending = reading || createPending || editPendingId !== null || deletePendingId !== null;
  const commentCount = optimisticComments.length + (endReached ? 0 : remaining);

  const canRefresh = !unavailable && loaded.length > count;
  const editingVisible = editingId !== null && optimisticComments.some(
    row => row.ansSn === editingId && canManageComment(row, 'UPDATE'),
  );
  const readMore = async (refresh = false) => {
    if (!(refresh ? canRefresh && !editingVisible : canReadMore) || cursor == null || readingRef.current || deletePendingRef.current ||
        editPendingRef.current || createPendingRef.current) return;
    const version = readVersion.current;
    // 읽기를 시작한 뒤 새로 등록된 댓글은 이번 응답에 없을 수 있으므로 시작 시점 ID만 정리한다.
    const knownRecentIds = new Set(recentCreated.map(row => row.ansSn));
    readingRef.current = true;
    setReading(true);
    setReadFailed(false);
    try {
      // 재조회는 이미 펼친 분량까지만 읽고 모두 성공해야 한 번에 교체한다.
      const pages = refresh ? Math.ceil((loaded.length - count) / PAGE_SIZE) : 1;
      const rows: CommentVO[] = [];
      let after = refresh ? firstEnd : cursor;
      let last = false;
      for (let i = 0; i < pages && !last; i++) {
        const afterAnsSn = after;
        const { list } = await commentService.getComments({ bbsId, pstSn, afterAnsSn, size: PAGE_SIZE });
        if (version !== readVersion.current) return;
        if (list.length > PAGE_SIZE || list.some((row, index) => row.pstSn !== pstSn || row.bbsId !== bbsId ||
            !Number.isSafeInteger(row.ansSn) || row.ansSn <= (list[index - 1]?.ansSn ?? afterAnsSn))) {
          setReadFailed(true);
          return;
        }
        rows.push(...list);
        last = list.length < PAGE_SIZE;
        after = list.at(-1)?.ansSn ?? after;
      }
      setExtra(current => refresh ? rows : [...current, ...rows]);
      setRecentCreated(current => {
        const fetchedIds = new Set(rows.map(row => row.ansSn));
        return current.filter(row => !fetchedIds.has(row.ansSn) && (last ? !knownRecentIds.has(row.ansSn) : row.ansSn > after));
      });
      setFinishedAtTotal(last ? totalComments : null);
    } catch {
      if (version === readVersion.current) setReadFailed(true);
    } finally {
      readingRef.current = false;
      setReading(false);
    }
  };

  const handleCreate = (formData: FormData) => {
    if (!canCreateComment || createPendingRef.current || readingRef.current) return;
    const validated = createValidation.validate({ pstSn, bbsId, ansCn });
    if (!validated) return;
    createPendingRef.current = true;
    setCreatePending(true);
    const content = validated.ansCn;
    formData.set('pstSn', String(validated.pstSn));
    formData.set('bbsId', validated.bbsId);
    formData.set('ansCn', content);

    setAnsCn(''); // Clear input immediately
    
    startTransition(async () => {
      // Add optimistic comment
      // 식별자 필드는 `id` 가 아니라 `ansSn` 이다(CommentVO).
      //   `id` 로 넣으면 낙관적 행의 `ansSn` 이 undefined 가 되어 ① 리스트 key 가 undefined 이고
      //   ② `editingId === comment.ansSn` 이 `undefined === undefined` 로 **참**이 되어
      //   엉뚱하게 편집 폼이 열린다. 임시 ID 라도 실어야 행이 자기 정체성을 갖는다.
      const tempId = Math.random();
      addOptimisticComment({
        type: 'add',
        payload: {
          ansSn: tempId,
          pstSn,
          bbsId,
          ansCn: content,
          wrterNm: user?.name ?? '', // 서버가 확정한 이름이 도착하면 대체된다
          editable: false,
          deletable: false,
          crtDt: new Date().toISOString(),
          isOptimistic: true
        }
      });

      try {
        const result = await createComment(null, formData);
        if (!result.success) {
          // 요청 중 사용자가 새로 입력했다면 덮어쓰지 않고, 비어 있을 때만 실패한 원문을 복구한다.
          setAnsCn(current => current.trim() ? current : content);
          if (result.fieldErrors) createValidation.setFormErrors(result.fieldErrors);
          else toast(result.message || '댓글 등록에 실패했습니다.', 'error');
        } else {
          createValidation.setFormErrors({}, false);
          const createdAnsSn = result.ansSn;
          // await 뒤 상태 갱신을 transition으로 감싸 낙관적 행 제거와 같은 커밋에 합쳐 중복 표시를 막는다.
          startTransition(() => {
            if (typeof createdAnsSn === 'number' && Number.isSafeInteger(createdAnsSn) && createdAnsSn > 0) {
              const createdRow: CommentVO = {
                ansSn: createdAnsSn,
                pstSn,
                bbsId,
                ansCn: content,
                wrterNm: user?.name ?? '',
                editable: true,
                deletable: true,
                crtDt: new Date().toISOString(),
              };
              setRecentCreated(current =>
                current.some(row => row.ansSn === createdAnsSn) ? current : [...current, createdRow]
              );
              setAwaitingTotalBump(current => current + 1);
            } else {
              setFinishedAtTotal(null);
            }
          });
        }
      } catch {
        setAnsCn(current => current.trim() ? current : content);
        toast('댓글 등록 중 오류가 발생했습니다.', 'error');
      } finally {
        createPendingRef.current = false;
        setCreatePending(false);
      }
    });
  };

  const handleCreateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    handleCreate(new FormData(event.currentTarget));
  };

  const handleDelete = async (id: number) => {
    if (readingRef.current || deletePendingRef.current || editPendingRef.current || createPendingRef.current) return;
    deletePendingRef.current = true;
    // 네이티브 confirm → useConfirm 모달. 확인은 transition 밖(onClick)에서 먼저 받는다.
    const ok = await confirm({
      title: '댓글 삭제',
      message: '댓글을 삭제하시겠습니까? 삭제한 댓글은 복구할 수 없습니다.',
      confirmText: '삭제',
      variant: 'destructive',
    });
    if (!ok) {
      deletePendingRef.current = false;
      return;
    }
    setDeletePendingId(id);
    
    startTransition(async () => {
      const formData = new FormData();
      formData.append('id', id.toString());
      formData.append('bbsId', bbsId);
      formData.append('pstSn', String(pstSn));
      
      try {
        const result = await deleteComment(null, formData);
        if (!result.success) {
          toast(result.message || '삭제에 실패했습니다.', 'error');
        } else {
          startTransition(() => {
            addOptimisticComment({ type: 'delete', payload: id });
            setExtra(current => current.filter(row => row.ansSn !== id));
            setRecentCreated(current => current.filter(row => row.ansSn !== id));
          });
        }
      } catch {
        toast('댓글 삭제 중 오류가 발생했습니다.', 'error');
      } finally {
        deletePendingRef.current = false;
        setDeletePendingId(null);
      }
    });
  };

  const handleEdit = async (id: number) => {
    if (readingRef.current || editPendingRef.current || createPendingRef.current || deletePendingRef.current) return;
    const validated = editValidation.validate({ pstSn, bbsId, editCn });
    if (!validated) return;
    editPendingRef.current = true;
    setEditPendingId(id);
    const originalContent = validated.editCn;
    
    startTransition(async () => {
      addOptimisticComment({ type: 'update', payload: { ansSn: id, ansCn: originalContent } });
      
      const formData = new FormData();
      formData.append('id', id.toString());
      formData.append('ansCn', originalContent);
      formData.append('bbsId', validated.bbsId);
      formData.append('pstSn', String(validated.pstSn));
      
      try {
        const result = await updateComment(null, formData);
        if (!result.success) {
          // 낙관적 본문은 useOptimistic이 원복한다. 편집 폼도 다시 열어 사용자의 수정 원문을 보존한다.
          setEditingId(id);
          setEditCn(originalContent);
          if (result.fieldErrors) {
            editValidation.setFormErrors(mapCommentEditFieldErrors(result.fieldErrors));
          } else {
            toast(result.message || '수정에 실패했습니다.', 'error');
          }
        } else {
          editValidation.setFormErrors({}, false);
          setExtra(current => current.map(row => row.ansSn === id ? { ...row, ansCn: originalContent } : row));
          setRecentCreated(current => current.map(row => row.ansSn === id ? { ...row, ansCn: originalContent } : row));
          setEditingId(null);
        }
      } catch {
        setEditingId(id);
        setEditCn(originalContent);
        toast('댓글 수정 중 오류가 발생했습니다.', 'error');
      } finally {
        editPendingRef.current = false;
        setEditPendingId(null);
      }
    });
  };

  return (
    <div className="space-y-3 pt-6">
      <div className="flex items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="flex items-baseline gap-2">
            <h3 className="text-base font-semibold text-foreground">댓글</h3>
            {unavailable ? null : <p className="text-xs text-muted-foreground">댓글 {commentCount}개</p>}
          </div>
        </div>
      </div>

      {canReadMore && remaining > 0 && (
        <p role="note" className="text-xs text-muted-foreground">
          댓글 {displayed.length}개를 표시했습니다. 나머지 {remaining}개는 아래에서 더 볼 수 있습니다.
        </p>
      )}

      {/* Comment List */}
      <div className="divide-y divide-border rounded-[var(--radius)] border border-border">
        {unavailable ? (
          <div className="px-[var(--cell-px)] py-6 text-center">
            <p role={unavailable === 'error' ? 'alert' : 'note'} className="text-[length:var(--font-size-body)] text-muted-foreground">
              {unavailable === 'forbidden'
                ? '댓글을 볼 권한이 없습니다.'
                : '댓글을 불러오지 못했습니다. 새로고침 후 다시 확인해 주세요.'}
            </p>
          </div>
        ) : optimisticComments.length === 0 ? (
          <div className="px-[var(--cell-px)] py-6 text-center">
            <p className="text-[length:var(--font-size-body)] text-muted-foreground">
              {canCreateComment ? '아직 등록된 댓글이 없습니다. 아래에서 첫 댓글을 남겨 주세요.' : '아직 등록된 댓글이 없습니다.'}
            </p>
          </div>
        ) : (
            optimisticComments.map((comment) => (
              <div key={comment.ansSn}>
                <Card className={cn(
                  "gap-0 rounded-none border-0 py-0 shadow-none",
                  comment.isOptimistic && "opacity-60"
                )}>
                  <CardContent className="px-[var(--cell-px)] py-[var(--cell-py)]">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted">
                            <User className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                          </div>
                          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                            <h4 className="truncate text-[length:var(--font-size-body)] font-semibold text-foreground">{comment.wrterNm}</h4>
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                              {toSeoulDisplayDateTime(comment.crtDt).slice(0, 16)}
                            </div>
                          </div>
                        </div>
                        {/* 서버 미확정(낙관적) 행에는 채번된 ID 가 없어 수정·삭제 요청이 성립하지 않고,
                          revalidate 시 editingId 가 어긋나 입력이 유실되므로 동작을 노출하지 않는다. */}
                        {boardInUse && !comment.isOptimistic && (canManageComment(comment, 'UPDATE') || canManageComment(comment, 'DELETE')) && (
                        <div className="flex shrink-0 items-center gap-1">
                          {editingId === comment.ansSn && canManageComment(comment, 'UPDATE') ? (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={hasWritePending}
                                aria-busy={editPendingId === comment.ansSn}
                                onClick={() => { void handleEdit(comment.ansSn); }}
                                aria-label={editPendingId === comment.ansSn ? '댓글 수정 저장 중' : '댓글 수정 저장'}
                                className="size-8 rounded-md p-0 text-success-emphasis hover:bg-success/10"
                                data-testid="edit-save-button"
                              >
                                {editPendingId === comment.ansSn
                                  ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  : <Check className="h-4 w-4" aria-hidden="true" />}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={hasWritePending}
                                onClick={() => {
                                  editValidation.setFormErrors({}, false);
                                  setEditingId(null);
                                }}
                                aria-label="댓글 수정 취소"
                                className="h-[var(--control-h-sm)] w-[var(--control-h-sm)] p-0 text-muted-foreground hover:bg-muted"
                                data-testid="edit-cancel-button"
                              ><X className="h-4 w-4" /></Button>
                            </>
                          ) : (
                            <>
                              {canManageComment(comment, 'UPDATE') && <Button
                                variant="ghost"
                                size="sm"
                                disabled={hasWritePending}
                                onClick={() => {
                                  editValidation.setFormErrors({}, false);
                                  setEditingId(comment.ansSn);
                                  setEditCn(comment.ansCn);
                                }}
                                aria-label="댓글 수정"
                                className="h-[var(--control-h-sm)] w-[var(--control-h-sm)] p-0 text-muted-foreground hover:bg-muted"
                                data-testid="comment-edit-button"
                              ><Edit2 className="h-4 w-4" /></Button>}
                              {canManageComment(comment, 'DELETE') && <Button
                                variant="ghost"
                                size="sm"
                                disabled={hasWritePending}
                                aria-busy={deletePendingId === comment.ansSn}
                                onClick={() => { void handleDelete(comment.ansSn); }}
                                aria-label={deletePendingId === comment.ansSn ? '댓글 삭제 중' : '댓글 삭제'}
                                className="h-[var(--control-h-sm)] w-[var(--control-h-sm)] p-0 text-destructive-emphasis hover:bg-destructive/10"
                                data-testid="comment-delete-button"
                              >
                                {deletePendingId === comment.ansSn
                                  ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                              </Button>}
                            </>
                          )}
                        </div>
                        )}
                      </div>

                      {editingId === comment.ansSn && canManageComment(comment, 'UPDATE') ? (
                        <div className="space-y-3">
                          <FormErrorSummary
                            errors={editValidation.errors}
                            labels={commentEditValidationLabels}
                            onNavigate={editValidation.focusError}
                          />
                          <Textarea
                            ref={editInputRef}
                            {...editValidation.fieldProps('editCn')}
                            aria-label="댓글 수정 내용"
                            value={editCn}
                            onChange={(e) => {
                              editValidation.clearError('editCn');
                              setEditCn(e.target.value);
                            }}
                            maxLength={4000}
                            required
                            className="min-h-20 rounded-[var(--radius)] border-input bg-background p-2 text-[length:var(--font-size-body)] text-foreground"
                          />
                          {editValidation.errors.editCn ? (
                            <p {...editValidation.messageProps('editCn')} className="text-xs font-bold text-destructive-emphasis" />
                          ) : null}
                        </div>
                      ) : (
                        <p className="whitespace-pre-wrap text-[length:var(--font-size-body)] leading-relaxed text-foreground">
                          {comment.ansCn}
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </div>
            ))
          )}
      </div>

      {(canReadMore || canRefresh) && (
        <div className="space-y-2 text-center">
          {readFailed && <p role="alert" className="text-sm text-destructive-emphasis">댓글을 불러오지 못했습니다. 다시 시도해 주세요.</p>}
          {canRefresh && editingVisible && (
            <p className="text-sm text-muted-foreground">댓글 수정을 마치거나 취소한 뒤 추가 댓글을 다시 읽을 수 있습니다.</p>
          )}
          <div className="flex flex-wrap justify-center gap-2">
            {canReadMore && (
              <Button type="button" variant="outline" disabled={hasWritePending} aria-busy={reading} onClick={() => void readMore()}>
                {reading ? '댓글을 불러오는 중…' : '댓글 더 보기'}
              </Button>
            )}
            {canRefresh && (
              <Button type="button" variant="outline" disabled={hasWritePending || editingVisible} aria-busy={reading} onClick={() => void readMore(true)}>
                {reading && !canReadMore ? '댓글을 불러오는 중…' : '추가 댓글 다시 읽기'}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Comment Form */}
      {unavailable ? null : !boardInUse ? (
        <p role="note" className="pt-2 text-[length:var(--font-size-body)] text-muted-foreground">
          사용 안 함 게시판이라 댓글을 쓰거나 고칠 수 없습니다.
        </p>
      ) : !acceptsNewComments ? (
        <p role="note" className="pt-2 text-[length:var(--font-size-body)] text-muted-foreground">
          이 게시판은 새 댓글을 받지 않습니다.
        </p>
      ) : !canCreateComment ? (
        user && <p role="note" className="pt-2 text-[length:var(--font-size-body)] text-muted-foreground">
          댓글을 등록할 권한이 없습니다.
        </p>
      ) : (
      <form
        onSubmit={handleCreateSubmit}
        noValidate
        className="pt-2"
      >
        <input type="hidden" name="bbsId" value={bbsId} />
        <input type="hidden" name="pstSn" value={pstSn} />
        <Card className="gap-0 rounded-[var(--radius)] border-border py-0 shadow-none">
          <CardContent className="space-y-[var(--form-gap)] p-[var(--filter-pad)]">
            <FormErrorSummary
              errors={createValidation.errors}
              labels={commentCreateValidationLabels}
              onNavigate={createValidation.focusError}
            />
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="rounded-md px-2 py-0.5 text-xs font-medium">새 댓글</Badge>
              <div className="h-px flex-1 bg-border" />
            </div>
            <Textarea
              ref={createInputRef}
              {...createValidation.fieldProps('ansCn')}
              aria-label="새 댓글 작성"
              placeholder="댓글을 입력하세요."
              value={ansCn}
              onChange={(e) => {
                createValidation.clearError('ansCn');
                setAnsCn(e.target.value);
              }}
              maxLength={4000}
              required
              className="min-h-24 resize-y rounded-[var(--radius)] border-input bg-background p-2 text-[length:var(--font-size-body)] text-foreground placeholder:text-muted-foreground"
            />
            {createValidation.errors.ansCn ? (
              <p {...createValidation.messageProps('ansCn')} className="text-xs font-bold text-destructive-emphasis" />
            ) : null}
            <div className="flex justify-end border-t border-border pt-3">
              <Button
                type="submit"
                size="sm"
                disabled={hasWritePending}
                aria-busy={createPending}
                className="gap-1.5"
              >
                {createPending ? (
                  <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> 댓글 등록 중…</>
                ) : (
                  <><Send className="h-4 w-4" aria-hidden="true" /> 댓글 등록</>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>
      )}
    </div>
  );
}
