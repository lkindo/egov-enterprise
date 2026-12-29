'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { meetingService, refreshMeetings, type Meeting } from '@/services/business/meeting/meetingService';
import { MeetingReopenRequestSchema } from '@/types/generated-zod';

const LABELS = { chgRsn: '다시 여는 사유' };
export const meetingReopenSchema = MeetingReopenRequestSchema.pick({ chgRsn: true }).extend({
  chgRsn: MeetingReopenRequestSchema.shape.chgRsn.trim().min(1, '사유를 입력하세요.').max(200, '사유는 200자까지 입력할 수 있습니다.'),
});

/** 확정한 회의록을 사유를 적어 다시 연다. 창을 연 때의 차수에만 적용한다 — 그사이 다시 확정한 내용을 보지 않고 열면 새 확인 표시까지 지운다. */
export function MeetingReopenDialog({ meeting, onClose }: { meeting: Meeting; onClose: () => void }) {
  const [opened] = useState(meeting);
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const form = useAppForm(meetingReopenSchema, { defaultValues: { chgRsn: '' } }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const overtaken = meeting.version !== opened.version && !pending;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  useUnsavedChanges({ dirty: form.formState.isDirty, pending });
  const handleSubmit = async ({ chgRsn }: { chgRsn: string }) => {
    try {
      await meetingService.reopen(opened.mtgSn, opened.version, chgRsn);
      toast('회의록을 다시 열었습니다. 고친 뒤 다시 확정해 주세요.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '회의록을 다시 열지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      void refreshMeetings(queryClient);
    }
  };
  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title="회의록 다시 열기" maxWidth="md" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="meeting-reopen-form" disabled={pending || overtaken || !canPermission(user, 'MTG_UPDATE')} aria-busy={pending || undefined}>{pending ? '여는 중…' : '다시 열기'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="meeting-reopen-form" noValidate className="space-y-4 text-left" onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
          {overtaken && <p role="alert" className="text-sm">그사이 회의록이 바뀌었습니다. 사유를 복사해 두고 창을 닫은 뒤 바뀐 회의록을 확인해 주세요.</p>}
          <fieldset disabled={pending} className="min-w-0">
            <FormField control={form.control} name="chgRsn" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.chgRsn}</FormLabel>
                <FormControl><Textarea {...field} maxLength={200} /></FormControl>
                <FormDescription>사유는 기록으로 남아 참석자에게 보입니다. 참석자의 확인 표시는 모두 지워집니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
