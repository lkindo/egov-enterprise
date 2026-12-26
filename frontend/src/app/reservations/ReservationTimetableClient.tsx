'use client';

import { useRef, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { PageHeader } from '@/app/components/layout/page-header';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { ReservationDetailDialog } from '@/components/business/reservation/ReservationDetailDialog';
import { ReservationFormDialog, type NewReservation } from '@/components/business/reservation/ReservationFormDialog';
import { ReservationNav } from '@/components/business/reservation/ReservationNav';
import {
  RESOURCE_TYPES,
  clockOf,
  dayShare,
  defaultPeriod,
  displayDate,
  periodText,
  resourceTypeLabel,
  shiftDate,
  toDate,
  toYmd,
} from '@/components/business/reservation/reservation-time';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { getTodayYmd } from '@/lib/date/today-ymd';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { cn } from '@/lib/utils';
import { reservationKeys, reservationService, type TimetableBooking, type TimetableRow } from '@/services/business/reservation/reservationService';

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21];
const TYPE_FILTERS = [{ value: '', label: '전체' }, ...RESOURCE_TYPES] as const;
const TIMETABLE_DEFAULTS = { type: '' };

/** 볼 수 있는 사람에게만 예약자와 목적이 실려 온다. 나머지는 예약된 시간만 보인다. */
function bookingLabel(booking: TimetableBooking): string {
  if (booking.mine) return `내 예약 · ${booking.rsvtNm ?? ''}`;
  if (booking.rsvtSn == null) return '예약됨';
  return [booking.bkrNm || '알 수 없는 사용자', booking.deptNm, booking.rsvtNm].filter(Boolean).join(' · ');
}

function BookingItem({ date, booking, onOpen }: { date: string; booking: TimetableBooking; onOpen: (rsvtSn: number) => void }) {
  const { from, to } = dayShare(date, booking.rsvtBgngDt, booking.rsvtEndDt);
  const { rsvtSn } = booking;
  const label = bookingLabel(booking);
  // 넓은 화면의 짧은 막대에서는 글이 잘린다. 여러 날 예약도 여기서 전체 기간을 읽는다.
  const title = `${periodText(booking.rsvtBgngDt, booking.rsvtEndDt)} ${label}`;
  const body = (
    <>
      <span className="font-mono text-xs">{`${clockOf(from)}~${clockOf(to)}`}</span> <span>{label}</span>
    </>
  );
  const look = cn(
    'block w-full wrap-anywhere rounded border px-2 py-1.5 text-left text-xs lg:h-full lg:truncate lg:px-1.5 lg:py-1',
    booking.mine ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-muted text-foreground',
  );
  return (
    <li
      // 넓은 화면에서는 시간 자리에 놓인 막대, 좁은 화면에서는 시간 순 목록이다. 요소는 하나다.
      style={{ '--from': `${(from / 1440) * 100}%`, '--span': `${((to - from) / 1440) * 100}%` } as CSSProperties}
      className="lg:absolute lg:inset-y-1 lg:left-[var(--from)] lg:w-[var(--span)]"
    >
      {rsvtSn == null
        ? <span className={look} title={title}>{body}</span>
        : (
          <button type="button" title={title} className={cn(look, 'hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring')} onClick={() => onOpen(rsvtSn)}>
            {body}
          </button>
        )}
    </li>
  );
}

function ResourceRow({ row, date, onOpen, onBook }: { row: TimetableRow; date: string; onOpen: (rsvtSn: number) => void; onBook?: () => void }) {
  return (
    <li aria-label={row.rsrcNm} className="grid gap-2 border-b border-border py-3 last:border-b-0 lg:grid-cols-[14rem_1fr] lg:items-center lg:gap-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="wrap-anywhere text-sm font-semibold text-foreground">{row.rsrcNm}</h3>
          <p className="text-xs text-muted-foreground">
            {[resourceTypeLabel(row.rsrcSeCd), row.rsrcPstnNm, row.actcNope ? `${row.actcNope}명` : null].filter(Boolean).join(' · ')}
          </p>
          {row.rsrcExpln && <p className="line-clamp-2 text-xs text-muted-foreground">{row.rsrcExpln}</p>}
        </div>
        {!row.usable ? <Badge variant="outline">예약 안 받음</Badge> : onBook && (
          <Button type="button" variant="outline" size="sm" onClick={onBook}><span className="sr-only">{row.rsrcNm}</span> 예약</Button>
        )}
      </div>
      <div className="lg:relative lg:h-12 lg:rounded lg:border lg:border-border lg:bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px)] lg:bg-[length:12.5%_100%]">
        {row.bookings.length === 0
          ? <p className="text-xs text-muted-foreground lg:absolute lg:inset-0 lg:grid lg:place-items-center">이날 예약이 없습니다.</p>
          : (
            <ul aria-label={`${row.rsrcNm} 예약`} className="space-y-1 lg:space-y-0">
              {row.bookings.map((booking) => (
                <BookingItem key={`${booking.rsvtBgngDt}-${booking.rsvtEndDt}`} date={date} booking={booking} onOpen={onOpen} />
              ))}
            </ul>
          )}
      </div>
    </li>
  );
}

