'use client';

import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { documentService, refreshDocuments, type DocumentFolder } from '@/services/business/docbox/documentService';
import { DocumentCreateRequestSchema } from '@/types/generated-zod';
import { DocumentFileField } from './DocumentFileField';
import { DocumentFolderField, FOLDER_GONE, folderPresent } from './DocumentFolderField';

const LABELS = { docFldrSn: '올릴 폴더', file: '파일', docTtl: '제목', docCn: '설명' };
export const pickedFile = z.custom<File>((value) => value instanceof File, '올릴 파일을 골라 주세요.');
export const documentTitle = DocumentCreateRequestSchema.shape.docTtl.trim().min(1, '제목을 입력하세요.').max(200, '제목은 200자까지 입력할 수 있습니다.');
export const documentNote = z.string().trim().max(1000, '설명은 1,000자까지 입력할 수 있습니다.');
export const documentUploadSchema = DocumentCreateRequestSchema.pick({ docFldrSn: true, docTtl: true }).extend({
  docFldrSn: DocumentCreateRequestSchema.shape.docFldrSn.positive('올릴 폴더를 고르세요.'), file: pickedFile, docTtl: documentTitle, docCn: documentNote,
});
type UploadValues = z.infer<typeof documentUploadSchema>;

/** 새 문서를 올린다. 보고 있던 폴더를 골라 두고, 그사이 그 폴더가 지워졌으면 고른 파일을 든 채 다시 고르게 한다. */
export function DocumentUploadDialog({ initialFolder, folders, onClose }: { initialFolder: number; folders: DocumentFolder[]; onClose: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const defaultValues = useMemo(() => ({ docFldrSn: initialFolder, docTtl: '', docCn: '' }), [initialFolder]);
  const form = useAppForm<typeof documentUploadSchema, UploadValues>(documentUploadSchema, { defaultValues }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  useUnsavedChanges({ dirty: form.formState.isDirty, pending });

  const handleSubmit = async ({ docFldrSn, file, docTtl, docCn }: UploadValues) => {
    if (!folderPresent(folders, docFldrSn)) {
      form.setError('docFldrSn', { message: FOLDER_GONE }, { shouldFocus: true });
      return;
    }
    try {
      await documentService.upload({ docFldrSn, docTtl, ...(docCn ? { docCn } : {}) }, file);
      toast('문서를 올렸습니다.', 'success');
      onClose();
    } catch (error) {
      // 올릴 수 있는지 볼 때 이미 지워진 폴더는 없는 문서함과 같은 답으로 온다.
      if (getHttpStatus(error) === 404) form.setError('docFldrSn', { message: FOLDER_GONE }, { shouldFocus: true });
      else if (!form.applyServerErrors(error)) toast(failureMessage(error, '문서를 올리지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      void refreshDocuments(queryClient);
    }
  };

  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title="문서 올리기" maxWidth="lg" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="document-upload-form" disabled={pending || !canPermission(user, 'DOC_CREATE')} aria-busy={pending || undefined}>{pending ? '올리는 중…' : '올리기'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="document-upload-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <DocumentFolderField label={LABELS.docFldrSn} folders={folders} />
            <DocumentFileField disabled={pending} onPick={(file) => {
              // 제목을 아직 적지 않았으면 파일 이름에서 확장자를 뗀 것으로 채운다.
              if (!form.getValues('docTtl').trim()) form.setValue('docTtl', file.name.replace(/\.[^.]+$/, '').slice(0, 200), { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
            }} />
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
                <FormDescription>무엇에 쓰는 문서인지 적어 두면 다음 사람이 찾기 쉽습니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
