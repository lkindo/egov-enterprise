'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, Trash2 } from 'lucide-react';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { PagePagination } from '@/components/common/PagePagination';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Textarea } from '@/components/ui/textarea';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useAppForm } from '@/hooks/useAppForm';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import { DeptJobCommentRequestRequestSchema } from '@/types/generated-zod';

const PAGE_SIZE = 20;
const LABELS = { cmntCn: '댓글 내용' };

export const deptJobCommentSchema = DeptJobCommentRequestRequestSchema.extend({
  cmntCn: DeptJobCommentRequestRequestSchema.shape.cmntCn
    .trim()
    .min(1, '댓글 내용을 입력해 주세요.')
    .max(4000, '댓글은 4,000자까지 쓸 수 있습니다.'),
});

/**
 * 업무 댓글 — 조회·등록·삭제.
 *
 * 업무 관리는 모든 구성에 들어가는 공통 기반이고 게시판 댓글은 선택 기능이라, 게시판 댓글 화면을 가져다 쓰지 않는다.
 * 쓸 수 있는지(commentable)와 지울 수 있는지(deletable)는 서버 판정만 따른다.
 */
export function DeptJobCommentSection({ deptTaskSn, commentable }: { deptTaskSn: number; commentable: boolean }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  const [saving, setSaving] = useState(false);
  const submitLock = useRef(false);
  const deleteFlight = useSingleFlight<number>();
  const form = useAppForm(deptJobCommentSchema, { defaultValues: { cmntCn: '' } }, { labels: LABELS });

  const query = useQuery({
    queryKey: deptJobKeys.comments(deptTaskSn, page),
    queryFn: () => deptJobUserService.getDeptJobComments(deptTaskSn, { page, size: PAGE_SIZE }),
    // 다른 사람이 쓴 댓글을 놓치지 않게 화면에 들어올 때마다 다시 읽는다.
    staleTime: 0,
    // 업무 내용은 이미 보인다. 댓글만 읽지 못했을 때 화면 전체를 오류로 바꾸지 않는다.
    throwOnError: false,
  });
  const { data, isPending, isError, error, refetch, isFetching } = query;
  const recovering = useQueryPageClamp({
    query, page, size: PAGE_SIZE, keyForPage: (target) => deptJobKeys.comments(deptTaskSn, target), onPageChange: setPage,
  });
  // 담당에서 빠졌거나 업무가 지워졌다. 전에 읽은 댓글을 남겨 두지 않고 업무도 다시 판정받는다. 다른 쪽의 캐시도 지운다 —
  // 남겨 두면 다시 시도하는 동안 앞 쪽의 댓글이 자리표시로 되살아난다.
  const accessLost = isError && [403, 404].includes(getHttpStatus(error));
  useEffect(() => {
    if (!accessLost) return;
    queryClient.removeQueries({ queryKey: deptJobKeys.commentsRoot(deptTaskSn), type: 'inactive' });
    void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
  }, [accessLost, deptTaskSn, queryClient]);
  const comments = data?.list ?? [];
  const busy = saving || deleteFlight.pending;

  const refresh = () => queryClient.invalidateQueries({ queryKey: deptJobKeys.commentsRoot(deptTaskSn) });

  const handleCreate = async (values: { cmntCn: string }) => {
    if (submitLock.current || deleteFlight.isRunning()) return;
    submitLock.current = true;
    setSaving(true);
    try {
      await deptJobUserService.createDeptJobComment(deptTaskSn, values.cmntCn);
      form.reset({ cmntCn: '' });
      toast('댓글을 등록했습니다.', 'success');
      // 새 댓글은 맨 앞에 온다.
      setPage(1);
      await refresh();
    } catch (createError) {
      if (!form.applyServerErrors(createError)) {
        toast(extractErrorMessage(createError, '댓글을 등록하지 못했습니다.'), 'error');
      }
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async (deptTaskCmntSn: number) => {
    if (submitLock.current) return;
    await deleteFlight.runFor(deptTaskCmntSn, async () => {
      try {
        const ok = await confirm({
          title: '댓글 삭제',
          message: '댓글을 삭제하시겠습니까? 삭제한 댓글은 되돌릴 수 없습니다.',
          variant: 'destructive',
          confirmText: '삭제',
        });
        if (!ok) return;
        await deptJobUserService.deleteDeptJobComment(deptTaskSn, deptTaskCmntSn);
        toast('댓글을 삭제했습니다.', 'success');
        if (page > 1 && comments.length <= 1) setPage(page - 1);
        await refresh();
      } catch (deleteError) {
        toast(extractErrorMessage(deleteError, '댓글을 삭제하지 못했습니다.'), 'error');
      }
    });
  };

  return (
    <section aria-labelledby="dept-job-comments-heading" className="space-y-4">
      <div className="flex items-center gap-2 border-b border-border pb-2">
        <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 id="dept-job-comments-heading" className="text-base font-semibold text-foreground">댓글</h2>
        {data && !accessLost && <p className="text-xs text-muted-foreground">{data.total}개</p>}
      </div>

      {commentable && !accessLost && (
        <Form {...form}>
          <form noValidate onSubmit={(event) => { void form.handleSubmit(handleCreate)(event); }} className="space-y-2">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField
              control={form.control}
              name="cmntCn"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-xs font-bold text-foreground">댓글 내용</FormLabel>
                  <FormControl>
                    <Textarea {...field} maxLength={4000} readOnly={saving} className="min-h-20 rounded-lg" />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                </FormItem>
              )}
            />
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={busy} aria-busy={saving || undefined} className="font-bold">
                {saving ? '등록 중…' : '댓글 등록'}
              </Button>
            </div>
          </form>
        </Form>
      )}

      {isError && data && !accessLost && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted px-3 py-2">
          <p className="text-sm text-foreground">댓글을 새로 불러오지 못했습니다. 보이는 댓글은 전에 불러온 목록입니다.</p>
          <Button type="button" variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch(); }}>다시 불러오기</Button>
        </div>
      )}
      {isError && (!data || accessLost) ? (
        <ErrorStateDisplay error={error} onRetry={() => { void refetch(); }} />
      ) : isPending || recovering ? (
        <p role="status" className="text-sm text-muted-foreground">댓글을 불러오는 중입니다…</p>
      ) : comments.length === 0 ? (
        <p className="text-sm text-muted-foreground">등록된 댓글이 없습니다.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border" aria-busy={isFetching || undefined}>
          {comments.map((comment) => (
            <li key={comment.deptTaskCmntSn} className="space-y-1.5 px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="font-bold text-foreground">{comment.userNm ?? '삭제된 사용자'}</span>
                  <span className="text-xs text-muted-foreground">{toSeoulDisplayDateTime(comment.crtDt).slice(0, 16)}</span>
                </p>
                {comment.deletable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={saving || deleteFlight.pendingKey !== null}
                    aria-busy={deleteFlight.pendingKey === comment.deptTaskCmntSn || undefined}
                    aria-label={deleteFlight.pendingKey === comment.deptTaskCmntSn ? '댓글 삭제 중' : '댓글 삭제'}
                    onClick={() => { void handleDelete(comment.deptTaskCmntSn); }}
                    className="h-[var(--control-h-sm)] w-[var(--control-h-sm)] shrink-0 p-0 text-destructive-emphasis hover:bg-destructive/10"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
              </div>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{comment.cmntCn}</p>
            </li>
          ))}
        </ul>
      )}
      <PagePagination total={accessLost ? undefined : data?.total} page={page} size={PAGE_SIZE} onPageChange={setPage} />
    </section>
  );
}
