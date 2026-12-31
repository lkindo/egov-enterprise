'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { reservationKeys, reservationService, type Reservation, type TimetableRow } from '@/services/business/reservation/reservationService';
import { ReservationRequestSchema } from '@/types/generated-zod';
import { clockOf, dateOf, dayShare, resourceTypeLabel, timeOf, toMoment, toYmd } from './reservation-time';

const LABELS = { rsrcSn: '회의실·차량', rsvtNm: '사용 목적', beginDate: '시작일', beginTime: '시작 시각', endDate: '종료일', endTime: '종료 시각' };

/** 화면은 날짜와 시각을 나누어 받고 저장할 때 서버의 일시로 합친다. */
export const reservationFormSchema = ReservationRequestSchema.pick({ rsrcSn: true, rsvtNm: true }).extend({
  rsrcSn: ReservationRequestSchema.shape.rsrcSn.positive('예약할 회의실이나 차량을 선택하세요.'),
  rsvtNm: ReservationRequestSchema.shape.rsvtNm.trim().min(1, '사용 목적을 입력하세요.').max(100, '사용 목적은 100자까지 입력할 수 있습니다.'),
  beginDate: z.string().min(1, '시작일을 선택하세요.'),
  beginTime: z.string().min(1, '시작 시각을 입력하세요.'),
  endDate: z.string().min(1, '종료일을 선택하세요.'),
  endTime: z.string().min(1, '종료 시각을 입력하세요.'),
}).superRefine((values, context) => {
  if (!values.beginDate || !values.beginTime || !values.endDate || !values.endTime) return;
  if (toMoment(values.endDate, values.endTime) <= toMoment(values.beginDate, values.beginTime)) {
    context.addIssue({ code: 'custom', path: ['endTime'], message: '종료는 시작보다 늦어야 합니다. 자정을 넘기면 종료일을 다음 날로 바꾸세요.' });
  }
});
type ReservationFormValues = z.infer<typeof reservationFormSchema>;

export interface NewReservation {
  rsrcSn?: number;
  period: { beginDate: string; beginTime: string; endDate: string; endTime: string };
}

type ResourceOption = Pick<TimetableRow, 'rsrcSn' | 'usable'> & Partial<Pick<TimetableRow, 'rsrcSeCd' | 'rsrcNm'>>;

/** 마지막으로 목록에서 확인한 고른 자원. 고칠 때는 예약의 자원으로 시작한다. */
function usePickedOption(chosen: ResourceOption | undefined, reservation: Reservation | undefined): ResourceOption | undefined {
  const [picked, setPicked] = useState<ResourceOption | undefined>(() => reservation
    && { rsrcSn: reservation.rsrcSn, rsrcSeCd: reservation.rsrcSeCd, rsrcNm: reservation.rsrcNm, usable: true });
  if (chosen && chosen.rsrcSn !== picked?.rsrcSn) setPicked(chosen);
  return chosen ?? picked;
}

interface ReservationFormDialogProps {
  /** 고칠 예약. 없으면 새 예약이다. */
  reservation?: Reservation;
  /** 새 예약의 처음 값. */
  initial?: NewReservation;
  onClose: () => void;
}

