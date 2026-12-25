'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, Trash2 } from 'lucide-react';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { useToast } from '@/app/components/ui/toast';
import { PagePagination } from '@/components/common/PagePagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useAppForm } from '@/hooks/useAppForm';
import { canPermission } from '@/lib/auth/permissions';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { workRequestKeys, workRequestService, type WorkRequest, type WorkRequestRecord } from '@/services/business/workrequest/workRequestService';
import { WorkRequestTalkRequestSchema } from '@/types/generated-zod';
import { personName } from './work-request-status';

const PAGE_SIZE = 20;
const LABELS = { prcsCn: '남길 말' };

export const talkFormSchema = WorkRequestTalkRequestSchema.omit({ dmndCnterSn: true }).extend({
  prcsCn: WorkRequestTalkRequestSchema.shape.prcsCn.trim().min(1, '남길 말을 입력하세요.').max(4000, '4,000자까지 입력할 수 있습니다.'),
});

/** 말이 아닌 기록은 무슨 일이 있었는지를 한 문장으로 적는다. */
function whatHappened(record: WorkRequestRecord): string {
  const actor = personName(record.actorNm);
  switch (record.prcsSeCd) {
    case 'RQST': return `${actor}님이 「${record.dmndCnterNm}」 창구에 요청했습니다.`;
    case 'EDIT': return `${actor}님이 내용을 고쳤습니다.`;
    case 'ASSIGN': return record.selfAssigned ? `${actor}님이 맡았습니다.` : `${actor}님이 ${personName(record.handlerNm)}님에게 맡겼습니다.`;
    case 'TRANSFER': return `${actor}님이 「${record.dmndCnterNm}」 창구로 넘겼습니다.`;
    case 'RELEASE': return '맡던 담당자의 계정이 지워져 접수 대기로 돌아왔습니다.';
    case 'RJCT': return `${actor}님이 반려했습니다.`;
    case 'DONE': return `${actor}님이 완료했습니다.`;
    case 'REOPEN': return `${actor}님이 다시 열었습니다.`;
    default: return `${actor}님이 취소했습니다.`;
  }
}

interface WorkRequestRecordsProps {
  request: WorkRequest;
  /** 요청이 더 보이지 않게 됐거나 창구가 바뀌었다. 상세를 다시 읽게 한다. */
  onChanged: () => void;
}

