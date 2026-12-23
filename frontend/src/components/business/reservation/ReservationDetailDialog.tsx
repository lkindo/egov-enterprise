'use client';

import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { reservationKeys, reservationService } from '@/services/business/reservation/reservationService';
import { ReservationFormDialog } from './ReservationFormDialog';
import { periodText, resourceTypeLabel } from './reservation-time';

/** 예약 하나를 보고 바꾸거나 취소한다. 열 때마다 다시 읽어 그 사이 바뀐 예약을 모르고 고치지 않는다. */
export function ReservationDetailDialog({ rsvtSn, onClose }: { rsvtSn: number; onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const reasonId = useId();
  const cancelLock = useRef(false);
  const [step, setStep] = useState<'view' | 'edit' | 'cancel'>('view');
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const detail = useQuery({
    queryKey: reservationKeys.detail(rsvtSn),
    queryFn: () => reservationService.get(rsvtSn),
    staleTime: 0,
    throwOnError: false,
  });
  const reservation = detail.data;

  const handleCancel = async () => {
    if (cancelLock.current || !reservation) return;
    if (!reservation.mine && !reason.trim()) {
      setReasonMissing(true);
      document.getElementById(reasonId)?.focus();
      return;
    }
    cancelLock.current = true;
    setPending(true);
    try {
      await reservationService.cancel(rsvtSn, reservation.version, reason.trim() || undefined);
      toast('예약을 취소했습니다.', 'success');
      onClose();
    } catch (error) {
      toast(failureMessage(error, '예약을 취소하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
      setStep('view');
    } finally {
      void queryClient.invalidateQueries({ queryKey: reservationKeys.root });
      cancelLock.current = false;
      setPending(false);
    }
  };

  if (step === 'edit' && reservation) return <ReservationFormDialog reservation={reservation} onClose={onClose} />;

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
      closeDisabled={pending}
      title={reservation ? `${resourceTypeLabel(reservation.rsrcSeCd)} 예약` : '예약'}
      maxWidth="md"
      footer={step === 'cancel' ? (
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => setStep('view')}>돌아가기</Button>
          <Button type="button" variant="destructive" disabled={pending} aria-busy={pending || undefined} onClick={() => { void handleCancel(); }}>
            {pending ? '취소 중…' : '예약 취소'}
          </Button>
        </>
      ) : (
        <>
          <Button type="button" variant="ghost" onClick={onClose}>닫기</Button>
          {reservation?.changeable && (
            <>
              <Button type="button" variant="outline" onClick={() => setStep('cancel')}>예약 취소</Button>
              <Button type="button" onClick={() => setStep('edit')}>변경</Button>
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
          {step === 'cancel' && (reservation.mine ? (
            <p>예약을 취소하면 이 시간이 바로 비고, 되돌릴 수 없습니다.</p>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor={reasonId} className="font-medium">취소 사유 <span className="text-muted-foreground">(필수)</span></label>
              <Textarea
                id={reasonId}
                value={reason}
                maxLength={500}
                disabled={pending}
                aria-invalid={reasonMissing || undefined}
                aria-describedby={`${reasonId}-help`}
                onChange={(event) => { setReason(event.target.value); setReasonMissing(false); }}
              />
              <p id={`${reasonId}-help`} className={reasonMissing ? 'text-xs text-destructive-emphasis' : 'text-xs text-muted-foreground'}>
                {reasonMissing ? '취소 사유를 입력하세요.' : '예약한 사람이 내 예약에서 이 사유를 봅니다.'}
              </p>
            </div>
          ))}
        </div>
      )}
    </StandardModal>
  );
}
