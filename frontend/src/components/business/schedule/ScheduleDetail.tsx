'use client';

import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { useToast } from '@/app/components/ui/toast';
import { invalidateSchedules, scheduleDetailKey } from '@/app/smart-toolkit/schedule/schedule-query-keys';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { getHttpStatus, isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { getDeptSchedule, respondDeptScheduleAttendance, respondFollowingDeptScheduleAttendance } from '@/services/business/schedule/deptScheduleService';
import type { DeptSchedule, FollowingInvitation } from '@/types/business/schedule';
import { displayDate, summarizeDates } from './schedule-repeat';
import { officialScheduleLabel } from './schedule-view';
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

/** 다시 읽어도 볼 수 없는 이유. 일시적인 실패를 '삭제됨'으로 말하지 않게 이 둘만 나눈다. */
const REFUSALS: Record<number, string> = {
  403: '이 일정을 볼 권한이 없습니다.',
  404: '일정을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.',
};

interface ScheduleRead {
  schedule?: DeptSchedule;
  refusal?: string;
}

/**
 * 상세 읽기. 볼 수 없다는 답은 던지지 않고 결과로 남겨 전에 읽은 내용을 밀어낸다 — 던지면 캐시에 옛 내용이 남아, 뒤이은 읽기가 일시적으로
 * 실패했을 때 다시 보인다. 상세 화면과 수정 창이 같은 자리를 읽고 쓴다.
 */
export function scheduleDetailQuery(schdlSn: number) {
  return {
    queryKey: scheduleDetailKey(schdlSn),
    queryFn: async (): Promise<ScheduleRead> => {
      try {
        return { schedule: await getDeptSchedule(schdlSn) };
      } catch (error) {
        const refusal = REFUSALS[getHttpStatus(error)];
        if (!refusal) throw error;
        return { refusal };
      }
    },
    // 그 사이 바뀐 일시를 모른 채 답하거나 고치지 않게 열 때마다 다시 읽는다.
    staleTime: 0,
  };
}

/**
 * 일정 상세. schdlSn 이 null 이면 읽지 않는다. listed 는 목록에서 이미 읽은 행이고, 상세를 읽기 전이나 캐시에 남은 상세가 그 행보다
 * 오래됐을 때 schedule 로 대신 나간다. detail 은 상세로 읽은 것만이다.
 */
export function useScheduleDetail(schdlSn: number | null, listed?: DeptSchedule | null) {
  const { data, isError, isFetching, refetch } = useQuery({
    ...scheduleDetailQuery(schdlSn ?? 0),
    enabled: schdlSn !== null,
    // 읽지 못한 이유를 화면이 직접 안내한다.
    throwOnError: false,
  });
  const refusal = data?.refusal;
  const detail = data?.schedule && (data.schedule.version ?? 0) >= (listed?.version ?? 0) ? data.schedule : undefined;
  return { schedule: refusal ? undefined : detail ?? listed ?? undefined, detail, refusal, isError, isFetching, refetch };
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
  const togetherId = useId();
  // 이미 다르게 답해 둔 회차와 시각이 다른 회차는 서버가 싣지 않는다.
  const others = schedule.followingInvitations ?? [];
  // 고른 것은 그때 보인 일정과 회차에만 쓴다. 다시 읽어 하나라도 달라지면 풀고 새로 고르게 한다.
  const offered = JSON.stringify([schedule.schdlSn, schedule.version, schedule.myAtndRspnsCd, ...others.map((row) => [row.schdlSn, row.version, row.atndRspnsCd])]);
  const [previousOffer, setPreviousOffer] = useState(offered);
  const [together, setTogether] = useState(false);
  if (previousOffer !== offered) {
    setPreviousOffer(offered);
    setTogether(false);
  }
  const appliesToOthers = together && others.length > 0;

  const handleRespond = async (response: (typeof RESPONSES)[number]) => {
    if (pendingRef.current || (schedule.myAtndRspnsCd === response.value && !appliesToOthers)) return;
    if (typeof schedule.version !== 'number') {
      toast('일정 버전 정보를 확인할 수 없습니다. 새로고침한 뒤 다시 시도해 주세요.', 'error');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    try {
      if (appliesToOthers) {
        await respondFollowingDeptScheduleAttendance(
          schedule.schdlSn, response.value, schedule.version, (schedule.myAtndRspnsCd ?? 'WAIT') as FollowingInvitation['atndRspnsCd'], others);
        toast(`이후 일정 ${others.length}건까지 '${response.label}'으로 답했습니다.`, 'success');
      } else {
        await respondDeptScheduleAttendance(schedule.schdlSn, response.value, schedule.version);
        toast(`'${response.label}'으로 답했습니다.`, 'success');
      }
      setTogether(false);
    } catch (error) {
      if (isConflictError(error)) setTogether(false);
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
      {others.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Checkbox
              id={togetherId}
              checked={appliesToOthers}
              disabled={pending || stale}
              aria-describedby={`${togetherId}-dates`}
              onCheckedChange={(checked) => setTogether(checked === true)}
            />
            <label htmlFor={togetherId} className="text-xs text-foreground">이후 일정 {others.length}건에도 같은 답</label>
          </div>
          <p id={`${togetherId}-dates`} className="text-xs text-muted-foreground">{summarizeDates(others.map((row) => row.schdlBgngYmd))}</p>
          {appliesToOthers && others.length > 3 && (
            <ul aria-label="함께 답할 일정" tabIndex={0} className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-border px-4 py-2 text-xs text-foreground">
              {others.map((row) => <li key={row.schdlSn}>{displayDate(row.schdlBgngYmd)}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** 이후 회차는 함께 고치거나 지울 수 있는 사람의 상세에만 실린다. */
function repeatSummary({ following }: DeptSchedule): string {
  if (!following) return '반복 일정';
  return following.length > 0 ? `이후 ${following.length}건: ${summarizeDates(following.map((row) => row.schdlBgngYmd))}` : '이후 일정 없음';
}

interface ScheduleDetailProps {
  schdlSn: number;
  /** 목록에서 이미 읽은 행. 상세를 읽는 동안 먼저 보인다. */
  preview?: DeptSchedule;
}

/** 일정 상세 내용. 달력의 상세 창과 상세 화면이 함께 쓴다. */
export function ScheduleDetail({ schdlSn, preview }: ScheduleDetailProps) {
  const { schedule, detail, refusal, isError, isFetching, refetch } = useScheduleDetail(schdlSn, preview);
  const retry = (
    <Button type="button" variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch(); }}>
      다시 불러오기
    </Button>
  );

  if (refusal || (isError && !schedule)) {
    return (
      <div role="alert" className="space-y-3 py-6 text-center">
        <p className="text-sm font-bold text-muted-foreground">
          {refusal ?? '일정을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.'}
        </p>
        {!refusal && retry}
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

  const attendeeCount = detail?.attendees?.length ?? schedule.attendeeCount ?? 0;
  const facts: [string, React.ReactNode][] = [
    ['일시', <ScheduleWhen key="when" schedule={schedule} />],
    ...(schedule.repeated ? [['반복', repeatSummary(schedule)] satisfies [string, React.ReactNode]] : []),
    ['장소', schedule.schdlPlcNm || '-'],
    ['주관', officialScheduleLabel(schedule) ?? '개인 주관'],
    ['공유 범위', (schedule.schdlSeCd && SCHEDULE_SCOPE_LABEL[schedule.schdlSeCd]) || '-'],
    ['등록자', schedule.authorNm || '-'],
    ...(officialScheduleLabel(schedule) ? [['담당자', schedule.managerNm || '미지정'] satisfies [string, React.ReactNode]] : []),
    ...(hasDeliveryChannel('notification')
      ? [['미리 알림', reminderLabel(schedule.bfhdNotiSeCd, isAllDay(schedule))] satisfies [string, React.ReactNode]]
      : []),
  ];

  return (
    <div className="space-y-4 text-sm">
      {isError && (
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
          {detail?.attendees ? (
            <ul aria-label="참석자 목록" className="space-y-1">
              {detail.attendees.map((attendee) => (
                <li key={attendee.esntlId} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold text-foreground">{attendee.userNm || '알 수 없는 사용자'}</span>
                  {attendee.deptNm && <span className="text-xs text-muted-foreground">{attendee.deptNm}</span>}
                  <span className="text-xs text-muted-foreground">{attendanceLabel(attendee.atndRspnsCd)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p role={isError ? undefined : 'status'} className="text-xs text-muted-foreground">
              {isError ? '참석자를 불러오지 못했습니다.' : '참석자를 불러오는 중'}
            </p>
          )}
          {detail?.myAtndRspnsCd && <AttendanceResponseControl schedule={detail} stale={isError} />}
        </section>
      )}
    </div>
  );
}
