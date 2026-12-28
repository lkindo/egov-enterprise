'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { documentKeys, documentService, refreshDocuments } from '@/services/business/docbox/documentService';

/** 휴지통에 있는 문서를 되돌리거나 기다리지 않고 지운다. `onPurged` 는 지운 문서의 화면을 떠날 때 쓴다. */
export function DocumentTrashButtons({ document, onPurged }: { document: { kpngDocSn: number; version: number; docTtl: string }; onPurged?: () => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const restoring = useSingleFlight();
  const purging = useSingleFlight();
  const pending = restoring.pending || purging.pending;
  const handleRestore = () => restoring.run(async () => {
    try {
      await documentService.restore(document.kpngDocSn, document.version);
      toast('문서를 되돌렸습니다. 있던 폴더가 지워졌으면 맨 위 폴더에 있습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '문서를 되돌리지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshDocuments(queryClient);
    }
  });
  const handlePurge = () => purging.run(async () => {
    if (!await confirm({ title: '문서 영구 삭제', message: `‘${document.docTtl}’ 문서를 모든 버전의 파일까지 지웁니다. 되돌릴 수 없습니다.`, confirmText: '영구 삭제', variant: 'destructive' })) return;
    let gone: readonly unknown[] | undefined;
    try {
      await documentService.purge(document.kpngDocSn, document.version);
      gone = documentKeys.detail(document.kpngDocSn);
      toast('문서를 지웠습니다.', 'success');
      onPurged?.();
    } catch (error) {
      toast(failureMessage(error, '문서를 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshDocuments(queryClient, gone);
    }
  });
  return (
    <div className="flex flex-wrap gap-2">
      {canPermission(user, 'DOC_UPDATE') && <Button type="button" variant="outline" size="sm" disabled={pending} aria-busy={restoring.pending || undefined} onClick={() => { void handleRestore(); }}><span className="sr-only">{document.docTtl}</span> 되돌리기</Button>}
      {canPermission(user, 'DOC_DELETE') && <Button type="button" variant="outline" size="sm" disabled={pending} aria-busy={purging.pending || undefined} onClick={() => { void handlePurge(); }}><span className="sr-only">{document.docTtl}</span> 영구 삭제</Button>}
    </div>
  );
}
