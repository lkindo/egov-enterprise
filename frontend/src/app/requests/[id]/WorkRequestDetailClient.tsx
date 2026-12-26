'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { WorkRequestAssignDialog } from '@/components/business/workrequest/WorkRequestAssignDialog';
import { WorkRequestFormDialog } from '@/components/business/workrequest/WorkRequestFormDialog';
import { WorkRequestRecords } from '@/components/business/workrequest/WorkRequestRecords';
import { WorkRequestStepDialog, type WorkRequestStep } from '@/components/business/workrequest/WorkRequestStepDialog';
import { personName, WorkRequestStatusBadge, ymdToInput } from '@/components/business/workrequest/work-request-status';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { refreshWorkRequest, workRequestKeys, workRequestService, type WorkRequest } from '@/services/business/workrequest/workRequestService';

type Dialog = { kind: 'edit' | 'assign' | WorkRequestStep; request: WorkRequest };

const moment = (value?: string | null) => (value ? toSeoulDisplayDateTime(value).slice(0, 16) : '-');

function LoadFailure({ status, retrying, onRetry, onLeave }: { status?: number; retrying: boolean; onRetry: () => void; onLeave: () => void }) {
  const gone = status === 404;
  const denied = status === 403;
  return (
    <div className="space-y-4 p-10 text-center">
      <h1 className="text-base font-semibold">
        {gone ? '요청을 볼 수 없습니다.' : denied ? '업무 요청을 볼 권한이 없습니다.' : '요청을 불러오지 못했습니다.'}
      </h1>
      <p className="text-sm text-muted-foreground">
        {gone ? '없는 요청이거나, 다른 창구로 넘어갔거나, 이 창구의 담당에서 빠졌습니다.' : denied ? '필요하면 관리자에게 권한을 요청하세요.' : '잠시 뒤 다시 시도해 주세요.'}
      </p>
      <div className="flex justify-center gap-2">
        {!gone && !denied && <Button type="button" variant="outline" disabled={retrying} onClick={onRetry}>다시 불러오기</Button>}
        <Button type="button" variant="outline" onClick={onLeave}>목록으로</Button>
      </div>
    </div>
  );
}

