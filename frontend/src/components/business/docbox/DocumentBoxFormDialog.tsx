'use client';

import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { UserPicker } from '@/app/components/ui/user-picker';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { documentService, refreshDocuments, type ManagedDocumentBoxDetail } from '@/services/business/docbox/documentService';
import { DocumentBoxSaveRequestSchema } from '@/types/generated-zod';
import { DocumentBoxRemoveButton } from './DocumentBoxRemoveButton';
import { DocumentBoxTargets, withTarget, type TargetValue } from './DocumentBoxTargets';
import { targetIdOf, targetName } from './document-text';

const MB = 1024 * 1024;
const TARGET_LIMIT = 100;
const LABELS = { docBoxNm: '문서함 이름', docBoxExpln: '안내글', limitMb: '저장 한도', targets: '볼 대상', useYn: '사용 여부' };

export const documentBoxSchema = DocumentBoxSaveRequestSchema.pick({ docBoxNm: true, useYn: true }).extend({
  docBoxNm: DocumentBoxSaveRequestSchema.shape.docBoxNm.trim().min(1, '문서함 이름을 입력하세요.').max(100, '문서함 이름은 100자까지 입력할 수 있습니다.'),
  docBoxExpln: z.string().trim().max(1000, '안내글은 1,000자까지 입력할 수 있습니다.'),
  limitMb: z.string().regex(/^\d{1,6}(\.\d{1,20})?$/, '저장 한도는 숫자로 입력하세요.').refine((value) => Number(value) >= 1 && Number(value) <= 102_400, '저장 한도는 1MB부터 102,400MB(100GB)까지 정할 수 있습니다.'),
  targets: z.array(z.custom<TargetValue>()).max(TARGET_LIMIT, `대상은 ${TARGET_LIMIT}곳까지 정할 수 있습니다.`)
    .refine((targets) => targets.some((target) => target.writes), '문서를 올릴 대상을 하나 이상 정하세요. 부서나 사람을 넣고 ‘읽고 올리기’를 고르면 됩니다.'),
});
type BoxValues = z.infer<typeof documentBoxSchema>;

function remapBoxServerErrors(error: unknown): unknown {
  if (!error || typeof error !== 'object') return error;
  const err = error as {
    message?: unknown;
    response?: { data?: { errors?: Array<{ field?: string; message?: string }> } };
    field?: string;
    fieldErrors?: Record<string, string>;
  };
  const errors = err.response?.data?.errors;
  const hasRespErrors = Array.isArray(errors) && errors.some((item) => item?.field === 'limSz');
  const hasDirectField = err.field === 'limSz';
  const hasFieldErrors = Boolean(err.fieldErrors && 'limSz' in err.fieldErrors);
  if (!hasRespErrors && !hasDirectField && !hasFieldErrors) return error;
  const next: Record<string, unknown> = { ...err };
  // Error 인스턴스의 message 는 비열거 속성이라 객체 전개에서 빠지므로 직접 복사한다.
  if (typeof err.message === 'string') next.message = err.message;
  if (hasRespErrors && err.response?.data) {
    next.response = {
      ...err.response,
      data: {
        ...err.response.data,
        errors: errors.map((item) => (item?.field === 'limSz' ? { ...item, field: 'limitMb' } : item)),
      },
    };
  }
  if (hasDirectField) next.field = 'limitMb';
  if (hasFieldErrors && err.fieldErrors) {
    const { limSz, ...rest } = err.fieldErrors;
    next.fieldErrors = { ...rest, limitMb: limSz };
  }
  return next;
}

