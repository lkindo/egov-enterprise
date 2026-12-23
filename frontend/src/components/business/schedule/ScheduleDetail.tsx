'use client';

import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { useToast } from '@/app/components/ui/toast';
import { invalidateSchedules, scheduleDetailKey } from '@/app/smart-toolkit/schedule/schedule-query-keys';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { getDeptSchedule, respondDeptScheduleAttendance } from '@/services/business/schedule/deptScheduleService';
import type { DeptSchedule } from '@/types/business/schedule';
import { SCHEDULE_SCOPE_LABEL, attendanceLabel, isAllDay, reminderLabel, scheduleWhenLines } from './schedule-time';

/** 일정의 일시 두 줄. 목록과 상세가 같은 표기를 쓴다. */
export function ScheduleWhen({ schedule }: { schedule: DeptSchedule }) {
  const [first, second] = scheduleWhenLines(schedule);
  return (
    <span className="font-mono text-xs">
      <span className="block whitespace-nowrap">{first}</span>
      <span className="block whitespace-nowrap">{second}</span>
    </span>
  );
}

/** 내 참석 응답 표지. 참석자가 아니면 보이지 않는다. */
export function MyAttendanceBadge({ schedule }: { schedule: DeptSchedule }) {
  const label = attendanceLabel(schedule.myAtndRspnsCd);
  if (!label) return null;
  return <Badge variant={schedule.myAtndRspnsCd === 'DECLINE' ? 'outline' : 'secondary'} className="text-xs">{label}</Badge>;
}

/** 상세를 읽지 못한 이유. 일시적인 실패를 '삭제됨'으로 말하지 않는다. */
function scheduleLoadFailure(error: unknown): { message: string; retryable: boolean } {
  const status = getHttpStatus(error);
  if (status === 404) return { message: '일정을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.', retryable: false };
  if (status === 403) return { message: '이 일정을 볼 권한이 없습니다.', retryable: false };
  return { message: '일정을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.', retryable: true };
}

/** 일정 상세를 읽는다. 볼 수 없게 됐거나 지워진 일정은 전에 읽은 내용도 돌려주지 않는다(unavailable). schdlSn 이 null 이면 읽지 않는다. */
export function useScheduleDetail(schdlSn: number | null) {
  const { data, error, isError, isFetching, refetch } = useQuery({
    queryKey: scheduleDetailKey(schdlSn ?? 0),
    queryFn: () => getDeptSchedule(schdlSn ?? 0),
    enabled: schdlSn !== null,
    // 볼 수 없거나 지운 일정을 화면이 직접 안내한다.
    throwOnError: false,
  });
  const failure = isError ? scheduleLoadFailure(error) : null;
  const unavailable = failure !== null && !failure.retryable;
  return { schedule: unavailable ? undefined : data, failure, unavailable, isFetching, refetch };
}

const RESPONSES = [{ value: 'ACCEPT', label: '참석' }, { value: 'DECLINE', label: '불참' }] as const;

