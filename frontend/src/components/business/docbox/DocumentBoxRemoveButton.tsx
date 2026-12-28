'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { documentKeys, documentService, refreshDocuments, type ManagedDocumentBoxDetail } from '@/services/business/docbox/documentService';

/** 문서와 휴지통이 모두 빈 문서함을 지운다. 비었는지는 서버가 본다. */
export function DocumentBoxRemoveButton({ box, disabled = false, onRemoved }: { box: ManagedDocumentBoxDetail; disabled?: boolean; onRemoved: () => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const removing = useSingleFlight();
  if (!canPermission(user, 'DOC_BOX_DELETE')) return null;
  const handleRemove = () => removing.run(async () => {
    if (!await confirm({ title: '문서함 삭제', message: `‘${box.docBoxNm}’ 문서함과 그 폴더를 지웁니다. 문서나 휴지통에 남은 문서가 있으면 지우지 못합니다. 되돌릴 수 없습니다.`, confirmText: '삭제', variant: 'destructive' })) return;
    let gone: readonly unknown[] | undefined;
    try {
      await documentService.removeBox(box.docBoxSn, box.version);
      gone = documentKeys.managedDetail(box.docBoxSn);
      toast('문서함을 지웠습니다.', 'success');
      onRemoved();
    } catch (error) {
      toast(failureMessage(error, '문서함을 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshDocuments(queryClient, gone);
    }
  });
  return <Button type="button" variant="outline" className="mr-auto" disabled={disabled || removing.pending} aria-busy={removing.pending || undefined} onClick={() => { void handleRemove(); }}>문서함 삭제</Button>;
}