/** 문서함 등록과 수정. */
export function DocumentBoxFormDialog({ box, onClose }: { box?: ManagedDocumentBoxDetail; onClose: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canSave = canPermission(user, box ? 'DOC_BOX_UPDATE' : 'DOC_BOX_CREATE');
  const defaultValues = useMemo<BoxValues>(() => ({
    docBoxNm: box?.docBoxNm ?? '',
    docBoxExpln: box?.docBoxExpln ?? '',
    // 반올림하지 않는다. API 로 정한 한도가 MB 로 떨어지지 않아도 보이는 값이 실제 값이고, 이름만 고쳐도 그대로 남는다.
    limitMb: String((box?.limSz ?? 1024 * MB) / MB),
    targets: (box?.targets ?? []).map((target) => ({ trgtSeCd: target.trgtSeCd, targetId: targetIdOf(target), name: targetName(target), writes: target.writes })),
    useYn: box?.useYn === 'N' ? 'N' : 'Y',
  }), [box]);
  const form = useAppForm(documentBoxSchema, { defaultValues }, { labels: LABELS });
  const [picking, setPicking] = useState(false);
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  useUnsavedChanges({ dirty: form.formState.isDirty, pending });

  const handleSubmit = async ({ limitMb, targets, docBoxExpln, ...values }: BoxValues) => {
    const body = {
      ...values, ...(docBoxExpln ? { docBoxExpln } : {}), limSz: Math.round(Number(limitMb) * MB),
      targets: targets.map(({ trgtSeCd, targetId, writes }) => ({ trgtSeCd, writes, ...(targetId ? { targetId } : {}) })),
    };
    try {
      if (box) await documentService.updateBox(box.docBoxSn, { ...body, version: box.version });
      else await documentService.createBox(body);
      toast(box ? '문서함을 수정했습니다.' : '문서함을 등록했습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(remapBoxServerErrors(error))) toast(failureMessage(error, '저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      void refreshDocuments(queryClient);
    }
  };

  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title={box ? '문서함 수정' : '문서함 등록'} maxWidth="lg" footer={(
      <>
        {box && <DocumentBoxRemoveButton box={box} disabled={pending} onRemoved={onClose} />}
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="document-box-form" disabled={pending || !canSave} aria-busy={pending || undefined}>{pending ? '저장 중…' : box ? '수정 저장' : '등록'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="document-box-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField control={form.control} name="docBoxNm" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.docBoxNm}</FormLabel>
                <FormControl><Input {...field} maxLength={100} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="docBoxExpln" render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.docBoxExpln}</FormLabel>
                <FormControl><Textarea {...field} maxLength={1000} /></FormControl>
                <FormDescription>어떤 문서를 두는 곳인지 알려 주세요. 문서함 목록에 보입니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="targets" required render={({ field }) => (
              <FormItem>
                <DocumentBoxTargets value={field.value} disabled={pending} limit={TARGET_LIMIT} onChange={field.onChange} onPickPerson={() => setPicking(true)} />
                <FormDescription>폴더나 문서마다 따로 정할 수 없으므로 볼 사람이 다르면 문서함을 나누세요. 자기에게 새로 열리도록 바꾸는 일은 다른 관리자가 해야 합니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="limitMb" required render={({ field }) => (
              <FormItem>
                <FormLabel>{`${LABELS.limitMb}(MB)`}</FormLabel>
                <FormControl><Input {...field} inputMode="decimal" maxLength={27} className="max-w-40" /></FormControl>
                <FormDescription>휴지통을 포함한 모든 버전의 합입니다. 1GB는 1024MB입니다. 지금 쓰는 양보다 작게 줄이면 새로 올리지 못할 뿐 있던 문서는 그대로 있습니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="useYn" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.useYn}</FormLabel>
                <FormControl>
                  <NativeSelect {...field}>
                    <option value="Y">사용</option>
                    <option value="N">사용 안 함</option>
                  </NativeSelect>
                </FormControl>
                <FormDescription>사용 안 함이면 읽고 내려받을 수만 있습니다. 휴지통의 문서는 기한이 되면 그대로 지워집니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
      <UserPicker isOpen={picking} onClose={() => setPicking(false)} title="볼 사람 검색" onSelect={({ esntlId, userNm, deptNm }) => {
        if (!esntlId) return;
        const person: TargetValue = { trgtSeCd: 'USER', targetId: esntlId, name: targetName({ trgtSeCd: 'USER', userNm, ognzNm: deptNm }), writes: false };
        form.setValue('targets', withTarget(form.getValues('targets'), person, TARGET_LIMIT), { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
      }} />
    </StandardModal>
  );
}
