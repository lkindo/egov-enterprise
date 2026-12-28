'use client';

import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { documentService, refreshDocuments, type DocumentDetail } from '@/services/business/docbox/documentService';
import { DocumentVersionRequestSchema } from '@/types/generated-zod';
import { DocumentDownloadButton } from './DocumentDownloadButton';
import { DocumentFileField } from './DocumentFileField';
import { pickedFile } from './DocumentUploadDialog';
import { documentMoment, MAX_VERSIONS, uploaderName, VERSION_LIMIT } from './document-text';

const LABELS = { file: '파일', chgCn: '바뀐 점' };
export const documentVersionSchema = DocumentVersionRequestSchema.omit({ version: true }).extend({
  file: pickedFile,
  chgCn: z.string().trim().max(200, '바뀐 점은 200자까지 입력할 수 있습니다.'),
});

type VersionValues = z.infer<typeof documentVersionSchema>;

/**
 * 새 버전 올리기. 창을 연 때의 문서에 이어 올린다. 그사이 다른 사람이 먼저 올렸으면 누가 언제 올렸는지 보이고, 확인한 뒤에만 고른 파일을 그대로 다시
 * 올리게 한다 — 파일은 합칠 수 없어서 앞사람이 고친 내용이 새 파일에 없을 수 있다.
 */
export function DocumentVersionDialog({ document, onClose }: { document: DocumentDetail; onClose: () => void }) {
  const [base, setBase] = useState(document);
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const defaultValues = useMemo(() => ({ chgCn: '' }), []);
  const form = useAppForm<typeof documentVersionSchema, VersionValues>(documentVersionSchema, { defaultValues }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const overtaken = document.version !== base.version && !pending;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);
  useUnsavedChanges({ dirty: form.formState.isDirty, pending });

  const handleSubmit = async ({ file, chgCn }: VersionValues) => {
    try {
      const verSeq = await documentService.uploadVersion(base.kpngDocSn, { version: base.version, ...(chgCn ? { chgCn } : {}) }, file);
      toast(`새 버전(${verSeq})을 올렸습니다.`, 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '새 버전을 올리지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshDocuments(queryClient);
    }
  };

  const [latest] = document.versions;
  const full = document.verSeq >= MAX_VERSIONS;
  const newer = latest && latest.verSeq > base.verSeq ? latest : undefined;
  return (
    <StandardModal isOpen onClose={requestClose} closeDisabled={pending} title="새 버전 올리기" maxWidth="lg" footer={(
      <>
        <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
        <Button type="submit" form="document-version-form" disabled={pending || overtaken || !canPermission(user, 'DOC_UPDATE')} aria-busy={pending || undefined}>{pending ? '올리는 중…' : '올리기'}</Button>
      </>
    )}>
      <Form {...form}>
        <form id="document-version-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <div className="space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            {overtaken && (
              <div role="alert" className="space-y-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                <p className="wrap-anywhere">{newer
                  ? `그사이 ${uploaderName(newer.uploaderNm)}님이 ${documentMoment(newer.uploadedDt)}에 새 버전(${newer.verSeq})을 올렸습니다. 그 내용이 고른 파일에 없을 수 있으니 확인해 주세요.`
                  : '그사이 문서의 제목이나 폴더가 바뀌었습니다. 확인한 뒤 이어서 올려 주세요.'}</p>
                {full && <p>{`${VERSION_LIMIT} 고른 파일은 이 창을 닫은 뒤 다시 골라 주세요.`}</p>}
                <div className="flex flex-wrap gap-2">
                  {newer && <DocumentDownloadButton atchFileSn={newer.atchFileSn} fileName={newer.orgnlFileNm} label={`버전 ${newer.verSeq}`} />}
                  {!full && <Button type="button" variant="outline" size="sm" onClick={() => setBase(document)}>확인했으니 이어서 올리기</Button>}
                </div>
              </div>
            )}
            <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)]">
              <DocumentFileField disabled={pending} />
              <FormField control={form.control} name="chgCn" render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.chgCn}</FormLabel>
                  <FormControl><Input {...field} maxLength={200} /></FormControl>
                  <FormDescription>금액 수정, 별첨 추가처럼 한 줄로 적어 두면 버전 목록에 보입니다.</FormDescription>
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
