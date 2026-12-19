'use client';

import { useEffect, useOptimistic, useRef, useState, useTransition, type FormEvent } from 'react';
import { MessageSquare, User, Clock, Trash2, Edit2, Send, X, Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { CommentVO } from '@/types/business/comment';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { createComment, deleteComment, updateComment } from '@/app/actions/commentActions';
import { commentService } from '@/services/business/comment/commentService';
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

/** 더 보기 한 번에 읽는 댓글 수 — 상세 서버 조회의 첫 쪽 크기와 같다. */
const COMMENT_PAGE_SIZE = 100;

/**
 * 첫 쪽 뒤로 더 읽은 댓글. 글이 바뀌면 앞 글의 댓글이 섞이지 않게 어느 글의 것인지 함께 둔다.
 * totalOffset 은 마지막으로 더 읽을 때 서버가 센 수와 이 화면이 아는 수의 차이(다른 사람이 지우거나 더한 댓글)다.
 */
type MoreComments = { postKey: string; comments: CommentVO[]; totalOffset: number };
const emptyMoreComments = (postKey: string): MoreComments => ({ postKey, comments: [], totalOffset: 0 });

/**
 * 마지막으로 읽은 번호 뒤의 댓글을 읽는다. 서버 목록은 번호 오름차순이고, 다른 사람이 앞쪽 댓글을 지우면 행이 앞으로
 * 당겨진다. 그래서 읽은 쪽의 첫 행이 마지막으로 읽은 번호 이하가 될 때까지(또는 첫 쪽까지) 한 쪽씩 앞으로 가서 건너뛰는
 * 댓글이 없게 한다. 돌려주는 rows 는 서버 목록의 firstIndex 번째 행부터 이어진 행이다.
 */
async function fetchCommentsAfter(pstSn: number, bbsId: string, lastAnsSn: number | undefined, loadedCount: number) {
  let page = Math.floor(loadedCount / COMMENT_PAGE_SIZE) + 1;
  const pages: CommentVO[][] = [];
  let total = 0;
  for (;;) {
    const result = await commentService.getComments({ pstSn, bbsId, page, size: COMMENT_PAGE_SIZE });
    const list = result.list ?? [];
    pages.unshift(list);
    total = result.total;
    const anchored = page === 1 || lastAnsSn === undefined || (list[0] !== undefined && list[0].ansSn <= lastAnsSn);
    if (anchored) break;
    page -= 1;
  }
  return { rows: pages.flat(), firstIndex: (page - 1) * COMMENT_PAGE_SIZE, total };
}

interface CommentSectionProps {
  pstSn: number;
  bbsId: string;
  initialComments: CommentVO[];
  /** 서버가 센 전체 댓글 수. 상세 화면은 첫 100개만 받으므로 불러온 수와 다를 수 있다. */
  totalComments?: number;
  /**
   * 게시판이 새 댓글을 받는가(2026-09-27 DIP B5 F9 — 게시판 설정 ansYn). 거짓이면 입력란 대신 사유를 보인다.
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

export default function CommentSection({ pstSn, bbsId, initialComments, totalComments, acceptsNewComments = true, boardInUse = true, unavailable }: CommentSectionProps) {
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
  
  // 첫 쪽(initialComments)은 서버 목록의 앞쪽이라, 첫 쪽 마지막 번호 이하인 더 읽은 행은 첫 쪽에 이미 있거나(저장 뒤
  //   revalidate 로 당겨 온 행) 서버에서 지워진 행이다. 둘 다 거른다.
  const postKey = `${bbsId}:${pstSn}`;
  const [moreState, setMoreState] = useState<MoreComments>(() => emptyMoreComments(postKey));
  const more = moreState.postKey === postKey ? moreState : emptyMoreComments(postKey);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const postKeyRef = useRef(postKey);
  useEffect(() => {
    postKeyRef.current = postKey;
  }, [postKey]);
  const initialLastAnsSn = initialComments.at(-1)?.ansSn;
  const loadedComments = [
    ...initialComments,
    ...more.comments.filter((comment) => initialLastAnsSn === undefined || comment.ansSn > initialLastAnsSn),
  ];

  // Optimistic State Management (React 19)
  const [optimisticComments, addOptimisticComment] = useOptimistic<CommentView[], OptimisticCommentAction>(
    loadedComments,
    (state, action) => {
      switch (action.type) {
        // [2026-09-26 DIP C7] 서버는 댓글을 등록순으로 준다. 새 댓글을 맨 앞에 두면 새로고침 뒤 맨 뒤로 튄다.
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
  const hasWritePending = createPending || editPendingId !== null || deletePendingId !== null;
  // 표시 수는 서버가 센 전체 수를 기준으로 하고, 이 화면에서 더하거나 지운 만큼만 반영한다.
  //   종전에는 불러온 행 수를 세어 100개를 넘는 글도 '댓글 100개' 라 말했다.
  const knownTotal = totalComments ?? initialComments.length;
  const hiddenCommentCount = Math.max(0, knownTotal + more.totalOffset - loadedComments.length);
  const commentCount = optimisticComments.length + hiddenCommentCount;

  const handleLoadMore = async () => {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const requestKey = postKey;
    const lastAnsSn = loadedComments.at(-1)?.ansSn;
    const loadedCount = loadedComments.length;
    try {
      const { rows, firstIndex, total } = await fetchCommentsAfter(pstSn, bbsId, lastAnsSn, loadedCount);
      // 응답을 기다리는 사이 다른 글로 옮겼으면 버린다.
      if (postKeyRef.current !== requestKey) return;
      const next = rows.filter((comment) => lastAnsSn === undefined || comment.ansSn > lastAnsSn);
      const newLastAnsSn = next.at(-1)?.ansSn ?? lastAnsSn;
      const serverLoadedCount = firstIndex + rows.filter((comment) => newLastAnsSn !== undefined && comment.ansSn <= newLastAnsSn).length;
      // 남은 수를 이번 응답의 서버 기준으로 맞춘다 — 다른 사람이 지우거나 더해 어긋나도 단추가 읽을 것 없이 남지 않는다.
      const totalOffset = (total - knownTotal) - (serverLoadedCount - (loadedCount + next.length));
      setMoreState((previous) => {
        const base = previous.postKey === requestKey ? previous.comments : [];
        const known = new Set(base.map((comment) => comment.ansSn));
        return { postKey: requestKey, comments: [...base, ...next.filter((comment) => !known.has(comment.ansSn))], totalOffset };
      });
    } catch {
      if (postKeyRef.current === requestKey) toast('댓글을 더 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error');
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  const handleCreate = (formData: FormData) => {
    if (!canCreateComment || createPendingRef.current) return;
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
      // [2026-08-12 수정] 식별자 필드는 `id` 가 아니라 `ansSn` 이다(CommentVO).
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
    if (deletePendingRef.current || editPendingRef.current || createPendingRef.current) return;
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
          addOptimisticComment({ type: 'delete', payload: id });
          // 첫 쪽은 저장 뒤 다시 그려지지만 더 읽은 댓글은 이 화면의 상태라 직접 뺀다.
          setMoreState((previous) => ({ ...previous, comments: previous.comments.filter((comment) => comment.ansSn !== id) }));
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
    if (editPendingRef.current || createPendingRef.current || deletePendingRef.current) return;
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
          setEditingId(null);
          setMoreState((previous) => ({
            ...previous,
            comments: previous.comments.map((comment) => comment.ansSn === id ? { ...comment, ansCn: originalContent } : comment),
          }));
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
                        {/*
                          [2026-08-12 수정] 서버 미확정(낙관적) 행에는 수정·삭제를 노출하지 않는다.
                          그 행에는 서버가 채번한 ID 가 없어 수정·삭제 요청 자체가 성립하지 않고,
                          설령 편집 폼을 열어도 revalidate 로 확정 행이 도착하는 순간
                          `editingId` 가 새 `ansSn` 과 어긋나 **폼이 조용히 접히며 입력이 유실된다.**
                          (카드가 이미 opacity/grayscale 로 미확정임을 알리고 있었는데, 동작만 막지 않고 있었다.)
                        */}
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

      {!unavailable && hiddenCommentCount > 0 && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {loadedComments.length}개를 보고 있습니다. 아직 보지 않은 댓글이 {hiddenCommentCount}개 있습니다.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loadingMore}
            aria-busy={loadingMore}
            onClick={() => { void handleLoadMore(); }}
          >
            {loadingMore ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> 불러오는 중…</> : '댓글 더 보기'}
          </Button>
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
