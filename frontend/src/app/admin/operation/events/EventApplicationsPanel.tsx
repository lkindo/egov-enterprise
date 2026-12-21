'use client';

import { useState } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { operationKeys } from '@/queries/operation-keys';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { PagePagination } from '@/components/common/PagePagination';
import {
  EVENT_APPLICATION_STATUS_LABELS,
  eventParticipationService,
  type EventApplication,
  type EventApplicationStatus,
} from '@/services/foundation/operation/eventParticipationService';

const APPLICATIONS_PAGE_SIZE = 20;

/**
 * [V2_152] 행사 신청자 관리. 행사 등록자이거나 수정 대행 권한자에게만 서버가 목록을 연다(아니면 403 을 그대로 알린다). 승인·반려는
 * 목록에서 읽은 신청 버전으로 보낸다 — 그 사이 다른 사람이 처리했으면 409 를 보이고 목록을 다시 읽는다. 승인·반려 버튼은 행사 수정
 * 권한(EVENT_UPDATE)이 있을 때만 보인다 — 표시 판정일 뿐이고 서버가 등록자·대행 권한을 다시 본다.
 */
export function EventApplicationsPanel({ evntSn, eventName }: { evntSn: number; eventName: string }) {
  const { user } = useAuth();
  const canDecide = canPermission(user, 'EVENT_UPDATE');
  const { toast } = useToast();
  const askConfirm = useConfirm();
  const queryClient = useQueryClient();
  const key = operationKeys.eventApplications(evntSn);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<EventApplicationStatus | 'ALL'>('ALL');
  const keyForPage = (next: number) => [...key, statusFilter, next] as const;
  const decisionFlight = useSingleFlight<{ sn: number; approved: boolean }>();
  // 같은 프레임의 두 번 누름도 한 번만 보낸다 — 상태 갱신은 다음 렌더에야 보이므로 ref 로 먼저 잠근다.
  const applications = useQuery({
    queryKey: keyForPage(page),
    // 같은 행사·같은 필터에서만 쪽 이동 버튼과 초점을 유지한다. 다른 행사나 이전 필터의 신청자와 처리 버튼은 이어받지 않는다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === evntSn && previousQuery?.queryKey[4] === statusFilter ? previous : undefined,
    queryFn: () => eventParticipationService.getApplications(evntSn, {
      page,
      size: APPLICATIONS_PAGE_SIZE,
      ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
    }),
    retry: false,
  });
  const recovering = useQueryPageClamp({
    query: applications, page, size: APPLICATIONS_PAGE_SIZE, keyForPage, onPageChange: setPage,
  });
  const decide = useMutation({
    mutationFn: ({ application, approved }: { application: EventApplication; approved: boolean }) => approved
      ? eventParticipationService.approve(evntSn, application.evntAplySn as number, application.version as number)
      : eventParticipationService.reject(evntSn, application.evntAplySn as number, application.version as number),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: key }),
      queryClient.invalidateQueries({ queryKey: operationKeys.openEvents }),
      queryClient.invalidateQueries({ queryKey: operationKeys.eventsRoot }),
    ]),
  });

  const run = async (application: EventApplication, approved: boolean) => {
    if (decisionFlight.isRunning() || typeof application.evntAplySn !== 'number' || typeof application.version !== 'number') return;
    const who = application.aplcntNm || application.aplcntId || '신청자';
    if (!approved && !(await askConfirm({
      title: '신청 반려', message: `${who}님의 ‘${eventName}’ 참가 신청을 반려합니다. 반려된 신청은 다시 신청할 수 없습니다.`,
      confirmText: '반려', variant: 'destructive',
    }))) return;
    await decisionFlight.runFor({ sn: application.evntAplySn, approved }, async () => {
      try {
        await decide.mutateAsync({ application, approved });
        toast(`${who}님의 신청을 ${approved ? '승인' : '반려'}했습니다.`, 'success');
      } catch (error) {
        toast(extractErrorMessage(error, '처리하지 못했습니다. 목록을 다시 확인해 주세요.'), 'error');
      }
    });
  };

  const list = applications.data?.list ?? [];
  return (
    <section aria-label={`${eventName} 신청자`} className="space-y-2 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[length:var(--font-size-body)] font-semibold text-foreground">신청자{applications.isSuccess && applications.data.total != null ? ` (${applications.data.total}명)` : ''}</h3>
        <div role="group" aria-label="신청 상태 필터" className="flex flex-wrap gap-1">
          {([['ALL', '전체'], ...Object.entries(EVENT_APPLICATION_STATUS_LABELS)] as Array<[EventApplicationStatus | 'ALL', string]>).map(([val, label]) => (
            <Button
              key={val}
              type="button"
              size="sm"
              variant={statusFilter === val ? 'default' : 'outline'}
              aria-pressed={statusFilter === val}
              onClick={() => { setStatusFilter(val); setPage(1); }}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
      {applications.isPending || recovering ? (
        <p role="status" className="text-sm text-muted-foreground">신청자를 불러오는 중입니다.</p>
      ) : applications.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p className="text-muted-foreground">{extractErrorMessage(applications.error, '신청자를 불러오지 못했습니다.')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void applications.refetch()}><RefreshCcw aria-hidden="true" /> 다시 시도</Button>
        </div>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {statusFilter === 'ALL' ? '아직 신청한 사람이 없습니다.' : '선택한 상태의 신청자가 없습니다.'}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map(application => {
            const status = application.aplySttsCd as EventApplicationStatus;
            const who = application.aplcntNm || application.aplcntId || '신청자';
            return (
              <li key={application.evntAplySn} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  {who} · {EVENT_APPLICATION_STATUS_LABELS[status] ?? status}
                  {application.aplyDt && <span className="ml-2 text-xs text-muted-foreground">신청 <time dateTime={application.aplyDt}>{toSeoulDisplayDateTime(application.aplyDt)}</time></span>}
                  {application.aplyPrcsDt && <span className="ml-2 text-xs text-muted-foreground">처리 <time dateTime={application.aplyPrcsDt}>{toSeoulDisplayDateTime(application.aplyPrcsDt)}</time></span>}
                  {application.aplyRtrcnDt && <span className="ml-2 text-xs text-muted-foreground">취소 <time dateTime={application.aplyRtrcnDt}>{toSeoulDisplayDateTime(application.aplyRtrcnDt)}</time></span>}
                </span>
                {canDecide && (status === 'APPLIED' || status === 'APPROVED') && (
                  <span className="flex gap-1">
                    {status === 'APPLIED' && (
                      <Button type="button" size="sm" variant="outline" disabled={decisionFlight.pendingKey !== null}
                        aria-busy={(decisionFlight.pendingKey !== null && decisionFlight.pendingKey.sn === application.evntAplySn && decisionFlight.pendingKey.approved) || undefined} onClick={() => void run(application, true)}>
                        <span className="sr-only">{who}</span>{' '}승인
                      </Button>
                    )}
                    <Button type="button" size="sm" variant="ghost" disabled={decisionFlight.pendingKey !== null}
                      aria-busy={(decisionFlight.pendingKey !== null && decisionFlight.pendingKey.sn === application.evntAplySn && !decisionFlight.pendingKey.approved) || undefined} onClick={() => void run(application, false)}>
                      <span className="sr-only">{who}</span>{' '}반려
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <PagePagination total={applications.data?.total ?? 0} page={page} size={APPLICATIONS_PAGE_SIZE} onPageChange={setPage} />
    </section>
  );
}
