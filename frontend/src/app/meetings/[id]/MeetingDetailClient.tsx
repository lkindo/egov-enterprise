'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check } from 'lucide-react';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { MeetingEditor } from '@/components/business/meeting/MeetingEditor';
import { MeetingReopenDialog } from '@/components/business/meeting/MeetingReopenDialog';
import { MeetingTodoButton } from '@/components/business/meeting/MeetingTodoButton';
import { MeetingStatusBadge, meetingWhen, personName, todoProgress } from '@/components/business/meeting/meeting-text';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { toDisplayYmd, toSeoulDisplayDateTime } from '@/lib/format-date';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { meetingKeys, meetingService, refreshMeetings, type Meeting, type MeetingTodo } from '@/services/business/meeting/meetingService';

const GONE: readonly (number | undefined)[] = [403, 404];
const moment = (value?: string | null) => (value ? toSeoulDisplayDateTime(value).slice(0, 16) : '');

function LoadFailure({ gone, retrying, onRetry, onLeave }: { gone: boolean; retrying: boolean; onRetry: () => void; onLeave: () => void }) {
  return (
    <div className="space-y-4 p-10 text-center">
      <h1 className="text-base font-semibold">{gone ? '회의록을 볼 수 없습니다.' : '회의록을 불러오지 못했습니다.'}</h1>
      <p className="text-sm text-muted-foreground">{gone ? '없는 회의록이거나, 참석자가 아닙니다.' : '잠시 뒤 다시 시도해 주세요.'}</p>
      <div className="flex justify-center gap-2">
        {!gone && <Button type="button" variant="outline" disabled={retrying} onClick={onRetry}>다시 불러오기</Button>}
        <Button type="button" variant="outline" onClick={onLeave}>목록으로</Button>
      </div>
    </div>
  );
}