/** 하루의 회의실·차량 시간표. */
export default function ReservationTimetableClient({ todayYmd }: { todayYmd: string }) {
  const { user } = useAuth();
  const canBook = canPermission(user, 'RSVT_CREATE');
  const canManageResources = canOpenPage(user, '/admin/operation/resources');
  const [date, setDate] = useState(toDate(todayYmd));
  const allTypeButtonRef = useRef<HTMLButtonElement>(null);
  const [listState, updateListState] = useSessionListState('reservation-timetable', TIMETABLE_DEFAULTS);
  const type = listState.type === 'ROOM' || listState.type === 'VHCL' ? listState.type : '';
  const [openSn, setOpenSn] = useState<number | null>(null);
  const [creating, setCreating] = useState<NewReservation | null>(null);
  const timetable = useQuery({
    queryKey: reservationKeys.timetable(toYmd(date)),
    queryFn: () => reservationService.getTimetable(toYmd(date)),
    // 다른 사람이 계속 예약하므로 화면에 들어오거나 돌아올 때마다 다시 읽는다.
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  const allRows = timetable.data?.rows ?? [];
  const rows = allRows.filter((row) => !type || row.rsrcSeCd === type);
  // 화면을 켜 둔 채 자정이 지날 수 있어 누를 때 오늘을 다시 센다.
  const book = (rsrcSn?: number) => {
    const today = toDate(getTodayYmd());
    setCreating({ rsrcSn, period: defaultPeriod(date < today ? today : date, today) });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        className="mb-0"
        title="회의실·차량 예약"
        breadcrumbs={[{ label: '나의 업무' }, { label: '회의실·차량 예약' }]}
        actions={canBook ? <Button type="button" size="sm" onClick={() => book()}><Plus size={16} aria-hidden="true" /> 예약</Button> : undefined}
      />
      <div data-testid="work-list-navigation">
        <ReservationNav current="/reservations" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="icon" aria-label="이전 날" onClick={() => setDate(shiftDate(date, -1))}><ChevronLeft size={16} aria-hidden="true" /></Button>
          <Input type="date" aria-label="조회할 날짜" className="w-40" value={date} onChange={(event) => { if (event.target.value) setDate(event.target.value); }} />
          <Button type="button" variant="outline" size="icon" aria-label="다음 날" onClick={() => setDate(shiftDate(date, 1))}><ChevronRight size={16} aria-hidden="true" /></Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setDate(toDate(getTodayYmd()))}>오늘</Button>
        </div>
        <div role="group" aria-label="구분" className={SEGMENT_LIST_CLASS}>
          {TYPE_FILTERS.map((option) => (
            <button
              key={option.value}
              ref={option.value === '' ? allTypeButtonRef : undefined}
              type="button"
              aria-pressed={type === option.value}
              className={segmentItemClass(type === option.value)}
              onClick={() => updateListState({ type: option.value })}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <section aria-labelledby="timetable-date" aria-busy={timetable.isFetching || undefined} className="rounded-md border border-border bg-card px-4 pb-2 pt-4">
        <h2 id="timetable-date" aria-live="polite" className="text-base font-semibold text-foreground">{displayDate(date)}</h2>
        {timetable.isPending ? (
          <p role="status" className="py-6 text-sm text-muted-foreground">시간표를 불러오는 중입니다.</p>
        ) : timetable.isError ? (
          <div role="alert" className="space-y-2 py-6 text-sm">
            <p>시간표를 불러오지 못했습니다.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => { void timetable.refetch(); }}>다시 시도</Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="space-y-3 py-6">
            <p className="text-sm text-muted-foreground">
              {type ? `등록된 ${resourceTypeLabel(type)}이 없습니다.` : '예약할 회의실이나 차량이 아직 등록되지 않았습니다.'}
              {canManageResources && <> <Link href="/admin/operation/resources" className="text-primary underline underline-offset-4">예약 자원 관리</Link>에서 등록하세요.</>}
            </p>
            {type !== '' && allRows.length > 0 && (
              <EmptyRecoveryBar
                actions={[{ id: 'show-all-types', label: '전체 구분 보기', onClick: () => updateListState({ type: '' }) }]}
                focusTargetRef={allTypeButtonRef}
              />
            )}
          </div>
        ) : (
          <>
            <div aria-hidden="true" className="hidden pt-3 lg:grid lg:grid-cols-[14rem_1fr] lg:gap-4">
              <span />
              <div className="flex text-xs text-muted-foreground">
                {HOURS.map((hour) => <span key={hour} className="w-[12.5%]">{`${hour}시`}</span>)}
              </div>
            </div>
            <ul aria-label="회의실·차량">
              {rows.map((row) => (
                <ResourceRow key={row.rsrcSn} row={row} date={date} onOpen={setOpenSn} onBook={canBook ? () => book(row.rsrcSn) : undefined} />
              ))}
            </ul>
          </>
        )}
      </section>
      {openSn !== null && <ReservationDetailDialog key={openSn} rsvtSn={openSn} onClose={() => setOpenSn(null)} />}
      {creating && <ReservationFormDialog initial={creating} onClose={() => setCreating(null)} />}
    </div>
  );
}