/** stale 이면 최신 일시를 확인하지 못한 것이라 답을 받지 않는다. */
function AttendanceResponseControl({ schedule, stale }: { schedule: DeptSchedule; stale: boolean }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const labelId = useId();
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);

  const handleRespond = async (response: (typeof RESPONSES)[number]) => {
    if (pendingRef.current || schedule.myAtndRspnsCd === response.value) return;
    if (typeof schedule.version !== 'number') {
      toast('일정 버전 정보를 확인할 수 없습니다. 새로고침한 뒤 다시 시도해 주세요.', 'error');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    try {
      await respondDeptScheduleAttendance(schedule.schdlSn, response.value, schedule.version);
      toast(`'${response.label}'으로 답했습니다.`, 'success');
    } catch (error) {
      toast(failureMessage(error, '참석 여부를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      // 실패해도 다시 읽는다 — 그 사이 일시가 바뀌었으면(409) 새 일시를 보고 답해야 한다.
      await invalidateSchedules(queryClient);
      pendingRef.current = false;
      setPending(false);
    }
  };

  if (!canPermission(user, 'SCHEDULE_UPDATE')) {
    return (
      <p className="text-xs text-muted-foreground">
        참석 여부를 답하려면 일정 수정 권한이 필요합니다. 필요하면 시스템 관리자에게 문의해 주세요.
      </p>
    );
  }
  return (
    <div className="space-y-1.5">
      <p id={labelId} className="text-xs font-bold text-muted-foreground">내 참석 여부</p>
      <div role="group" aria-labelledby={labelId} aria-busy={pending || undefined} className={SEGMENT_LIST_CLASS}>
        {RESPONSES.map((response) => (
          <button
            key={response.value}
            type="button"
            aria-pressed={schedule.myAtndRspnsCd === response.value}
            disabled={pending || stale}
            onClick={() => { void handleRespond(response); }}
            className={segmentItemClass(schedule.myAtndRspnsCd === response.value)}
          >
            {response.label}
          </button>
        ))}
      </div>
    </div>
  );
}

interface ScheduleDetailProps {
  schdlSn: number;
  /** 목록에서 이미 읽은 행. 상세를 읽는 동안 먼저 보인다. */
  preview?: DeptSchedule;
}

/** 일정 상세 내용. 달력의 상세 창과 상세 화면이 함께 쓴다. */
export function ScheduleDetail({ schdlSn, preview }: ScheduleDetailProps) {
  const { schedule: data, failure, unavailable, refetch, isFetching } = useScheduleDetail(schdlSn);
  const retry = (
    <Button type="button" variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch(); }}>
      다시 불러오기
    </Button>
  );
  const schedule = data ?? preview;

  if (failure && (unavailable || !schedule)) {
    return (
      <div role="alert" className="space-y-3 py-6 text-center">
        <p className="text-sm font-bold text-muted-foreground">{failure.message}</p>
        {failure.retryable && retry}
      </div>
    );
  }
  if (!schedule) {
    return (
      <div role="status" className="space-y-3">
        <span className="sr-only">일정을 불러오는 중</span>
        <div aria-hidden="true" className="h-16 animate-pulse rounded bg-muted" />
        <div aria-hidden="true" className="h-24 animate-pulse rounded bg-muted" />
      </div>
    );
  }

  const attendeeCount = data?.attendees?.length ?? schedule.attendeeCount ?? 0;
  const facts: [string, React.ReactNode][] = [
    ['일시', <ScheduleWhen key="when" schedule={schedule} />],
    ['장소', schedule.schdlPlcNm || '-'],
    ['공유 범위', (schedule.schdlSeCd && SCHEDULE_SCOPE_LABEL[schedule.schdlSeCd]) || '-'],
    ['등록자', schedule.authorNm || '-'],
    ...(hasDeliveryChannel('notification')
      ? [['미리 알림', reminderLabel(schedule.bfhdNotiSeCd, isAllDay(schedule))] satisfies [string, React.ReactNode]]
      : []),
  ];

  return (
    <div className="space-y-4 text-sm">
      {data && failure && (
        <div role="alert" className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-xs text-foreground">
          <p>최신 일정을 불러오지 못해 전에 읽은 내용을 보이고 있습니다. 다시 불러온 뒤 확인해 주세요.</p>
          {retry}
        </div>
      )}
      <dl className="grid gap-3 border-b border-border pb-3 sm:grid-cols-2">
        {facts.map(([term, value]) => (
          <div key={term}>
            <dt className="text-xs font-bold text-muted-foreground">{term}</dt>
            <dd className="mt-0.5 text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <span className="text-xs font-bold text-muted-foreground">내용</span>
        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-foreground">
          {schedule.schdlCn?.trim() || '등록된 내용이 없습니다.'}
        </p>
      </div>
      <AttachmentFileList atchFileSn={schedule.atchFileSn} />
      {attendeeCount > 0 && (
        <section aria-label="참석자" className="space-y-3 border-t border-border pt-3">
          <h3 className="text-xs font-bold text-muted-foreground">참석자 ({attendeeCount}명)</h3>
          {data?.attendees ? (
            <ul aria-label="참석자 목록" className="space-y-1">
              {data.attendees.map((attendee) => (
                <li key={attendee.esntlId} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold text-foreground">{attendee.userNm || '알 수 없는 사용자'}</span>
                  {attendee.deptNm && <span className="text-xs text-muted-foreground">{attendee.deptNm}</span>}
                  <span className="text-xs text-muted-foreground">{attendanceLabel(attendee.atndRspnsCd)}</span>
                </li>
              ))}
            </ul>
          ) : failure ? (
            <div role="alert" className="space-y-2 text-xs text-muted-foreground">
              <p>참석자를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.</p>
              {retry}
            </div>
          ) : (
            <p role="status" className="text-xs text-muted-foreground">참석자를 불러오는 중</p>
          )}
          {data?.myAtndRspnsCd && <AttendanceResponseControl schedule={data} stale={failure !== null} />}
        </section>
      )}
    </div>
  );
}
