'use client';

import { useMemo } from 'react';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { fromDateInputValue, parseStorageYmd, toDateInputValue, todayStorageYmd, toStorageYmd } from '@/lib/format-date';
import { failureMessage } from '@/lib/safe-error-log';
import { accessReviewService, type AccessReviewDetail } from '@/services/foundation/system/AccessReviewAdminService';
import { StartPrivacyReviewSchema } from '@/types/generated-zod';

const LABELS = { name: '점검 이름', fromYmd: '기간의 첫날', toYmd: '기간의 마지막 날' };
const MAX_MONTHS = 3;

/** 하루나 몇 달을 옮긴 날짜(yyyyMMdd). 그 달에 없는 날은 그 달의 마지막 날이다(서버의 날짜 계산과 같다). */
export function shiftYmd(ymd: string, { months = 0, days = 0 }: { months?: number; days?: number }): string {
  const date = parseStorageYmd(ymd);
  if (!date) return '';
  const lastDay = new Date(date.getFullYear(), date.getMonth() + months + 1, 0).getDate();
  return toStorageYmd(new Date(date.getFullYear(), date.getMonth() + months, Math.min(date.getDate(), lastDay) + days));
}

/** 지난달의 첫날과 마지막 날. */
export function lastMonth(today: string): { from: string; to: string } {
  const thisMonth = `${today.slice(0, 6)}01`;
  return { from: shiftYmd(thisMonth, { months: -1 }), to: shiftYmd(thisMonth, { days: -1 }) };
}

export const privacyReviewFormSchema = StartPrivacyReviewSchema.extend({
  name: StartPrivacyReviewSchema.shape.name.trim().min(1, '점검 이름을 입력하세요.').max(100, '점검 이름은 100자까지 입력할 수 있습니다.'),
  fromYmd: z.string().min(1, '기간의 첫날을 입력하세요.'),
  toYmd: z.string().min(1, '기간의 마지막 날을 입력하세요.'),
}).superRefine(({ fromYmd, toYmd }, context) => {
  const from = fromDateInputValue(fromYmd);
  const to = fromDateInputValue(toYmd);
  if (!from || !to) return;
  if (from > to) context.addIssue({ code: 'custom', path: ['toYmd'], message: '마지막 날은 첫날이거나 그 뒤여야 합니다.' });
  else if (to >= todayStorageYmd()) context.addIssue({ code: 'custom', path: ['toYmd'], message: '아직 끝나지 않은 날은 점검할 수 없습니다. 어제까지 고르세요.' });
  else if (to > shiftYmd(shiftYmd(from, { months: MAX_MONTHS }), { days: -1 })) context.addIssue({ code: 'custom', path: ['toYmd'], message: `한 번에 ${MAX_MONTHS}개월까지 점검할 수 있습니다.` });
});
type FormValues = z.infer<typeof privacyReviewFormSchema>;

/** 기간을 골라 개인정보 조회 기록을 조회한 사람마다 합쳐 담는다. */
export function StartPrivacyReviewDialog({ onClose, onStarted }: { onClose: () => void; onStarted: (review: AccessReviewDetail) => void }) {
  const { toast } = useToast();
  const defaultValues = useMemo<FormValues>(() => {
    const { from, to } = lastMonth(todayStorageYmd());
    return { name: `${from.slice(0, 4)}년 ${Number(from.slice(4, 6))}월 개인정보 조회 점검`, fromYmd: toDateInputValue(from), toYmd: toDateInputValue(to) };
  }, []);
  const form = useAppForm(privacyReviewFormSchema, { defaultValues }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  const yesterday = toDateInputValue(shiftYmd(todayStorageYmd(), { days: -1 }));

  const handleSubmit = async ({ name, fromYmd, toYmd }: FormValues) => {
    try {
      const review = await accessReviewService.startPrivacy({ name, fromYmd: fromDateInputValue(fromYmd), toYmd: fromDateInputValue(toYmd) });
      toast('개인정보 조회 점검을 시작했습니다.', 'success');
      onStarted(review);
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '점검을 시작하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    }
  };

  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title="개인정보 조회 점검 시작" maxWidth="lg" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="start-privacy-review-form" disabled={pending} aria-busy={pending || undefined}>{pending ? '시작하는 중…' : '점검 시작'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="start-privacy-review-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField control={form.control} name="name" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.name}</FormLabel>
                <FormControl><Input {...field} maxLength={100} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <div className="grid gap-4 sm:grid-cols-2">
              {(['fromYmd', 'toYmd'] as const).map((name) => (
                <FormField key={name} control={form.control} name={name} required render={({ field }) => (
                  <FormItem>
                    <FormLabel>{LABELS[name]}</FormLabel>
                    <FormControl><Input {...field} type="date" max={yesterday} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              ))}
            </div>
            <p className="text-sm text-muted-foreground">
              개인정보를 담은 응답을 준비한 때의 기록을 조회한 사람마다 합칩니다. 상대가 받았는지는 알 수 없고 거절된 시도는 들어 있지 않습니다.
              보관기간이 지나 지워진 기간은 점검할 수 없습니다.
            </p>
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
