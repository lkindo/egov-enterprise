'use client';

import { useEffect, useOptimistic, useRef, useState, useTransition, type FormEvent } from 'react';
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
 * 이어 읽기를 시작한 뒤 이 화면이 들고 있는 댓글 목록.
 *
 * 이어 읽기 전에는 서버가 그려 준 첫 쪽(`initialComments`)을 그대로 보인다. 한 번 이어 읽으면 그때의 첫 쪽에서 시작해,
 * 마지막으로 읽은 번호 뒤의 댓글과 이 화면에서 지우거나 고친 결과로만 목록을 바꾼다 — 저장 뒤 서버가 첫 쪽을 새로 그려도
 * 따르지 않는다. 첫 쪽은 쪽 번호로 읽으므로 앞쪽이 지워지거나 번호가 늦게 저장되면 첫 쪽의 끝이 흔들리고, 둘을 섞으면 이미 본
 * 댓글이 빠지거나 겹친다. 그 대신 다른 사람이 고치거나 지운 댓글은 새로고침해야 반영된다.
 */
interface LoadedComments {
  /** 어느 글의 목록인가 — 다른 글의 응답이 섞이지 않게 한다. */
  scope: string;
  /** 번호 오름차순, 번호마다 하나. */
  rows: CommentVO[];
  /** 다음 읽기의 커서 — 받은 가장 큰 번호. 내가 끝 댓글을 지워도 줄지 않는다. */
  end: number;
  /**
   * 더 읽을 댓글이 있을 수 있는가. 마지막 읽기가 한 쪽을 꽉 채웠거나 실패했으면 참이다. 남은 수는 목록과 따로 세므로 그사이
   * 지워지면 실제보다 작게 나온다 — 단추는 남은 수가 아니라 받은 행으로 판단한다.
   */
  hasMore: boolean;
  /** 남은 댓글 수의 어림값 — 안내 문구에만 쓴다. */
  remaining: number;
}

type ReadOutcome =
  | { status: 'read'; received: CommentVO[] }
  | { status: 'failed' }
  /** 아직 읽지 않은 댓글이 있어 내 댓글이 그 뒤에 있다. */
  | { status: 'behind' }
  /** 읽지 않았다 — 서버가 새로 그리는 첫 쪽이 맡거나, 다른 글로 옮겼다. */
  | { status: 'skipped' };

function mergeRows(rows: CommentVO[], received: CommentVO[]): CommentVO[] {
  const byNumber = new Map<number, CommentVO>();
  for (const row of rows) byNumber.set(row.ansSn, row);
  for (const row of received) byNumber.set(row.ansSn, row);
  return [...byNumber.values()].sort((a, b) => a.ansSn - b.ansSn);
}

