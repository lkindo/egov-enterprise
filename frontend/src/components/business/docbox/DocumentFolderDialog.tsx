'use client';

import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { documentService, refreshDocuments, type DocumentFolder } from '@/services/business/docbox/documentService';
import { DocumentFolderRenameRequestSchema } from '@/types/generated-zod';

const LABELS = { fldrNm: '폴더 이름' };
export const documentFolderSchema = DocumentFolderRenameRequestSchema.extend({
  fldrNm: DocumentFolderRenameRequestSchema.shape.fldrNm.trim().min(1, '폴더 이름을 입력하세요.').max(100, '폴더 이름은 100자까지 입력할 수 있습니다.'),
});

/** 폴더 만들기와 이름 바꾸기. `renaming` 이 있으면 그 폴더의 이름을 바꾸고, 없으면 `parent` 안에 만든다. */
export function DocumentFolderDialog({ docBoxSn, parent, renaming, onClose }: { docBoxSn: number; parent: DocumentFolder; renaming?: DocumentFolder; onClose: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const defaultValues = useMemo(() => ({ fldrNm: renaming?.fldrNm ?? '' }), [renaming]);
  const form = useAppForm(documentFolderSchema, { defaultValues }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  const canSave = canPermission(user, renaming ? 'DOC_UPDATE' : 'DOC_CREATE');

  const handleSubmit = async ({ fldrNm }: { fldrNm: string }) => {
    try {
      if (renaming) await documentService.renameFolder(docBoxSn, renaming.docFldrSn, fldrNm);
      else await documentService.createFolder(docBoxSn, parent.docFldrSn, fldrNm);
      toast(renaming ? '폴더 이름을 바꿨습니다.' : '폴더를 만들었습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '폴더를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      void refreshDocuments(queryClient);
    }
  };

  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title={renaming ? '폴더 이름 바꾸기' : '폴더 만들기'} maxWidth="md" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="document-folder-form" disabled={pending || !canSave} aria-busy={pending || undefined}>{pending ? '저장 중…' : renaming ? '이름 바꾸기' : '만들기'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="document-folder-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField control={form.control} name="fldrNm" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.fldrNm}</FormLabel>
                <FormControl><Input {...field} maxLength={100} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
