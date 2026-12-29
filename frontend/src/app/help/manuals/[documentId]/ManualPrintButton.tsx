'use client';

import { useQueries } from '@tanstack/react-query';
import { Printer, RefreshCw } from 'lucide-react';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import type { HelpManualShot } from '@/services/business/user/help/HelpUserService';
import { manualShotQuery } from './ManualShot';

/**
 * 매뉴얼만 담은 인쇄 창을 연다(globals.css 의 data-print-page). PDF 는 그 창에서 대상을 'PDF로 저장'으로 골라 받는다.
 * 빠진 사진은 저장한 파일에서 뒤늦게 드러나므로, 사진을 모두 받기 전에는 창을 열지 않는다.
 */
export function ManualPrintButton({ documentId, shots }: { documentId: string; shots: readonly HelpManualShot[] }) {
  const { toast } = useToast();
  const pictures = useQueries({ queries: shots.map((shot) => manualShotQuery(documentId, shot.shotId)) });
  const failed = pictures.filter((picture) => picture.isError);

  const print = async () => {
    try {
      // 다 풀리지 않은 사진은 빈칸으로 찍힌다.
      await Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>('[data-print-page] img'), (image) => image.decode()));
    } catch {
      toast('그리지 못한 사진이 있어 인쇄 창을 열지 않았습니다. 화면을 새로 고쳐 주세요.', 'error');
      return;
    }
    window.print();
  };

  if (pictures.some((picture) => picture.isPending)) {
    return <Button type="button" variant="outline" size="sm" disabled><Printer size={16} aria-hidden="true" /> 사진을 받는 중</Button>;
  }
  if (failed.length > 0) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => failed.forEach((picture) => { void picture.refetch(); })}>
        <RefreshCw size={16} aria-hidden="true" /> 사진 다시 받기
      </Button>
    );
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => { void print(); }}>
      <Printer size={16} aria-hidden="true" /> 인쇄·PDF 저장
    </Button>
  );
}