/** 예약과 예약 변경. 이미 시작한 예약은 종료와 사용 목적만 바꾼다. */
export function ReservationFormDialog({ reservation, initial, onClose }: ReservationFormDialogProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const canSave = canPermission(user, reservation ? 'RSVT_UPDATE' : 'RSVT_CREATE');
  const queryClient = useQueryClient();
  const defaultValues = useMemo<ReservationFormValues>(() => (reservation
    ? {
        rsrcSn: reservation.rsrcSn,
        rsvtNm: reservation.rsvtNm ?? '',
        beginDate: dateOf(reservation.rsvtBgngDt),
        beginTime: timeOf(reservation.rsvtBgngDt),
        endDate: dateOf(reservation.rsvtEndDt),
        endTime: timeOf(reservation.rsvtEndDt),
      }
    : { rsrcSn: initial?.rsrcSn ?? 0, rsvtNm: '', beginDate: '', beginTime: '', endDate: '', endTime: '', ...initial?.period }), [reservation, initial]);
  const form = useAppForm(reservationFormSchema, { defaultValues }, { labels: LABELS });
  const [rsrcSn, beginDate] = form.watch(['rsrcSn', 'beginDate']);
  const started = reservation?.started === true;

  const timetable = useQuery({
    queryKey: reservationKeys.timetable(toYmd(beginDate)),
    queryFn: () => reservationService.getTimetable(toYmd(beginDate)),
    enabled: beginDate.length === 10,
    throwOnError: false,
  });
  const rows = timetable.data?.rows ?? [];
  const options: ResourceOption[] = rows.filter((row) => row.usable || row.rsrcSn === reservation?.rsrcSn);
  const chosen = rows.find((row) => row.rsrcSn === rsrcSn);
  // 날짜를 바꿔 다시 읽는 동안이나 읽지 못했을 때도 고른 자원을 목록에 남긴다. 고른 것이 보이지 않는데 그 자원으로 저장되지 않게 한다.
  const picked = usePickedOption(chosen, reservation);
  if (picked && picked.rsrcSn === rsrcSn && !options.some((row) => row.rsrcSn === rsrcSn)) options.unshift(picked);
  const taken = (chosen?.bookings ?? []).filter((booking) => booking.rsvtSn == null || booking.rsvtSn !== reservation?.rsvtSn)
    .map((booking) => dayShare(beginDate, booking.rsvtBgngDt, booking.rsvtEndDt));

  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);

  const handleSubmit = async (values: ReservationFormValues) => {
    if (!canSave) return;
    const body = {
      rsrcSn: values.rsrcSn,
      rsvtNm: values.rsvtNm,
      rsvtBgngDt: toMoment(values.beginDate, values.beginTime),
      rsvtEndDt: toMoment(values.endDate, values.endTime),
    };
    try {
      if (reservation) await reservationService.update(reservation.rsvtSn, { ...body, version: reservation.version });
      else await reservationService.create(body);
      toast(reservation ? '예약을 바꿨습니다.' : '예약했습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '예약하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      // 겹쳐서 거절됐을 때도 다시 읽어, 그 사이 찬 시간이 아래 안내와 시간표에 보이게 한다.
      void queryClient.invalidateQueries({ queryKey: reservationKeys.root });
    }
  };

  const dateTimeField = (name: 'beginDate' | 'beginTime' | 'endDate' | 'endTime', locked: boolean) => (
    <FormField
      control={form.control}
      name={name}
      required
      render={({ field }) => (
        <FormItem>
          <FormLabel>{LABELS[name]}</FormLabel>
          <FormControl>
            <Input {...field} type={name.endsWith('Date') ? 'date' : 'time'} disabled={locked} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );

  return (
    <StandardModal
      isOpen
      onClose={requestClose}
      closeDisabled={pending}
      title={reservation ? '예약 변경' : '예약'}
      maxWidth="lg"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
          <Button type="submit" form="reservation-form" disabled={pending || !canSave} aria-busy={pending || undefined}>
            {pending ? '저장 중…' : reservation ? '변경 저장' : '예약하기'}
          </Button>
        </>
      )}
    >
      <Form {...form}>
        <form id="reservation-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            {started && <p className="text-xs text-muted-foreground">이미 시작한 예약입니다. 종료와 사용 목적만 바꿀 수 있습니다.</p>}
            <FormField
              control={form.control}
              name="rsrcSn"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.rsrcSn}</FormLabel>
                  <FormControl>
                    <NativeSelect ref={field.ref} name={field.name} onBlur={field.onBlur} value={String(field.value)} disabled={started}
                      onChange={(event) => field.onChange(Number(event.target.value))}>
                      <option value="0">선택하세요</option>
                      {options.map((row) => (
                        <option key={row.rsrcSn} value={row.rsrcSn}>
                          {`[${resourceTypeLabel(row.rsrcSeCd)}] ${row.rsrcNm}${row.usable === false ? ' (사용 안 함)' : ''}`}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              {dateTimeField('beginDate', started)}
              {dateTimeField('beginTime', started)}
              {dateTimeField('endDate', false)}
              {dateTimeField('endTime', false)}
            </div>
            <p aria-live="polite" className="text-xs text-muted-foreground">
              {timetable.isError ? '이날의 예약을 불러오지 못했습니다. 저장할 때 겹치는지 다시 확인합니다.'
                : !chosen ? '회의실이나 차량을 고르면 시작일에 이미 예약된 시간을 보여 줍니다.'
                  : taken.length === 0 ? '시작일에 다른 예약이 없습니다.'
                    : `시작일에 이미 예약된 시간: ${taken.map(({ from, to }) => `${clockOf(from)}~${clockOf(to)}`).join(', ')}`}
            </p>
            <FormField
              control={form.control}
              name="rsvtNm"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.rsvtNm}</FormLabel>
                  <FormControl><Input {...field} maxLength={100} /></FormControl>
                  <FormDescription>예약한 사람과 예약 담당자에게만 보입니다. 다른 사람에게는 예약된 시간만 보입니다.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
