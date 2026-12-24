'use client';

import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { canPermission } from '@/lib/auth/permissions';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { reservationKeys, reservationService, type Reservation } from '@/services/business/reservation/reservationService';
import { ReservationCancelRequestSchema } from '@/types/generated-zod';
import { z } from 'zod';
import { periodText } from './reservation-time';

const LABELS = { rtrcnRsn: '취소 사유' };
const REASON = z.string().trim().max(500, '취소 사유는 500자까지 입력할 수 있습니다.');

/** 남의 예약은 왜 취소했는지 적어야 한다. 예약한 사람이 내 예약에서 그 사유를 본다. */
export const cancelFormSchema = (mine: boolean) => ReservationCancelRequestSchema.pick({ rtrcnRsn: true })
  .extend({ rtrcnRsn: mine ? REASON : REASON.min(1, '취소 사유를 입력하세요.') });

interface ReservationCancelDialogProps {
  reservation: Reservation;
  /** 취소하지 않고, 또는 그 사이 예약이 바뀌어 상세로 돌아간다. */
  onBack: () => void;
  onClose: () => void;
}

export function ReservationCancelDialog({ reservation, onBack, onClose }: ReservationCancelDialogProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const mine = reservation.mine === true;
  const schema = useMemo(() => cancelFormSchema(mine), [mine]);
  const form = useAppForm(schema, { defaultValues: { rtrcnRsn: '' } }, { labels: LABELS });
  const pending = form.formState.isSubmitting;

  const handleSubmit = async ({ rtrcnRsn }: z.infer<typeof schema>) => {
    try {
      await reservationService.cancel(reservation.rsvtSn, reservation.version, rtrcnRsn || undefined);
      toast('예약을 취소했습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '예약을 취소하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
      if ([404, 409].includes(getHttpStatus(error) ?? 0)) onBack();
    } finally {
      void queryClient.invalidateQueries({ queryKey: reservationKeys.root });
    }
  };

  return (
    <StandardModal
      isOpen
      onClose={onClose}
      closeDisabled={pending}
      title="예약 취소"
      maxWidth="md"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={onBack}>돌아가기</Button>
          <Button type="submit" form="reservation-cancel-form" variant="destructive" disabled={pending || !canPermission(user, 'RSVT_UPDATE')} aria-busy={pending || undefined}>
            {pending ? '취소 중…' : '예약 취소'}
          </Button>
        </>
      )}
    >
      <Form {...form}>
        <form id="reservation-cancel-form" noValidate className="space-y-4 text-left text-sm" onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
          <p>
            <span className="font-semibold wrap-anywhere">{reservation.rsrcNm}</span> {periodText(reservation.rsvtBgngDt, reservation.rsvtEndDt)}
          </p>
          <p>예약을 취소하면 이 시간이 바로 비고, 되돌릴 수 없습니다.</p>
          {!mine && (
            <FormField control={form.control} name="rtrcnRsn" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.rtrcnRsn}</FormLabel>
                <FormControl><Textarea {...field} maxLength={500} /></FormControl>
                <FormDescription>예약한 사람이 내 예약에서 이 사유를 봅니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          )}
        </form>
      </Form>
    </StandardModal>
  );
}
