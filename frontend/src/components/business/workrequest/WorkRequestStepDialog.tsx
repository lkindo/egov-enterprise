'use client';

import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { refreshWorkRequest, workRequestKeys, workRequestService, type WorkRequest } from '@/services/business/workrequest/workRequestService';
import { WorkRequestTransferRequestSchema } from '@/types/generated-zod';

export type WorkRequestStep = 'transfer' | 'reject' | 'complete' | 'reopen';

interface StepText {
  title: string;
  label: string;
  guide: string;
  action: string;
  done: string;
  destructive?: boolean;
}

const STEPS: Record<WorkRequestStep, StepText> = {
  transfer: { title: '다른 창구로 넘기기', label: '넘기는 사유', action: '넘기기', done: '요청을 넘겼습니다.',
    guide: '요청한 사람과 새 창구의 담당자가 봅니다. 넘긴 뒤에는 이 창구에서 요청과 대화를 볼 수 없습니다.' },
  reject: { title: '요청 반려', label: '반려 사유', action: '반려', done: '요청을 반려했습니다.', destructive: true,
    guide: '요청한 사람이 봅니다. 반려한 요청은 다시 열 수 없습니다.' },
  complete: { title: '요청 완료', label: '처리한 내용', action: '완료', done: '요청을 완료했습니다.', guide: '요청한 사람이 봅니다. 해결되지 않았으면 7일 안에 다시 열 수 있습니다.' },
  reopen: { title: '요청 다시 열기', label: '다시 여는 사유', action: '다시 열기', done: '요청을 다시 열었습니다.', guide: '창구 담당자가 봅니다. 아직 해결되지 않은 점을 적으세요.' },
};

/** 사유가 비면 무엇을 적어야 하는지 그 이름으로 말하고, 넘길 때만 창구를 고르게 한다. */
export const stepFormSchema = (step: WorkRequestStep) => WorkRequestTransferRequestSchema.omit({ version: true }).extend({
  dmndCnterSn: step === 'transfer' ? WorkRequestTransferRequestSchema.shape.dmndCnterSn.positive('넘길 창구를 선택하세요.') : z.number(),
  prcsCn: WorkRequestTransferRequestSchema.shape.prcsCn.trim().min(1, `${STEPS[step].label}을 입력하세요.`.replace('사유을', '사유를')).max(4000, '4,000자까지 입력할 수 있습니다.'),
});

interface WorkRequestStepDialogProps {
  step: WorkRequestStep;
  /** 창을 열 때 본 요청. 그 사이 바뀌었으면 저장할 때 409 로 알린다. */
  request: WorkRequest;
  onClose: () => void;
  /** 넘긴 뒤에는 이 요청을 볼 수 없다. */
  onTransferred: () => void;
}

/** 사유를 적어 상태를 바꾸는 네 가지 일. */
export function WorkRequestStepDialog({ step, request, onClose, onTransferred }: WorkRequestStepDialogProps) {
  const text = STEPS[step];
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const labels = useMemo(() => ({ dmndCnterSn: '넘길 창구', prcsCn: text.label }), [text.label]);
  const schema = useMemo(() => stepFormSchema(step), [step]);
  const form = useAppForm(schema, { defaultValues: { dmndCnterSn: 0, prcsCn: '' } }, { labels });
  const desks = useQuery({ queryKey: workRequestKeys.desks, queryFn: () => workRequestService.getDesks(), enabled: step === 'transfer', throwOnError: false });
  const targets = (desks.data ?? []).filter((desk) => desk.accepting && desk.dmndCnterSn !== request.dmndCnterSn);
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);

  const handleSubmit = async ({ dmndCnterSn, prcsCn }: z.infer<typeof schema>) => {
    const { taskDmndSn, version } = request;
    let left = false;
    try {
      if (step === 'transfer') {
        await workRequestService.transfer(taskDmndSn, version, dmndCnterSn, prcsCn);
        left = true;
      } else if (step === 'reject') await workRequestService.reject(taskDmndSn, version, prcsCn);
      else if (step === 'complete') await workRequestService.complete(taskDmndSn, version, prcsCn);
      else await workRequestService.reopen(taskDmndSn, version, prcsCn);
      toast(text.done, 'success');
      onClose();
      if (left) onTransferred();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
      // 더 볼 수 없는 요청이면 닫는다. 그 사이 바뀐 것뿐이면(409) 적은 내용을 옮겨 쓸 수 있게 열어 둔다.
      if (getHttpStatus(error) === 404) onClose();
    } finally {
      // 넘긴 요청은 더 볼 수 없어, 떠나는 화면이 상세와 기록을 다시 물으면 404 다. 낡았다고만 적어 두고 접수함이 열리면서 새로 읽게 한다.
      if (left) void queryClient.invalidateQueries({ queryKey: workRequestKeys.root, refetchType: 'none' });
      else void refreshWorkRequest(queryClient, taskDmndSn);
    }
  };

  return (
    <StandardModal
      isOpen
      onClose={requestClose}
      closeDisabled={pending}
      title={text.title}
      maxWidth="md"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
          <Button type="submit" form="work-request-step-form" variant={text.destructive ? 'destructive' : 'default'}
            disabled={pending || !canPermission(user, 'TASK_DMND_UPDATE')} aria-busy={pending || undefined}>
            {pending ? '저장 중…' : text.action}
          </Button>
        </>
      )}
    >
      <Form {...form}>
        <form id="work-request-step-form" noValidate className="space-y-4 text-left text-sm" onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <FormErrorSummary labels={labels} onNavigate={form.focusError} />
          <p className="font-semibold wrap-anywhere">{request.dmndTtl}</p>
          <fieldset disabled={pending} className="min-w-0 space-y-4">
            {step === 'transfer' && (
              <FormField control={form.control} name="dmndCnterSn" required render={({ field }) => (
                <FormItem>
                  <FormLabel>{labels.dmndCnterSn}</FormLabel>
                  <FormControl>
                    <NativeSelect ref={field.ref} name={field.name} onBlur={field.onBlur} value={String(field.value)} onChange={(event) => field.onChange(Number(event.target.value))}>
                      <option value="0">{desks.isPending ? '창구를 불러오는 중입니다' : '선택하세요'}</option>
                      {targets.map((desk) => <option key={desk.dmndCnterSn} value={desk.dmndCnterSn}>{desk.dmndCnterNm}</option>)}
                    </NativeSelect>
                  </FormControl>
                  {desks.isError && (
                    <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive-emphasis">
                      창구를 불러오지 못했습니다.
                      <Button type="button" variant="outline" size="sm" onClick={() => { void desks.refetch(); }}>다시 불러오기</Button>
                    </p>
                  )}
                  {desks.isSuccess && targets.length === 0 && <FormDescription>지금 요청을 받는 다른 창구가 없습니다.</FormDescription>}
                  <FormMessage />
                </FormItem>
              )} />
            )}
            <FormField control={form.control} name="prcsCn" required render={({ field }) => (
              <FormItem>
                <FormLabel>{text.label}</FormLabel>
                <FormControl><Textarea {...field} maxLength={4000} /></FormControl>
                <FormDescription>{text.guide}</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
