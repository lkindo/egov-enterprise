'use client';

import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import type { QueryClient } from '@tanstack/react-query';
import type { useToast } from '@/app/components/ui/toast';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { toDisplayDateTime } from '@/lib/format-date';
import { failureMessage } from '@/lib/safe-error-log';
import { approvalQueryOptions } from '@/queries/approval-query-options';
import type { InformalSanctionDto } from '@/services/business/user/approval/ApprovalUserService';
import { fileService } from '@/services/foundation/file/FileService';
import { attachmentName, formatFileSize } from './ApprovalAttachmentList';
import type { ApprovalPrintData } from './ApprovalPrintDocument';

/** 보고 있는 문서의 한 순간. 권한이나 문서, 차수, 버전, 상태가 달라지면 앞서 만든 인쇄용 문서는 쓰지 않는다. */
const printKey = (authScopeKey: string, document: InformalSanctionDto | undefined) => (document
  ? [authScopeKey, document.ifmlAtrzSn, document.atrzCycl, document.version, document.aprvYn].join('/') : '');

/**
 * 결재 문서 인쇄. 누를 때 첨부 목록과 상세를 다시 읽는다 — 열어 둔 사이 다른 사람이 처리했거나 열람할 수 없게 됐을 수 있다. 하나라도 읽지
 * 못했거나 문서가 달라졌으면 인쇄하지 않는다. 상세를 나중에 읽어, 첨부를 읽는 사이에 바뀐 문서도 알아챈다.
 *
 * 만든 인쇄본은 그 인쇄 한 번만 쓴다. 남겨 두면 열람할 수 없게 된 뒤에도 브라우저 메뉴의 인쇄가 옛 내용을 뽑는다. 인쇄가 끝났다는 신호
 * (afterprint)는 브라우저에 따라 뽑기 전에 오므로, 인쇄 창에서 돌아와 화면을 누르거나 키를 칠 때 비운다.
 */
export function useApprovalPrint({ queryClient, toast, authScopeKey, shown, printedBy }: {
  queryClient: QueryClient;
  toast: ReturnType<typeof useToast>['toast'];
  authScopeKey: string;
  shown: InformalSanctionDto | undefined;
  printedBy: string;
}) {
  const flight = useSingleFlight();
  const [prepared, setPrepared] = useState<{ key: string; data: ApprovalPrintData } | null>(null);
  const shownKey = printKey(authScopeKey, shown);
  // 다른 문서로 옮겼다 돌아와도 되살아나지 않게 지운다(렌더 중 조정).
  if (prepared && prepared.key !== shownKey) setPrepared(null);
  useEffect(() => {
    if (!prepared) return;
    const discard = () => setPrepared(null);
    window.addEventListener('pointerdown', discard, true);
    window.addEventListener('keydown', discard, true);
    return () => {
      window.removeEventListener('pointerdown', discard, true);
      window.removeEventListener('keydown', discard, true);
    };
  }, [prepared]);

  const print = () => flight.run(async () => {
    if (shown?.ifmlAtrzSn === undefined) return;
    setPrepared(null);
    try {
      const files = shown.atchFileSn ? await fileService.getFileList(shown.atchFileSn, { suppressErrorToast: true }) : [];
      const latest = await queryClient.fetchQuery({ ...approvalQueryOptions.detail(shown.ifmlAtrzSn, authScopeKey), staleTime: 0 });
      if (printKey(authScopeKey, latest) !== shownKey) {
        toast('그사이 문서가 바뀌었습니다. 새로 불러온 내용을 확인한 뒤 다시 인쇄해 주세요.', 'info');
        return;
      }
      flushSync(() => setPrepared({
        key: shownKey,
        data: {
          document: latest, printedBy, printedAt: toDisplayDateTime(new Date()),
          files: files.map((file) => ({ name: attachmentName(file), size: formatFileSize(file.fileMg) })),
        },
      }));
      // 읽는 동안 다른 문서로 옮겼으면 인쇄용 문서가 그려지지 않는다.
      if (window.document.querySelector('[data-print-document]')) window.print();
    } catch (error) {
      toast(failureMessage(error, '문서와 첨부 목록을 모두 읽지 못해 인쇄하지 않았습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    }
  });

  return { print, printing: flight.pending, printData: prepared?.key === shownKey ? prepared.data : null };
}