/** 업무 요청 상세. 할 수 있는 일은 서버가 정해 준 것만 단추로 보인다. */
export default function WorkRequestDetailClient({ taskDmndSn }: { taskDmndSn: number }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const confirm = useConfirm();
  const returnToList = useReturnToList({ fallback: '/requests', origins: ['/requests', '/requests/desk'] });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [transferred, setTransferred] = useState(false);
  const cancelFlight = useSingleFlight();
  const takeFlight = useSingleFlight();
  const busy = cancelFlight.pending || takeFlight.pending;
  const detail = useQuery({
    queryKey: workRequestKeys.detail(taskDmndSn),
    queryFn: () => workRequestService.get(taskDmndSn),
    // 알림이 바로 여는 화면이고 담당자와 요청자가 함께 고친다. 들어오거나 돌아올 때마다 다시 읽는다.
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  const refresh = useCallback(() => { void refreshWorkRequest(queryClient, taskDmndSn); }, [queryClient, taskDmndSn]);
  // 이 화면을 보는 동안 온 알림으로도 다시 읽는다. 같은 주소로 옮기면 화면이 다시 그려지지 않는다.
  useEffect(() => subscribeNotificationsChanged('center', refresh), [refresh]);
  // 넘긴 요청의 내용과 쓰던 말을 화면에서 내린 다음에 옮긴다. 남아 있으면 이탈 확인에서 머물러, 더 볼 수 없는 요청의 옛 단추를 보게 된다.
  useEffect(() => { if (transferred) router.push('/requests/desk'); }, [router, transferred]);
  const status = detail.isError ? getHttpStatus(detail.error) : undefined;
  const request = detail.data;

  if (transferred) {
    return (
      <div className="space-y-4 p-10 text-center" role="status">
        <h1 className="text-base font-semibold">요청을 넘겼습니다.</h1>
        <p className="text-sm text-muted-foreground">접수함으로 이동합니다.</p>
      </div>
    );
  }
  // 볼 수 없게 된 요청의 앞 내용을 남겨 두지 않는다. 일시적인 실패면 읽어 둔 내용을 그대로 둔다.
  if (detail.isError && (!request || status === 404 || status === 403)) {
    return <LoadFailure status={status} retrying={detail.isFetching} onRetry={() => { void detail.refetch(); }} onLeave={returnToList} />;
  }
  if (!request) {
    return (
      <div className="space-y-4 p-6 md:p-10" role="status">
        <h1 className="sr-only">업무 요청을 불러오는 중입니다</h1>
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
        <div className="h-48 animate-pulse rounded bg-muted" />
      </div>
    );
  }

  const canWrite = canPermission(user, 'TASK_DMND_UPDATE');
  const can = (action: WorkRequest['actions'][number]) => canWrite && request.actions.includes(action);
  const open = (kind: Dialog['kind']) => setDialog({ kind, request });
  const me = request.candidates.find((handler) => handler.me);
  const others = request.candidates.some((handler) => !handler.me);

  const handleTake = () => takeFlight.run(async () => {
    if (!me) return;
    try {
      await workRequestService.assign(taskDmndSn, request.version, me.picId);
      toast('요청을 맡았습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '요청을 맡지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshWorkRequest(queryClient, taskDmndSn);
    }
  });

  const openTransfer = async () => {
    const ok = !drafting || await confirm({
      title: '쓰던 말이 있습니다',
      message: '요청을 넘기면 접수함으로 이동하고, 아직 남기지 않은 쓰던 말은 사라집니다. 계속하시겠습니까?',
      variant: 'destructive',
      confirmText: '계속 넘기기',
      cancelText: '돌아가기',
    });
    if (ok) open('transfer');
  };

  const handleCancel = () => cancelFlight.run(async () => {
    const ok = await confirm({
      title: '요청 취소',
      message: '이 요청을 취소하시겠습니까? 취소한 요청은 다시 열 수 없습니다.',
      variant: 'destructive',
      confirmText: '요청 취소',
    });
    if (!ok) return;
    try {
      await workRequestService.cancel(taskDmndSn, request.version);
      toast('요청을 취소했습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '요청을 취소하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshWorkRequest(queryClient, taskDmndSn);
    }
  });

  const facts: [string, string][] = [
    ['창구', request.dmndCnterNm],
    ['요청한 사람', request.requesterDeptNm ? `${personName(request.requesterNm)} (${request.requesterDeptNm})` : personName(request.requesterNm)],
    ['담당자', request.handlerNm ?? (request.dmndSttsCd === 'WAIT' ? '아직 없음' : request.rcptDt ? '삭제된 사용자' : '없음')],
    ['요청한 때', moment(request.crtDt)],
    ['희망일', ymdToInput(request.hopeYmd) || '-'],
    ...(request.cmptnDt ? [['완료한 때', moment(request.cmptnDt)] as [string, string]] : []),
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-6 md:p-10">
      <PageBreadcrumbSlot items={[{ label: '나의 업무' }, { label: '업무 요청', href: '/requests' }, { label: '요청 상세' }]} currentLabel="요청 상세" />
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-xl font-bold wrap-anywhere">{request.dmndTtl}</h1>
          <WorkRequestStatusBadge status={request.dmndSttsCd} />
        </div>
        {canWrite && request.actions.some((action) => action !== 'TALK') && (
          <div role="group" aria-label="요청 처리" className="flex flex-wrap gap-2">
            {can('ASSIGN') && me && (
              <Button type="button" size="sm" disabled={takeFlight.pending || cancelFlight.pending} aria-busy={takeFlight.pending || undefined} onClick={() => { void handleTake(); }}>{takeFlight.pending ? '맡는 중…' : '내가 맡기'}</Button>
            )}
            {can('COMPLETE') && <Button type="button" size="sm" disabled={busy} onClick={() => open('complete')}>완료</Button>}
            {can('ASSIGN') && others && (
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => open('assign')}>{request.dmndSttsCd === 'DOING' ? '담당자 바꾸기' : '담당자 정하기'}</Button>
            )}
            {can('TRANSFER') && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { void openTransfer(); }}>다른 창구로 넘기기</Button>}
            {can('REJECT') && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => open('reject')}>반려</Button>}
            {can('REOPEN') && <Button type="button" size="sm" disabled={busy} onClick={() => open('reopen')}>다시 열기</Button>}
            {can('EDIT') && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => open('edit')}>수정</Button>}
            {can('CANCEL') && (
              <Button type="button" variant="outline" size="sm" disabled={cancelFlight.pending || takeFlight.pending} aria-busy={cancelFlight.pending || undefined} onClick={() => { void handleCancel(); }}>{cancelFlight.pending ? '취소 중…' : '요청 취소'}</Button>
            )}
          </div>
        )}
      </header>

      <dl className="grid gap-x-8 gap-y-3 rounded-md border border-border p-4 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label} className="flex gap-3">
            <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="work-request-content-heading" className="space-y-3">
        <h2 id="work-request-content-heading" className="text-base font-semibold">요청 내용</h2>
        <p className="whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">{request.dmndCn}</p>
        {request.atchFileSn != null ? <AttachmentFileList atchFileSn={request.atchFileSn} />
          : request.attached && <p className="text-sm text-muted-foreground">첨부는 요청한 사람과 창구 담당자만 열 수 있습니다.</p>}
      </section>

      <WorkRequestRecords request={request} onChanged={refresh} onDraftChange={setDrafting} />

      <Button type="button" variant="ghost" onClick={returnToList}><ArrowLeft size={16} aria-hidden="true" /> 목록으로</Button>

      {dialog?.kind === 'edit' && <WorkRequestFormDialog request={dialog.request} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'assign' && <WorkRequestAssignDialog request={dialog.request} onClose={() => setDialog(null)} />}
      {dialog && dialog.kind !== 'edit' && dialog.kind !== 'assign' && (
        <WorkRequestStepDialog step={dialog.kind} request={dialog.request} onClose={() => setDialog(null)} onTransferred={() => setTransferred(true)} />
      )}
    </div>
  );
}
