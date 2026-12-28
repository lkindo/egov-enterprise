'use client';

import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { documentService, refreshDocuments, type DocumentDetail, type DocumentFolder } from '@/services/business/docbox/documentService';
import { DocumentUpdateRequestSchema } from '@/types/generated-zod';
import { documentNote, documentTitle } from './DocumentUploadDialog';
import { folderOptions } from './document-text';

const LABELS = { docTtl: '제목', docCn: '설명', docFldrSn: '폴더' };
export const documentEditSchema = DocumentUpdateRequestSchema.omit({ version: true }).extend({ docTtl: documentTitle, docCn: documentNote });
type EditValues = z.infer<typeof documentEditSchema>;

/** 제목과 설명을 고치고 같은 문서함의 다른 폴더로 옮긴다. 버전은 늘지 않는다. */
export function DocumentEditDialog({ document, folders, onClose }: { document: DocumentDetail; folders: DocumentFolder[]; onClose: () => void }) {
  const [opened] = useState(document);
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const defaultValues = useMemo<EditValues>(() => ({ docTtl: opened.docTtl, docCn: opened.docCn ?? '', docFldrSn: opened.docFldrSn }), [opened]);
  const form = useAppForm(documentEditSchema, { defaultValues }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const overtaken = document.version !== opened.version && !pending;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  useUnsavedChanges({ dirty: form.formState.isDirty, pending });

  const handleSubmit = async (values: EditValues) => {
    try {
      await documentService.update(opened.kpngDocSn, { ...values, version: opened.version });
      toast('문서를 고쳤습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '문서를 고치지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshDocuments(queryClient);
    }
  };

  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title="제목·설명·폴더 고치기" maxWidth="lg" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="document-edit-form" disabled={pending || overtaken || !canPermission(user, 'DOC_UPDATE')} aria-busy={pending || undefined}>{pending ? '저장 중…' : '저장'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="document-edit-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <div className="space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            {overtaken && <p role="alert" className="text-sm">그사이 문서가 바뀌었습니다. 적은 내용을 복사해 두고 창을 닫은 뒤 바뀐 문서를 확인해 주세요.</p>}
            <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)]">
              <FormField control={form.control} name="docTtl" required render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.docTtl}</FormLabel>
                  <FormControl><Input {...field} maxLength={200} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="docCn" render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.docCn}</FormLabel>
                  <FormControl><Textarea {...field} maxLength={1000} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="docFldrSn" required render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.docFldrSn}</FormLabel>
                  <FormControl>
                    <NativeSelect {...field} onChange={(event) => field.onChange(Number(event.target.value))}>
                      {folderOptions(folders).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                    </NativeSelect>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            </fieldset>
          </div>
        </form>
      </Form>
    </StandardModal>
  );
}
