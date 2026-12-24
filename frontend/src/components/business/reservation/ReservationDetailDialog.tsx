'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { reservationKeys, reservationService, type Reservation } from '@/services/business/reservation/reservationService';
import { ReservationCancelDialog } from './ReservationCancelDialog';
import { ReservationFormDialog } from './ReservationFormDialog';
import { periodText, resourceTypeLabel } from './reservation-time';

/** 예약 하나를 보고 바꾸거나 취소한다. 열 때마다 다시 읽어 그 사이 바뀐 예약을 모르고 고치지 않는다. */
export function ReservationDetailDialog({ rsvtSn, onClose }: { rsvtSn: number; onClose: () => void }) {
  const { user } = useAuth();
  // 고치기 시작할 때 본 예약을 붙잡아 둔다. 그 사이 다시 읽은 버전으로 저장하면 남이 바꾼 것을 모르고 덮는다.
  const [acting, setActing] = useState<{ step: 'edit' | 'cancel'; reservation: Reservation } | null>(null);
  const detail = useQuery({
    queryKey: reservationKeys.detail(rsvtSn),
    queryFn: () => reservationService.get(rsvtSn),
    staleTime: 0,
    throwOnError: false,
  });
  // 다시 읽기가 실패하면 앞서 읽은 내용도 보이지 않는다. 지워졌거나 볼 수 없게 된 예약일 수 있다.
  const reservation = detail.isError ? undefined : detail.data;

  if (acting?.step === 'edit') return <ReservationFormDialog reservation={acting.reservation} onClose={onClose} />;
  if (acting) return <ReservationCancelDialog reservation={acting.reservation} onBack={() => setActing(null)} onClose={onClose} />;

  const rows: [string, string][] = reservation ? [
    ['일시', periodText(reservation.rsvtBgngDt, reservation.rsvtEndDt)],
    ['위치', reservation.rsrcPstnNm || '-'],
    ['사용 목적', reservation.rsvtNm || '-'],
    ['예약자', reservation.bkrNm || '알 수 없는 사용자'],
    ...(reservation.rsvtRtrcnDt ? [['취소한 때', toSeoulDisplayDateTime(reservation.rsvtRtrcnDt)] satisfies [string, string]] : []),
    ...(reservation.rtrcnRsn ? [['취소 사유', reservation.rtrcnRsn] satisfies [string, string]] : []),
  ] : [];

  return (
    <StandardModal
      isOpen
      onClose={onClose}
      title={reservation ? `${resourceTypeLabel(reservation.rsrcSeCd)} 예약` : '예약'}
      maxWidth="md"
      footer={(
        <>
          <Button type="button" variant="ghost" onClick={onClose}>닫기</Button>
          {reservation?.changeable && canPermission(user, 'RSVT_UPDATE') && (
            <>
              <Button type="button" variant="outline" onClick={() => setActing({ step: 'cancel', reservation })}>예약 취소</Button>
              <Button type="button" onClick={() => setActing({ step: 'edit', reservation })}>변경</Button>
            </>
          )}
        </>
      )}
    >
      {detail.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">예약을 불러오는 중입니다.</p>
      ) : !reservation ? (
        <div role="alert" className="space-y-3 text-sm">
          <p>{getHttpStatus(detail.error) === 404 ? '취소되었거나 볼 수 없는 예약입니다.' : '예약을 불러오지 못했습니다.'}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => { void detail.refetch(); }}>다시 시도</Button>
        </div>
      ) : (
        <div className="space-y-4 text-left text-sm">
          <h3 className="text-base font-semibold text-foreground">{reservation.rsrcNm}</h3>
          <dl className="space-y-2">
            {rows.map(([label, value]) => (
              <div key={label} className="grid grid-cols-[5rem_1fr] gap-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="wrap-anywhere text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </StandardModal>
  );
}