const largestNumber = (rows: CommentVO[], floor: number) => rows.reduce((max, row) => Math.max(max, row.ansSn), floor);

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
  
  const [loaded, setLoaded] = useState<LoadedComments | null>(null);
  const loadedRef = useRef<LoadedComments | null>(null);
  const readQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const readsRef = useRef(0);
  const [reading, setReading] = useState(false);
  const [readAnnouncement, setReadAnnouncement] = useState('');
  // 더 불러온 뒤에는 새로 붙은 첫 댓글로 초점을 옮긴다 — 단추가 사라져도 읽던 자리를 잃지 않는다.
  const [focusRequest, setFocusRequest] = useState<{ ansSn: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  // 이 화면에서 성공한 삭제·수정. 저장 응답은 서버가 다시 그린 첫 쪽보다 먼저 오므로, 그사이 처음 이어 읽어 넘겨받는 첫 쪽에는
  // 내 결과가 아직 없을 수 있다 — 넘겨받을 때와 넘겨받은 목록에 늘 이것을 덧입힌다.
  const ownChangesRef = useRef({ deleted: new Set<number>(), edited: new Map<number, string>() });

  const scope = `${bbsId}:${pstSn}`;
  const owned = loaded !== null && loaded.scope === scope ? loaded : null;
  const serverTotal = totalComments ?? initialComments.length;
  // 첫 쪽이 꽉 찼으면 뒤에 더 있을 수 있다 — 전체 수는 목록과 따로 세므로 그사이 지워지면 실제보다 작게 나온다.
  const firstPageHasMore = initialComments.length >= COMMENT_PAGE_SIZE || serverTotal > initialComments.length;
  const firstPageRemaining = Math.max(0, serverTotal - initialComments.length);
  const listedComments = owned ? owned.rows : initialComments;
  const hasMore = owned ? owned.hasMore : firstPageHasMore;
  const remainingCount = owned ? owned.remaining : firstPageRemaining;

  // 비동기 읽기는 시작할 때의 화면 값이 아니라 차례가 왔을 때의 최신 값을 쓴다.
  const viewRef = useRef({ scope, initialComments, firstPageHasMore, firstPageRemaining });
  useEffect(() => {
    viewRef.current = { scope, initialComments, firstPageHasMore, firstPageRemaining };
  }, [scope, initialComments, firstPageHasMore, firstPageRemaining]);

  useEffect(() => {
    if (focusRequest === null) return;
    listRef.current?.querySelector<HTMLElement>(`[data-comment-sn="${focusRequest.ansSn}"]`)?.focus();
  }, [focusRequest]);

  const replaceLoaded = (next: LoadedComments) => {
    loadedRef.current = next;
    setLoaded(next);
  };

  const withOwnChanges = (rows: CommentVO[]) => {
    const { deleted, edited } = ownChangesRef.current;
    return rows
      .filter((row) => !deleted.has(row.ansSn))
      .map((row) => {
        const text = edited.get(row.ansSn);
        return text === undefined ? row : { ...row, ansCn: text };
      });
  };

  /** 읽기는 한 번에 하나씩 차례로 돈다 — 겹쳐 돌면 같은 커서를 두 번 읽고, 먼저 보낸 요청의 응답이 나중 결과를 덮는다. */
  const enqueueRead = (job: () => Promise<ReadOutcome>): Promise<ReadOutcome> => {
    const result = readQueueRef.current.then(job, job);
    readQueueRef.current = result;
    return result;
  };

  const trackRead = async (read: Promise<ReadOutcome>) => {
    readsRef.current += 1;
    setReading(true);
    try {
      return await read;
    } finally {
      readsRef.current -= 1;
      if (readsRef.current === 0) setReading(false);
    }
  };

  /** 마지막으로 읽은 번호 뒤의 한 쪽을 읽어 붙인다. 차례가 온 읽기 안에서만 부른다. */
  const readAfterEnd = async (jobScope: string, base: LoadedComments): Promise<ReadOutcome> => {
    try {
      const page = await commentService.getComments({ pstSn, bbsId, afterAnsSn: base.end, size: COMMENT_PAGE_SIZE });
      const current = loadedRef.current;
      if (!current || current.scope !== jobScope) return { status: 'skipped' };
      replaceLoaded({
        ...current,
        rows: mergeRows(current.rows, page.list),
        end: largestNumber(page.list, current.end),
        hasMore: page.list.length >= COMMENT_PAGE_SIZE || page.total > page.list.length,
        remaining: Math.max(0, page.total - page.list.length),
      });
      return { status: 'read', received: page.list };
    } catch {
      // 실패하면 남은 댓글이 있는지 모른다 — 단추를 남겨 다시 읽을 수 있게 한다.
      const current = loadedRef.current;
      if (current && current.scope === jobScope) replaceLoaded({ ...current, hasMore: true });
      return { status: 'failed' };
    }
  };

  const loadMoreComments = async () => {
    if (readsRef.current > 0) return;
    const jobScope = scope;
    const focusedAtStart = document.activeElement;
    const outcome = await trackRead(enqueueRead(async () => {
      const view = viewRef.current;
      if (view.scope !== jobScope) return { status: 'skipped' };
      let base = loadedRef.current;
      if (!base || base.scope !== jobScope) {
        // 처음 이어 읽을 때 지금 서버가 그려 준 첫 쪽을 넘겨받는다 — 그 뒤로는 첫 쪽을 다시 따르지 않는다.
        const rows = withOwnChanges(mergeRows([], view.initialComments));
        base = { scope: jobScope, rows, end: largestNumber(rows, 0), hasMore: view.firstPageHasMore, remaining: view.firstPageRemaining };
        replaceLoaded(base);
      }
      return readAfterEnd(jobScope, base);
    }));
    if (outcome.status === 'failed') {
      toast('댓글을 더 불러오지 못했습니다. 다시 시도해 주세요.', 'error');
      return;
    }
    if (outcome.status !== 'read') return;
    setReadAnnouncement(outcome.received.length > 0 ? `댓글 ${outcome.received.length}개를 더 불러왔습니다.` : '더 불러올 댓글이 없습니다.');
    // 읽는 사이 입력란 등 다른 곳으로 옮겨 갔으면 초점을 빼앗지 않는다(단추를 눌러도 초점이 단추로 오지 않는 브라우저도 있다).
    const active = document.activeElement;
    const stayed = active === focusedAtStart || active === null || active === document.body || active === loadMoreRef.current;
    const first = outcome.received[0];
    if (first && stayed) setFocusRequest({ ansSn: first.ansSn });
  };

  /**
   * 내가 등록한 댓글을 목록에 보인다. 이어 읽기 전이면 서버가 새로 그리는 첫 쪽이 맡는다. 이어 읽은 뒤면 앞선 읽기가 끝난 뒤
   * 마지막 번호 뒤를 읽는다 — 아직 읽지 않은 댓글이 있으면 내 댓글은 그 뒤에 있으므로 읽지 않고 알린다.
   */
  const showOwnComment = async (jobScope: string, firstPageHadMore: boolean, ansSn: number | undefined): Promise<ReadOutcome> => {
    const current = loadedRef.current;
    if (!current || current.scope !== jobScope) return firstPageHadMore ? { status: 'behind' } : { status: 'skipped' };
    return trackRead(enqueueRead(async () => {
      const base = loadedRef.current;
      if (!base || base.scope !== jobScope) return { status: 'skipped' };
      // 등록 응답보다 먼저 끝난 이어 읽기가 이미 받아 왔다.
      if (ansSn !== undefined && base.rows.some((row) => row.ansSn === ansSn)) return { status: 'skipped' };
      if (base.hasMore) {
        replaceLoaded({ ...base, remaining: base.remaining + 1 });
        return { status: 'behind' };
      }
      return readAfterEnd(jobScope, base);
    }));
  };

  /** 이 화면에서 성공한 삭제·수정을 기록하고 화면이 들고 있는 목록에도 반영한다 — 서버가 새로 그린 첫 쪽은 따르지 않는다. */
  const recordOwnChange = (change: { deleted: number } | { edited: number; ansCn: string }) => {
    if ('deleted' in change) ownChangesRef.current.deleted.add(change.deleted);
    else ownChangesRef.current.edited.set(change.edited, change.ansCn);
    const current = loadedRef.current;
    if (current) replaceLoaded({ ...current, rows: withOwnChanges(current.rows) });
  };

  // Optimistic State Management (React 19)
  const [optimisticComments, addOptimisticComment] = useOptimistic<CommentView[], OptimisticCommentAction>(
    listedComments,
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
  // 표시 수는 보이는 댓글과 아직 읽지 않은 댓글의 어림값을 더한다 — 불러온 행만 세면 100개를 넘는 글도 '댓글 100개' 라 말한다.
  const commentCount = optimisticComments.length + (hasMore ? remainingCount : 0);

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
    const createScope = scope;
    const firstPageHadMore = firstPageHasMore;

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
          const outcome = await showOwnComment(createScope, firstPageHadMore, result.ansSn);
          if (outcome.status === 'behind') {
            toast('댓글을 등록했습니다. 아직 불러오지 않은 댓글 뒤, 목록 끝에 있습니다.', 'info');
          } else if (outcome.status === 'failed') {
            toast('댓글을 등록했지만 목록을 다시 읽지 못했습니다. 새로고침해 확인해 주세요.', 'info');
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
          recordOwnChange({ deleted: id });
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
          recordOwnChange({ edited: id, ansCn: originalContent });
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

      {!unavailable && hasMore && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="note" className="text-xs text-muted-foreground">
            {remainingCount > 0
              ? `아직 불러오지 않은 댓글이 ${remainingCount}개 있습니다.`
              : '아직 불러오지 않은 댓글이 더 있을 수 있습니다.'}
          </p>
          <Button
            ref={loadMoreRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={reading}
            aria-busy={reading}
            onClick={() => { void loadMoreComments(); }}
            className="gap-1.5"
          >
            {reading ? (
              <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> 댓글 불러오는 중…</>
            ) : (
              <><ChevronDown className="h-4 w-4" aria-hidden="true" /> 댓글 더 불러오기</>
            )}
          </Button>
        </div>
      )}
      <p role="status" className="sr-only">{readAnnouncement}</p>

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
