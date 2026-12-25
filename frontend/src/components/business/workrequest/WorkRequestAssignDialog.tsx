'use client';

import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { NativeSelect } from '@/components/ui/native-select';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { workRequestKeys, workRequestService, type WorkRequest } from '@/services/business/workrequest/workRequestService';
import { WorkRequestAssignRequestSchema } from '@/types/generated-zod';

const LABELS = { picId: '담당자' };

export const assignFormSchema = WorkRequestAssignRequestSchema.omit({ version: true }).extend({
  picId: WorkRequestAssignRequestSchema.shape.picId.min(1, '담당자를 선택하세요.'),
});

/** 같은 창구의 다른 담당자에게 맡기거나 담당자를 바꾼다. */
export function WorkRequestAssignDialog({ request, onClose }: { request: WorkRequest; onClose: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const form = useAppForm(assignFormSchema, { defaultValues: { picId: '' } }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const changing = request.dmndSttsCd === 'DOING';

  const handleSubmit = async ({ picId }: z.infer<typeof assignFormSchema>) => {
    try {
      await workRequestService.assign(request.taskDmndSn, request.version, picId);
      toast(changing ? '담당자를 바꿨습니다.' : '담당자를 정했습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '담당자를 정하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
      if ([404, 409].includes(getHttpStatus(error) ?? 0)) onClose();
    } finally {
      void queryClient.invalidateQueries({ queryKey: workRequestKeys.root });
    }
  };

  return (
    <StandardModal
      isOpen
      onClose={onClose}
      closeDisabled={pending}
      title={changing ? '담당자 바꾸기' : '담당자 정하기'}
      maxWidth="md"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>취소</Button>
          <Button type="submit" form="work-request-assign-form" disabled={pending || !canPermission(user, 'TASK_DMND_UPDATE')} aria-busy={pending || undefined}>
            {pending ? '저장 중…' : '맡기기'}
          </Button>
        </>
      )}
    >
      <Form {...form}>
        <form id="work-request-assign-form" noValidate className="space-y-4 text-left text-sm" onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
          <p className="font-semibold wrap-anywhere">{request.dmndTtl}</p>
          <fieldset disabled={pending} className="min-w-0">
            <FormField control={form.control} name="picId" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.picId}</FormLabel>
                <FormControl>
                  <NativeSelect {...field}>
                    <option value="">선택하세요</option>
                    {request.candidates.map((handler) => <option key={handler.picId} value={handler.picId}>{handler.me ? `${handler.picNm} (나)` : handler.picNm}</option>)}
                  </NativeSelect>
                </FormControl>
                {hasDeliveryChannel('notification') && <FormDescription>맡게 된 사람과 요청한 사람에게 알림이 갑니다.</FormDescription>}
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
