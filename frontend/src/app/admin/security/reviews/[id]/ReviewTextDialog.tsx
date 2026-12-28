'use client';

import { useMemo } from 'react';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Textarea } from '@/components/ui/textarea';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import {
  accessReviewService, type AccessReviewDecision, type AccessReviewDetail, type AccessReviewTarget,
} from '@/services/foundation/system/AccessReviewAdminService';
import { DECISION_LABELS, targetName } from '../access-review-text';

/** 글 하나를 적어야 할 수 있는 일. */
export type ReviewTextTask =
  | { kind: 'decide'; decision: AccessReviewDecision; targets: AccessReviewTarget[] }
  | { kind: 'action'; target: AccessReviewTarget }
  | { kind: 'complete' }
  | { kind: 'cancel' };

export const decidedMessage = (count: number, decision: AccessReviewDecision) => `${count}줄을 ‘${DECISION_LABELS[decision]}’로 판정했습니다.`;

const describeTargets = (targets: readonly AccessReviewTarget[]) => {
  const names = [...new Set(targets.map(targetName))];
  return `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}명` : ''} · ${targets.length}줄`;
};

/** 창의 글과 저장한 뒤의 알림. */
function textOf(review: AccessReviewDetail, task: ReviewTextTask) {
  switch (task.kind) {
    case 'decide':
      return {
        subject: describeTargets(task.targets), maxLength: 200, done: decidedMessage(task.targets.length, task.decision),
        ...(task.decision === 'REVOKE' ? {
          title: '권한 회수', label: '회수하는 사유', action: '지금 회수', destructive: true,
          guide: '실제 권한을 바로 거두고 권한 변경 이력에 남깁니다. 그 사람은 다시 로그인해야 합니다. 회수한 판정은 바꿀 수 없습니다.',
        } : {
          title: `‘${DECISION_LABELS[task.decision]}’로 판정`, label: '판정 사유', action: '판정 저장', destructive: false,
          guide: task.decision === 'CHECK' ? '무엇을 확인해야 하는지 적으세요. 확인한 뒤 조치를 적어야 점검을 마칠 수 있습니다.' : '앞서 한 판정을 바꾸는 까닭을 적으세요.',
        }),
      };
    case 'action':
      return {
        title: '조치 기록', subject: targetName(task.target), label: '조치 내용', maxLength: 1000, action: '조치 저장', destructive: false,
        guide: '누구에게 무엇을 확인했고 어떻게 했는지 적으세요.', done: '조치를 저장했습니다.',
      };
    case 'complete':
      return {
        title: '점검 완료', subject: review.summary.name, label: '종합 의견', maxLength: 2000, action: '점검 완료', destructive: false,
        guide: '증적에 그대로 실립니다. 완료한 점검은 더 바꿀 수 없습니다.', done: '점검을 완료했습니다.',
      };
    case 'cancel':
      return {
        title: '점검 취소', subject: review.summary.name, label: '취소 사유', maxLength: 200, action: '점검 취소', destructive: true,
        guide: '잘못 시작한 점검을 멈춥니다. 이미 회수한 권한은 되돌아오지 않고, 취소한 점검은 다시 열 수 없습니다.', done: '점검을 취소했습니다.',
      };
  }
}

function saveTask({ summary: { id }, version }: AccessReviewDetail, task: ReviewTextTask, text: string): Promise<AccessReviewDetail> {
  switch (task.kind) {
    case 'decide':
      return accessReviewService.decide(id, { version, targetIds: task.targets.map((target) => target.id), decision: task.decision, reason: text });
    case 'action':
      return accessReviewService.recordAction(id, task.target.id, { version, action: text });
    case 'complete':
      return accessReviewService.complete(id, { version, opinion: text });
    case 'cancel':
      return accessReviewService.cancel(id, { version, reason: text });
  }
}

/** 요청마다 칸 이름이 달라(사유·조치·의견) 창 안에서만 쓰는 한 칸짜리 모양이다. */
export const reviewTextSchema = (label: string, maxLength: number) => z.strictObject({
  text: z.string().trim().min(2, `${label} 항목을 2자 이상 적어 주세요.`).max(maxLength, `${label} 항목은 ${maxLength.toLocaleString('ko-KR')}자까지 적을 수 있습니다.`),
});

/** 글 하나를 적어 점검을 바꾸는 창 — 판정 사유, 조치, 종합 의견, 취소 사유. */
export function ReviewTextDialog({ review, task, onClose, onSaved, onFailed }: {
  review: AccessReviewDetail; task: ReviewTextTask; onClose: () => void;
  onSaved: (review: AccessReviewDetail, message: string) => void; onFailed: (error: unknown) => void;
}) {
  const { title, subject, label, guide, action, maxLength, destructive, done } = textOf(review, task);
  const labels = useMemo(() => ({ text: label }), [label]);
  const schema = useMemo(() => reviewTextSchema(label, maxLength), [label, maxLength]);
  const form = useAppForm(schema, { defaultValues: { text: (task.kind === 'action' && task.target.action) || '' } }, { labels });
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  const handleSubmit = async ({ text }: { text: string }) => {
    try {
      onSaved(await saveTask(review, task, text), done);
    } catch (error) {
      form.applyServerErrors(error);
      onFailed(error);
    }
  };
  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title={title} maxWidth="md" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>돌아가기</Button>
        <Button type="submit" form="access-review-text-form" variant={destructive ? 'destructive' : 'default'} disabled={pending} aria-busy={pending || undefined}>
          {pending ? '저장 중…' : action}
        </Button>
      </>
    )}>
      <Form {...form}>
        <form id="access-review-text-form" noValidate className="space-y-4 text-left text-sm" onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <FormErrorSummary labels={labels} onNavigate={form.focusError} />
          <div className="font-semibold wrap-anywhere">{subject}</div>
          <fieldset disabled={pending} className="min-w-0">
            <FormField control={form.control} name="text" required render={({ field }) => (
              <FormItem>
                <FormLabel>{label}</FormLabel>
                <FormControl><Textarea {...field} maxLength={maxLength} /></FormControl>
                <FormDescription>{guide}</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