/** 요청자와 담당자가 주고받은 말과 처리 기록. 최근 것부터 보인다. */
export function WorkRequestRecords({ request, onChanged }: WorkRequestRecordsProps) {
  const { taskDmndSn } = request;
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  // 쓰기 시작할 때 보던 창구. 쓰는 사이 창구가 바뀌면 새 담당자에게 보낼지 다시 묻는다.
  const [writingTo, setWritingTo] = useState<number | null>(null);
  const eraseFlight = useSingleFlight<number>();
  const form = useAppForm(talkFormSchema, { defaultValues: { prcsCn: '' } }, { labels: LABELS });
  const saving = form.formState.isSubmitting;
  // 그리는 동안 읽어야 폼이 바뀐 사실을 센다. 이탈할 때 처음 읽으면 쓰던 말이 없다고 나온다.
  const dirty = form.formState.isDirty;
  const canWrite = canPermission(user, 'TASK_DMND_UPDATE');
  const talkable = canWrite && request.actions.includes('TALK');
  const moved = writingTo !== null && writingTo !== request.dmndCnterSn;
  useUnsavedChanges({ dirty, pending: saving });

  const query = useQuery({
    queryKey: workRequestKeys.records(taskDmndSn, page),
    queryFn: () => workRequestService.getRecords(taskDmndSn, { page, size: PAGE_SIZE }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  const { data, isError, error, isFetching, refetch } = query;
  const recovering = useQueryPageClamp({
    query, page, size: PAGE_SIZE, keyForPage: (target) => workRequestKeys.records(taskDmndSn, target), onPageChange: setPage,
  });
  // 담당에서 빠졌거나 요청이 넘어갔다. 전에 읽은 대화를 남겨 두지 않고 상세도 다시 판정받는다.
  const accessLost = isError && [403, 404].includes(getHttpStatus(error) ?? 0);
  useEffect(() => {
    if (!accessLost) return;
    queryClient.removeQueries({ queryKey: workRequestKeys.recordsRoot(taskDmndSn), type: 'inactive' });
    onChanged();
  }, [accessLost, onChanged, queryClient, taskDmndSn]);
  const refresh = async () => {
    const queryKey = workRequestKeys.recordsRoot(taskDmndSn);
    // 첫 조회가 아직 오는 중이면 다시 읽기가 그 응답을 그대로 쓴다. 저장하기 전 목록이 늦게 와 방금 남긴 말이 빠지지 않게 먼저 거둔다.
    await queryClient.cancelQueries({ queryKey });
    await queryClient.invalidateQueries({ queryKey });
  };

  const handleTalk = async ({ prcsCn }: { prcsCn: string }) => {
    if (moved || eraseFlight.isRunning()) return;
    try {
      await workRequestService.createTalk(taskDmndSn, writingTo ?? request.dmndCnterSn, prcsCn);
      form.reset({ prcsCn: '' });
      setWritingTo(null);
      toast('말을 남겼습니다.', 'success');
      setPage(1);
      await refresh();
    } catch (talkError) {
      if (!form.applyServerErrors(talkError)) toast(failureMessage(talkError, '말을 남기지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
      // 쓰던 말은 남긴 채 상세를 다시 읽어, 바뀐 창구나 더 볼 수 없게 된 사실을 보인다.
      if ([404, 409].includes(getHttpStatus(talkError) ?? 0)) onChanged();
    }
  };

  const handleErase = async (recordSn: number) => {
    await eraseFlight.runFor(recordSn, async () => {
      const ok = await confirm({
        title: '남긴 말 지우기',
        message: '이 말을 지우시겠습니까? 내용은 사라지고 지웠다는 표시만 남습니다. 되돌릴 수 없습니다.',
        variant: 'destructive',
        confirmText: '지우기',
      });
      if (!ok) return;
      try {
        await workRequestService.deleteTalk(taskDmndSn, recordSn);
        toast('말을 지웠습니다.', 'success');
        await refresh();
      } catch (eraseError) {
        toast(failureMessage(eraseError, '지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
        if (getHttpStatus(eraseError) === 404) onChanged();
      }
    });
  };

  const records = accessLost ? [] : data?.list ?? [];

  return (
    <section aria-labelledby="work-request-records-heading" className="space-y-4">
      <div className="flex items-center gap-2 border-b border-border pb-2">
        <MessageSquare className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 id="work-request-records-heading" className="text-base font-semibold">대화와 처리 기록</h2>
      </div>

      {talkable && (
        <Form {...form}>
          <form noValidate className="space-y-2" onSubmit={(event) => { void form.handleSubmit(handleTalk)(event); }}>
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField control={form.control} name="prcsCn" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.prcsCn}</FormLabel>
                <FormControl>
                  <Textarea {...field} maxLength={4000} readOnly={saving} className="min-h-20"
                    onChange={(event) => {
                      field.onChange(event);
                      if (event.target.value === '') setWritingTo(null);
                      else if (writingTo === null) setWritingTo(request.dmndCnterSn);
                    }} />
                </FormControl>
                <FormDescription>요청한 사람과 「{request.dmndCnterNm}」 창구의 담당자가 봅니다. 비밀번호나 주민등록번호는 적지 마세요.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            {moved && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/15 px-3 py-2 text-sm">
                <p>쓰는 사이 요청이 「{request.dmndCnterNm}」 창구로 넘어갔습니다. 이제 그 창구의 담당자가 이 말을 봅니다.</p>
                <Button type="button" variant="outline" size="sm" onClick={() => setWritingTo(request.dmndCnterSn)}>이 창구에 보내기</Button>
              </div>
            )}
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={saving || moved || eraseFlight.pending} aria-busy={saving || undefined}>{saving ? '남기는 중…' : '말 남기기'}</Button>
            </div>
          </form>
        </Form>
      )}

      {isError && data && !accessLost && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm">
          <p>새 기록을 불러오지 못했습니다. 보이는 것은 전에 불러온 기록입니다.</p>
          <Button type="button" variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch(); }}>다시 불러오기</Button>
        </div>
      )}
      {isError && (!data || accessLost) ? (
        <ErrorStateDisplay error={error} onRetry={() => { void refetch(); }} />
      ) : data === undefined || recovering ? (
        <p role="status" className="text-sm text-muted-foreground">기록을 불러오는 중입니다…</p>
      ) : (
        <ul aria-label="대화와 처리 기록" className="divide-y divide-border rounded-md border border-border" aria-busy={isFetching || undefined}>
          {records.map((record) => {
            const talk = record.prcsSeCd === 'TALK';
            return (
              <li key={record.taskDmndPrcsHstrySn} className="space-y-1.5 px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    {talk ? (
                      <>
                        <span className="font-semibold">{personName(record.actorNm)}</span>
                        {record.fromRequester && <Badge variant="outline" size="sm">요청자</Badge>}
                      </>
                    ) : <span className="text-foreground">{whatHappened(record)}</span>}
                    <span className="text-xs tabular-nums text-muted-foreground">{toSeoulDisplayDateTime(record.crtDt).slice(0, 16)}</span>
                  </p>
                  {canWrite && record.erasable && (
                    <Button type="button" variant="ghost" size="sm" disabled={saving || eraseFlight.pendingKey !== null}
                      aria-busy={eraseFlight.pendingKey === record.taskDmndPrcsHstrySn || undefined}
                      onClick={() => { void handleErase(record.taskDmndPrcsHstrySn); }}>
                      <Trash2 size={14} aria-hidden="true" /> 지우기
                    </Button>
                  )}
                </div>
                {record.erased ? <p className="text-sm text-muted-foreground">지운 글입니다.</p>
                  : record.prcsCn && <p className="whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">{record.prcsCn}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <PagePagination total={accessLost ? undefined : data?.total} page={page} size={PAGE_SIZE} onPageChange={setPage} />
    </section>
  );
}
