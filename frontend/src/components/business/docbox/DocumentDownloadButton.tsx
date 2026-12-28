'use client';

import { Download } from 'lucide-react';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { failureMessage } from '@/lib/safe-error-log';
import { downloadDocument } from './document-text';

/** 버전 하나를 내려받는다. 같은 화면에 여럿 있으므로 무엇을 받는지 이름에 넣는다. */
export function DocumentDownloadButton({ atchFileSn, fileName, label }: { atchFileSn?: number | null; fileName: string; label: string }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const downloading = useSingleFlight();
  if (atchFileSn == null || !canPermission(user, 'FILE_READ') || !canPermission(user, 'FILE_DOWNLOAD')) return null;
  const handleDownload = () => downloading.run(async () => {
    try {
      await downloadDocument(atchFileSn, fileName);
    } catch (error) {
      toast(failureMessage(error, '파일을 내려받지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    }
  });
  return (
    <Button type="button" variant="ghost" size="sm" disabled={downloading.pending} aria-busy={downloading.pending || undefined} onClick={() => { void handleDownload(); }}>
      <Download size={14} aria-hidden="true" /> <span className="sr-only">{label}</span> 내려받기
    </Button>
  );
}