/** 회의록 하나. 작성 중이면 쓴 사람이 고치고, 확정되면 참석자가 확인하고 맡은 일을 끝낸다. */
export default function MeetingDetailClient({ mtgSn }: { mtgSn: number }) {
  const queryClient = useQueryClient();
  const returnToList = useReturnToList({ fallback: '/meetings', origins: ['/meetings'] });
  const [removed, setRemoved] = useState(false);
  const detail = useQuery({
    queryKey: meetingKeys.detail(mtgSn),
    // 볼 수 없게 된 회의록은 값(null)으로 남긴다. 오류로 두면 그 뒤에 잠시 읽지 못했을 때 앞서 읽은 내용이 다시 나온다.
    queryFn: () => meetingService.get(mtgSn).catch((error: unknown) => {
      if (GONE.includes(getHttpStatus(error))) return null;
      throw error;
    }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
    enabled: !removed,
  });
  useEffect(() => subscribeNotificationsChanged('center', () => { void refreshMeetings(queryClient); }), [queryClient]);
  const meeting = detail.data;

  if (meeting === null || (detail.isError && !meeting)) {
    return <LoadFailure gone={meeting === null} retrying={detail.isFetching} onRetry={() => { void detail.refetch(); }} onLeave={returnToList} />;
  }
  if (!meeting || removed) {
    return (
      <div className="space-y-4 p-6 md:p-10" role="status">
        <h1 className="sr-only">{removed ? '회의록을 지웠습니다. 목록으로 이동합니다.' : '회의록을 불러오는 중입니다'}</h1>
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
        <div className="h-48 animate-pulse rounded bg-muted" />
      </div>
    );
  }

  return <LoadedMeeting key={mtgSn} meeting={meeting} onLeave={returnToList} onRemoved={() => { setRemoved(true); returnToList(); }} />;
}

/** 읽은 회의록. 편집을 시작하면 그때의 회의록을 붙들어, 다른 화면에서 저장하거나 확정해도 쓰던 내용이 사라지지 않게 한다. */
function LoadedMeeting({ meeting, onLeave, onRemoved }: { meeting: Meeting; onLeave: () => void; onRemoved: () => void }) {
  // 내용이 하나도 없는 내 회의록은 바로 편집기로 연다.
  const [editing, setEditing] = useState<Meeting | null>(() => (
    meeting.actions.includes('EDIT') && meeting.agendas.length === 0 && meeting.todos.length === 0 && meeting.attendees.length === 0 ? meeting : null
  ));
  const facts: [string, string][] = [
    ['때', meetingWhen(meeting)],
    ['장소', meeting.mtgPlcNm || '-'],
    ['쓴 사람', personName(meeting.authorNm)],
    ...(meeting.cfmtnDt ? [['확정', `${moment(meeting.cfmtnDt)}${meeting.cfmtnCycl > 1 ? ` (${meeting.cfmtnCycl}번째)` : ''}`] as [string, string]] : []),
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-6 md:p-10">
      <PageBreadcrumbSlot items={[{ label: '나의 업무' }, { label: '회의록', href: '/meetings' }, { label: '회의록 상세' }]} currentLabel="회의록 상세" />
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-xl font-bold wrap-anywhere">{meeting.mtgNm}</h1>
          <MeetingStatusBadge status={meeting.mtgSttsCd} />
        </div>
        {!editing && <MeetingActions meeting={meeting} onEdit={() => setEditing(meeting)} onRemoved={onRemoved} />}
      </header>

      {editing ? <MeetingEditor meeting={editing} latest={meeting} onDone={() => setEditing(null)} />
        : <MeetingBody meeting={meeting} facts={facts} canMakeJob={meeting.actions.includes('MAKE_JOB')} />}

      {!editing && <Button type="button" variant="ghost" onClick={onLeave}><ArrowLeft size={16} aria-hidden="true" /> 목록으로</Button>}
    </div>
  );
}

/** 지금 이 사람이 할 수 있는 일. 무엇을 할 수 있는지는 서버가 정해 주고, 화면을 연 뒤 권한을 잃었으면 쓰기 단추를 감춘다. */
function MeetingActions({ meeting, onEdit, onRemoved }: { meeting: Meeting; onEdit: () => void; onRemoved: () => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const [reopening, setReopening] = useState(false);
  const confirming = useSingleFlight();
  const acknowledging = useSingleFlight();
  const removing = useSingleFlight();
  const can = (action: Meeting['actions'][number]) => meeting.actions.includes(action)
    && (action === 'ACKNOWLEDGE' || canPermission(user, action === 'DELETE' ? 'MTG_DELETE' : 'MTG_UPDATE'));
  const confirmable = meeting.attendees.length > 0 && meeting.agendas.length > 0;
  const handleConfirm = () => confirming.run(async () => {
    if (!await confirm({
      title: '회의록 확정', confirmText: '확정',
      message: `${hasDeliveryChannel('notification') ? '회의록을 볼 수 있는 참석자에게 알리고 ' : ''}내용과 첨부를 고정합니다. 고치려면 사유를 적어 다시 열어야 합니다.`,
    })) return;
    try {
      await meetingService.confirm(meeting.mtgSn, meeting.version);
      toast('회의록을 확정했습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '회의록을 확정하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshMeetings(queryClient);
    }
  });
  const handleAcknowledge = () => acknowledging.run(async () => {
    try {
      await meetingService.acknowledge(meeting.mtgSn, meeting.cfmtnCycl);
      toast('확인했다고 남겼습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '확인을 남기지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshMeetings(queryClient);
    }
  });
  const handleRemove = () => removing.run(async () => {
    if (!await confirm({ title: '회의록 삭제', message: '이 회의록과 첨부를 지웁니다. 되돌릴 수 없습니다.', confirmText: '삭제', variant: 'destructive' })) return;
    try {
      await meetingService.remove(meeting.mtgSn, meeting.version);
      toast('회의록을 지웠습니다.', 'success');
      void queryClient.invalidateQueries({ queryKey: meetingKeys.list });
      onRemoved();
    } catch (error) {
      toast(failureMessage(error, '회의록을 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
      await refreshMeetings(queryClient);
    }
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {can('ACKNOWLEDGE') && <Button type="button" size="sm" disabled={acknowledging.pending} aria-busy={acknowledging.pending || undefined} onClick={() => { void handleAcknowledge(); }}><Check size={16} aria-hidden="true" /> 읽고 확인함</Button>}
      {can('EDIT') && <Button type="button" size="sm" variant="outline" disabled={confirming.pending || removing.pending} onClick={onEdit}>고치기</Button>}
      {can('CONFIRM') && (
        <Button type="button" size="sm" disabled={!confirmable || confirming.pending || removing.pending} aria-busy={confirming.pending || undefined} aria-describedby={confirmable ? undefined : 'meeting-confirm-guide'} onClick={() => { void handleConfirm(); }}>확정</Button>
      )}
      {can('REOPEN') && <Button type="button" size="sm" variant="outline" onClick={() => setReopening(true)}>다시 열기</Button>}
      {can('DELETE') && <Button type="button" size="sm" variant="outline" disabled={removing.pending || confirming.pending} aria-busy={removing.pending || undefined} onClick={() => { void handleRemove(); }}>삭제</Button>}
      {can('CONFIRM') && !confirmable && <p id="meeting-confirm-guide" className="text-sm text-muted-foreground">참석자와 안건을 하나 이상 적으면 확정할 수 있습니다.</p>}
      {reopening && <MeetingReopenDialog meeting={meeting} onClose={() => setReopening(false)} />}
    </div>
  );
}

function MeetingBody({ meeting, facts, canMakeJob }: { meeting: Meeting; facts: [string, string][]; canMakeJob: boolean }) {
  const confirmed = meeting.mtgSttsCd === 'CFMTN';
  return (
    <>
      <dl className="grid gap-x-8 gap-y-3 rounded-md border border-border p-4 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label} className="flex gap-3">
            <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <section aria-labelledby="meeting-attendees" className="space-y-3">
        <h2 id="meeting-attendees" className="text-base font-semibold">{`참석자 (${meeting.attendees.length}명)`}</h2>
        {meeting.attendees.length === 0 ? <p className="text-sm text-muted-foreground">아직 적지 않았습니다.</p> : (
          <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {meeting.attendees.map((attendee) => (
              <li key={attendee.esntlId}>
                {personName(attendee.userNm)}{attendee.ognzNm && <span className="text-muted-foreground"> {attendee.ognzNm}</span>}
                {confirmed && <span className="text-muted-foreground">{attendee.idntyDt ? ` · 확인 ${moment(attendee.idntyDt)}` : ' · 확인 전'}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="meeting-agendas" className="space-y-4">
        <h2 id="meeting-agendas" className="text-base font-semibold">{`안건 (${meeting.agendas.length}개)`}</h2>
        {meeting.agendas.length === 0 ? <p className="text-sm text-muted-foreground">아직 적지 않았습니다.</p> : (
          <ol className="space-y-5">
            {meeting.agendas.map((agenda, index) => (
              <li key={index} className="space-y-1.5">
                <h3 className="text-sm font-semibold wrap-anywhere">{`${index + 1}. ${agenda.agndNm}`}</h3>
                <p className="whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">{agenda.agndCn || <span className="text-muted-foreground">내용을 적지 않았습니다.</span>}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
      <section aria-labelledby="meeting-todos" className="space-y-3">
        <h2 id="meeting-todos" className="text-base font-semibold">{`할 일 (${meeting.todos.length}개)`}</h2>
        {meeting.todos.length === 0 ? <p className="text-sm text-muted-foreground">맡긴 일이 없습니다.</p> : (
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {meeting.todos.map((todo) => <TodoRow key={todo.mtgTodoSn} todo={todo} meeting={meeting} canMakeJob={canMakeJob} />)}
          </ul>
        )}
      </section>
      {(meeting.atchFileSn != null || meeting.attached) && (
        <section aria-labelledby="meeting-files" className="space-y-3">
          <h2 id="meeting-files" className="text-base font-semibold">첨부파일</h2>
          {meeting.atchFileSn != null ? <AttachmentFileList atchFileSn={meeting.atchFileSn} /> : <p className="text-sm text-muted-foreground">첨부는 쓴 사람과 참석자만 열 수 있습니다.</p>}
        </section>
      )}
      {meeting.changes.length > 0 && (
        <section aria-labelledby="meeting-changes" className="space-y-3">
          <h2 id="meeting-changes" className="text-base font-semibold">기록</h2>
          <ul className="space-y-2 text-sm">
            {meeting.changes.map((change) => (
              <li key={`${change.chgTypeCd}-${change.cfmtnCycl}`} className="wrap-anywhere">
                <span className="tabular-nums text-muted-foreground">{moment(change.crtDt)}</span> {personName(change.actorNm)} · {change.chgTypeCd === 'CFMTN' ? '확정' : `다시 엶: ${change.chgRsn}`}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function TodoRow({ todo, meeting, canMakeJob }: { todo: MeetingTodo; meeting: Meeting; canMakeJob: boolean }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const making = useSingleFlight();
  const confirmed = meeting.mtgSttsCd === 'CFMTN';
  const handleMakeJob = () => making.run(async () => {
    if (!await confirm({
      title: '부서 업무로 만들기', confirmText: '업무로 만들기',
      message: `업무명은 ‘${todo.todoNm}’, 업무 내용은 회의 제목과 날짜입니다. 부서 업무는 회의에 오지 않은 관리자도 볼 수 있고, 업무함에 넣으면 그 부서 사람에게도 보입니다. 논의 내용과 첨부는 옮기지 않습니다.`,
    })) return;
    try {
      await meetingService.createDeptJob(meeting.mtgSn, todo.mtgTodoSn, meeting.cfmtnCycl);
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      toast('부서 업무로 만들었습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '부서 업무로 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshMeetings(queryClient);
    }
  });
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <p className="font-medium wrap-anywhere">{todo.todoNm}</p>
        <p className="text-muted-foreground">{personName(todo.picNm)}{todo.ddlnYmd && ` · ${toDisplayYmd(todo.ddlnYmd)}까지`} · {todo.job?.deptTaskSn
          ? <Link href={`/smart-toolkit/dept-job/${todo.job.deptTaskSn}`} className="text-primary underline-offset-4 hover:underline">{todoProgress(todo)}</Link> : todoProgress(todo)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {confirmed && todo.mine && <MeetingTodoButton todo={todo} mtgSn={meeting.mtgSn} cfmtnCycl={meeting.cfmtnCycl} />}
        {canMakeJob && canPermission(user, 'MTG_UPDATE') && !todo.job?.present && !todo.cmptnDt && todo.picId && (
          <Button type="button" variant="outline" size="sm" disabled={making.pending} aria-busy={making.pending || undefined} onClick={() => { void handleMakeJob(); }}><span className="sr-only">{todo.todoNm}</span> 업무로 만들기</Button>
        )}
      </div>
    </li>
  );
}
