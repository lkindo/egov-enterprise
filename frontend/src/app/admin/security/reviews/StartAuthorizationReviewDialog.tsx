'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { useToast } from '@/app/components/ui/toast';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { todayStorageYmd } from '@/lib/format-date';
import { failureMessage } from '@/lib/safe-error-log';
import { accessReviewKeys, accessReviewService, type AccessReviewDetail, type AccessReviewScope } from '@/services/foundation/system/AccessReviewAdminService';
import { StartAuthorizationReviewSchema } from '@/types/generated-zod';
import { groupLabel } from './access-review-text';

const LABELS = { name: '점검 이름', groupCodes: '점검할 그룹', departmentId: '부서' };

export const authorizationReviewFormSchema = StartAuthorizationReviewSchema.extend({
  name: StartAuthorizationReviewSchema.shape.name.trim().min(1, '점검 이름을 입력하세요.').max(100, '점검 이름은 100자까지 입력할 수 있습니다.'),
  groupCodes: z.array(z.string()).min(1, '점검할 그룹을 하나 이상 고르세요.').max(100, '한 번에 100개 그룹까지 고를 수 있습니다.'),
  departmentId: z.string(),
});
type FormValues = z.infer<typeof authorizationReviewFormSchema>;
interface DialogProps { onClose: () => void; onStarted: (review: AccessReviewDetail) => void }

const defaultName = () => {
  const today = todayStorageYmd();
  return `${today.slice(0, 4)}년 ${Number(today.slice(4, 6))}월 권한 점검`;
};

function ReviewForm({ scope, onClose, onStarted }: DialogProps & { scope: AccessReviewScope }) {
  const { toast } = useToast();
  const defaultValues = useMemo<FormValues>(() => ({
    // 모든 사용자가 가진 기본 그룹은 민감한 권한이 들어 있어도 직접 고를 때만 넣는다. 사람 수만큼 줄이 생긴다.
    name: defaultName(), groupCodes: scope.groups.filter((group) => group.sensitive && group.code !== 'ROLE_USER').map((group) => group.code), departmentId: '',
  }), [scope]);
  const form = useAppForm(authorizationReviewFormSchema, { defaultValues }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  const chosen = form.watch('groupCodes');
  const setGroup = (code: string, checked: boolean) => form.setValue('groupCodes',
    checked ? [...chosen, code] : chosen.filter((other) => other !== code), { shouldDirty: true, shouldValidate: form.formState.isSubmitted });

  const handleSubmit = async ({ departmentId, ...values }: FormValues) => {
    try {
      const review = await accessReviewService.startAuthorization({ ...values, ...(departmentId ? { departmentId } : {}) });
      toast('권한 점검을 시작했습니다.', 'success');
      onStarted(review);
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '점검을 시작하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    }
  };

  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title="권한 점검 시작" maxWidth="lg" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="start-authorization-review-form" disabled={pending} aria-busy={pending || undefined}>{pending ? '시작하는 중…' : '점검 시작'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="start-authorization-review-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField control={form.control} name="name" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.name}</FormLabel>
                <FormControl><Input {...field} maxLength={100} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="groupCodes" required render={() => (
              <FormItem>
                <fieldset className="space-y-2 rounded-md border border-border px-4 pb-4 pt-2">
                  <legend className="px-1 text-sm font-medium">{`${LABELS.groupCodes} (${chosen.length}개)`}<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span><span className="sr-only">필수</span></legend>
                  <FormDescription>권한이나 감사처럼 민감한 관리 권한이 든 그룹을 먼저 골라 두었습니다. 지금 배정된 사람이 없는 그룹은 나오지 않습니다.</FormDescription>
                  <ul aria-label={LABELS.groupCodes} className="grid max-h-60 gap-1 overflow-y-auto sm:grid-cols-2">
                    {scope.groups.map((group, index) => (
                      <li key={group.code}>
                        <label className="flex min-h-[var(--control-h)] items-center gap-2 text-sm">
                          {index === 0
                            ? <FormControl><Checkbox checked={chosen.includes(group.code)} disabled={pending} onCheckedChange={(checked) => setGroup(group.code, checked === true)} /></FormControl>
                            : <Checkbox checked={chosen.includes(group.code)} disabled={pending} onCheckedChange={(checked) => setGroup(group.code, checked === true)} />}
                          <span className="min-w-0 wrap-anywhere">{groupLabel(group.name, group.code)} <span className="text-muted-foreground">{group.members}명</span></span>
                          {group.sensitive && <Badge variant="warning-soft" size="sm">민감</Badge>}
                        </label>
                      </li>
                    ))}
                  </ul>
                  <FormMessage />
                </fieldset>
              </FormItem>
            )} />
            <FormField control={form.control} name="departmentId" render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.departmentId}</FormLabel>
                <FormControl>
                  <NativeSelect {...field}>
                    <option value="">모든 부서</option>
                    {scope.departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
                  </NativeSelect>
                </FormControl>
                <FormDescription>고르면 그 부서에 바로 속한 사람만 점검합니다. 하위 부서는 들어가지 않습니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}

/** 점검할 그룹과 부서를 골라 지금의 배정을 사본으로 담는다. */
export function StartAuthorizationReviewDialog({ onClose, onStarted }: DialogProps) {
  const scope = useQuery({ queryKey: accessReviewKeys.scope, queryFn: () => accessReviewService.getScope(), staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, throwOnError: false });
  if (scope.data && !scope.isFetching) return <ReviewForm scope={scope.data} onClose={onClose} onStarted={onStarted} />;
  return (
    <StandardModal isOpen onClose={onClose} title="권한 점검 시작" maxWidth="lg">
      {scope.isError ? <ErrorStateDisplay error={scope.error} onRetry={() => { void scope.refetch(); }} />
        : <p role="status" className="py-8 text-center text-sm text-muted-foreground">그룹과 부서를 불러오는 중입니다…</p>}
    </StandardModal>
  );
}
