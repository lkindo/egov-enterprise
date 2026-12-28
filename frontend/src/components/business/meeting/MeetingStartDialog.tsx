'use client';

import { useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormErrorSummary } from '@/components/ui/form';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { todayStorageYmd } from '@/lib/format-date';
import { failureMessage } from '@/lib/safe-error-log';
import { meetingService, refreshMeetings } from '@/services/business/meeting/meetingService';
import { MeetingSaveRequestSchema } from '@/types/generated-zod';
import { BASIC_LABELS, basicShape, END_PROBLEM, endsAfterStart, MeetingBasicsFields, type MeetingBasics } from './MeetingBasicsFields';

export const meetingStartSchema = MeetingSaveRequestSchema.pick({ mtgNm: true, mtgYmd: true, mtgBgngHm: true, mtgEndHm: true })
  .extend({ ...basicShape, mtgPlcNm: z.string().max(100) }).refine(endsAfterStart, END_PROBLEM);

/** 새 회의록. 언제 어디서 한 회의인지만 받고, 참석자와 안건은 이어서 여는 편집기에서 적는다. */
export function MeetingStartDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (mtgSn: number) => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const defaultValues = useMemo<MeetingBasics>(() => ({ mtgNm: '', mtgYmd: todayStorageYmd(), mtgBgngHm: '', mtgEndHm: '', mtgPlcNm: '' }), []);
  const form = useAppForm(meetingStartSchema, { defaultValues }, { labels: BASIC_LABELS });
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  const createdRef = useRef(false);
  useUnsavedChanges(() => ({ dirty: form.formState.isDirty && !createdRef.current, pending: pending && !createdRef.current }));

  const handleSubmit = async ({ mtgPlcNm, ...values }: MeetingBasics) => {
    try {
      const created = await meetingService.create({ ...values, ...(mtgPlcNm ? { mtgPlcNm } : {}), attendeeIds: [], agendas: [], todos: [] });
      void refreshMeetings(queryClient);
      createdRef.current = true;
      onCreated(created);
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '회의록을 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    }
  };

  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title="회의록 쓰기" maxWidth="lg" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="meeting-start-form" disabled={pending || !canPermission(user, 'MTG_CREATE') || !canPermission(user, 'MTG_UPDATE')} aria-busy={pending || undefined}>{pending ? '만드는 중…' : '만들고 이어서 쓰기'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="meeting-start-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={BASIC_LABELS} onNavigate={form.focusError} />
            <MeetingBasicsFields />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
