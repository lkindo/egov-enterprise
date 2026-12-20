'use client';

import { useEffect, useMemo, useOptimistic, useRef, useState, useTransition, type FormEvent } from 'react';
import { MessageSquare, User, Clock, Trash2, Edit2, Send, X, Check, Loader2, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { CommentVO } from '@/types/business/comment';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { createComment, deleteComment, updateComment } from '@/app/actions/commentActions';
import { COMMENT_PAGE_SIZE, commentService } from '@/services/business/comment/commentService';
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
  /** 서버가 센 전체 댓글 수. 상세 화면은 첫 쪽만 받으므로 불러온 수와 다를 수 있다 — 나머지는 이 영역이 이어 읽는다. */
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

/**
 * 첫 쪽 뒤로 이어 읽은 댓글. 서버에 마지막으로 읽은 번호를 주고 그 뒤를 받으므로, 읽는 사이 다른 사람이 앞쪽 댓글을
 * 지우거나 새로 달아도 이미 있던 댓글이 빠지거나 겹치지 않는다(쪽 번호로 이으면 행이 당겨지거나 밀린다).
 *
 * 첫 쪽(`initialComments`)은 저장 뒤 서버가 새로 그려 주지만 이어 읽은 행은 이 화면만 들고 있다. 그래서 둘을 번호로
 * 나눠 맡긴다 — 첫 쪽이 자기 마지막 번호까지를, 이어 읽은 행이 그 뒤를 맡는다. 첫 쪽이 새로 그려지며 앞쪽 삭제로 뒤 댓글을
 * 당겨 와도 이어 읽은 행 가운데 그 번호 이하는 버리므로 겹치지 않는다.
 */
interface CommentTail {
  /** 어느 글의 댓글인가 — 상세 화면은 글을 옮겨도 이 영역을 다시 만들지 않으므로 다른 글의 행을 섞지 않게 한다. */
  scope: string;
  /** 이어 읽은 댓글 — 번호 오름차순, 번호마다 하나. */
  rows: CommentVO[];
  /** 다음 읽기의 커서 — 마지막으로 받은 번호, 받은 행이 없으면 그 요청의 커서. */
  end: number;
  /** 마지막 응답이 알려 준 `end` 뒤에 남은 댓글 수. */
  remaining: number;
  /** 그 응답을 받았을 때의 첫 쪽. 첫 쪽이 이것과 달라졌으면 서버가 센 전체 수가 이어 읽기보다 나중 값이다. */
  basis: CommentVO[];
}

function mergeTail(
  previous: CommentTail | null,
  scope: string,
  cursor: number,
  received: CommentVO[],
  remainingAfterCursor: number,
  basis: CommentVO[],
): CommentTail {
  const byNumber = new Map<number, CommentVO>();
  for (const row of previous?.scope === scope ? previous.rows : []) {
    if (row.ansSn <= cursor) byNumber.set(row.ansSn, row);
  }
  for (const row of received) byNumber.set(row.ansSn, row);
  return {
    scope,
    rows: [...byNumber.values()].sort((a, b) => a.ansSn - b.ansSn),
    end: received.reduce((max, row) => Math.max(max, row.ansSn), cursor),
    remaining: Math.max(0, remainingAfterCursor - received.length),
    basis,
  };
}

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
  
  const [tail, setTail] = useState<CommentTail | null>(null);
  const tailRef = useRef<CommentTail | null>(null);
  const tailQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const tailLoadsRef = useRef(0);
  const [tailLoading, setTailLoading] = useState(false);
  const [tailAnnouncement, setTailAnnouncement] = useState('');
  // 사용자가 더 불러온 뒤에는 새로 붙은 첫 댓글로 초점을 옮긴다 — 단추가 사라져도 읽던 자리를 잃지 않는다.
  const [focusRequest, setFocusRequest] = useState<{ ansSn: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const tailScope = `${bbsId}:${pstSn}`;
  const initialTotal = totalComments ?? initialComments.length;
  // 첫 쪽에 서버의 댓글이 다 들어 있으면 이어 읽은 행은 쓰지 않는다 — 없는 행은 그사이 지워진 것이다.
  const initialComplete = initialTotal <= initialComments.length;
  const boundary = initialComments.reduce((max, comment) => Math.max(max, comment.ansSn), 0);
  // 첫 쪽이 이어 읽은 끝보다 뒤까지 새로 그려졌으면(앞쪽이 많이 지워졌으면) 이어 읽기는 처음부터 다시 한다.
  const tailActive = !initialComplete && tail !== null && tail.scope === tailScope && tail.end >= boundary;
  const loadedComments = useMemo(() => {
    if (!tailActive || !tail) return initialComments;
    const after = tail.rows.filter((comment) => comment.ansSn > boundary);
    return after.length > 0 ? [...initialComments, ...after] : initialComments;
  }, [initialComments, tail, tailActive, boundary]);
  // 남은 수는 마지막 이어 읽기의 응답을 따른다. 첫 쪽이 그 뒤에 새로 그려졌으면 서버가 센 전체 수도 함께 본다 — 화면에 있는
  // 행이 그사이 지워졌을 수 있어 전체 수에서 뺀 값은 남은 수의 하한이고, 다른 사람이 새로 단 댓글은 이 값으로만 알 수 있다.
  const hiddenCommentCount = initialComplete
    ? 0
    : !tailActive || !tail
      ? Math.max(0, initialTotal - initialComments.length)
      : Math.max(
          tail.remaining,
          tail.basis !== initialComments ? Math.max(0, initialTotal - loadedComments.length) : 0,
        );

  // 비동기 읽기는 시작할 때의 화면 값이 아니라 그때 최신 값으로 커서를 정한다.
  const viewRef = useRef({ initialComments, initialComplete, boundary });
  useEffect(() => {
    viewRef.current = { initialComments, initialComplete, boundary };
  }, [initialComments, initialComplete, boundary]);

  useEffect(() => {
    if (focusRequest === null) return;
    listRef.current?.querySelector<HTMLElement>(`[data-comment-sn="${focusRequest.ansSn}"]`)?.focus();
  }, [focusRequest]);

  const replaceTail = (next: CommentTail | null) => {
    tailRef.current = next;
    setTail(next);
  };

  /**
   * 마지막으로 읽은 번호 뒤의 한 쪽을 읽어 붙인다. 읽기는 한 번에 하나씩 차례로 돈다 — 겹쳐 돌면 같은 커서를 두 번 읽는다.
   * 받은 행을 돌려준다(실패하면 null).
   */
  const readNextComments = (): Promise<CommentVO[] | null> => {
    const run = async (): Promise<CommentVO[] | null> => {
      const view = viewRef.current;
      const current = tailRef.current;
      const cursor = !view.initialComplete && current?.scope === tailScope && current.end >= view.boundary
        ? current.end
        : view.boundary;
      try {
        const page = await commentService.getComments({ pstSn, bbsId, afterAnsSn: cursor, size: COMMENT_PAGE_SIZE });
        replaceTail(mergeTail(tailRef.current, tailScope, cursor, page.list, page.total, viewRef.current.initialComments));
        return page.list;
      } catch {
        return null;
      }
    };
    const result = tailQueueRef.current.then(run);
    tailQueueRef.current = result;
    return result;
  };

  const trackTailRead = async (read: Promise<CommentVO[] | null>) => {
    tailLoadsRef.current += 1;
    setTailLoading(true);
    try {
      return await read;
    } finally {
      tailLoadsRef.current -= 1;
      if (tailLoadsRef.current === 0) setTailLoading(false);
    }
  };

  const loadMoreComments = async () => {
    if (tailLoadsRef.current > 0) return;
    const received = await trackTailRead(readNextComments());
    if (received === null) {
      toast('댓글을 더 불러오지 못했습니다. 다시 시도해 주세요.', 'error');
      return;
    }
    setTailAnnouncement(received.length > 0 ? `댓글 ${received.length}개를 더 불러왔습니다.` : '더 불러올 댓글이 없습니다.');
    const first = received[0];
    if (first) setFocusRequest({ ansSn: first.ansSn });
  };

  /** 이 화면에서 지우거나 고친 결과를 이어 읽은 행에도 반영한다 — 첫 쪽은 서버가 새로 그려 주지만 이어 읽은 행은 아니다. */
  const applyToTail = (change: (rows: CommentVO[]) => CommentVO[]) => {
    const current = tailRef.current;
    if (current) replaceTail({ ...current, rows: change(current.rows) });
  };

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
  // 표시 수는 보이는 댓글과 아직 읽지 않은 댓글의 합이다 — 불러온 행만 세면 100개를 넘는 글도 '댓글 100개' 라 말한다.
  const commentCount = optimisticComments.length + hiddenCommentCount;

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
    // 목록 끝까지 보고 있었으면 등록한 댓글이 보이도록 등록 뒤 커서 뒤를 이어 읽는다. 첫 쪽에 자리가 남아 있으면 서버가
    //   새로 그려 주는 첫 쪽에 들어오므로 읽지 않는다. 아직 읽지 않은 댓글이 있으면 그 뒤에 붙으므로 위치를 알린다.
    const wasAtEnd = hiddenCommentCount === 0;
    const fitsFirstPage = initialComplete && initialComments.length < COMMENT_PAGE_SIZE;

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
          if (!wasAtEnd) {
            toast('댓글을 등록했습니다. 아직 불러오지 않은 댓글 뒤, 목록 끝에 있습니다.', 'info');
          } else if (!fitsFirstPage) {
            const received = await trackTailRead(readNextComments());
            if (received === null) {
              toast('댓글을 등록했지만 목록을 다시 읽지 못했습니다. 댓글 더 불러오기로 확인해 주세요.', 'info');
            }
          }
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
          applyToTail((rows) => rows.filter((row) => row.ansSn !== id));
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
          applyToTail((rows) => rows.map((row) => (row.ansSn === id ? { ...row, ansCn: originalContent } : row)));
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
      <div ref={listRef} className="divide-y divide-border rounded-[var(--radius)] border border-border">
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
              <div key={comment.ansSn} data-comment-sn={comment.ansSn} tabIndex={-1}>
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="note" className="text-xs text-muted-foreground">
            아직 불러오지 않은 댓글이 {hiddenCommentCount}개 있습니다.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={tailLoading}
            aria-busy={tailLoading}
            onClick={() => { void loadMoreComments(); }}
            className="gap-1.5"
          >
            {tailLoading ? (
              <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> 댓글 불러오는 중…</>
            ) : (
              <><ChevronDown className="h-4 w-4" aria-hidden="true" /> 댓글 더 불러오기</>
            )}
          </Button>
        </div>
      )}
      <p role="status" className="sr-only">{tailAnnouncement}</p>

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
