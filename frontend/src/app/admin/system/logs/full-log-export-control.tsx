'use client';

import { useState, type ReactNode } from 'react';
import { FileDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { exportCapExceededMessage, isOverExportCap } from '@/app/components/patterns/full-result-export';

/**
 * 전체 로그 xlsx 다운로드 상한 확인 및 사유 모달 열림 상태 관리.
 */
export function useFullLogExportDialog(totalCount: number | undefined, onError: (message: string) => void) {
  const [exportOpen, setExportOpen] = useState(false);

  const openExport = () => {
    if (totalCount === undefined) return;
    if (isOverExportCap(totalCount)) {
      onError(exportCapExceededMessage(totalCount));
      return;
    }
    setExportOpen(true);
  };

  const closeExport = () => setExportOpen(false);

  return { exportOpen, openExport, closeExport };
}

/**
 * 로그 목록 툴바의 '전체 결과 엑셀 다운로드' 버튼.
 */
export function FullLogExportButton({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={onClick}
      className="gap-2 border-primary/40 text-xs font-bold text-primary hover:bg-primary/5 hover:text-primary"
    >
      <FileDown size={16} aria-hidden="true" />
      {children}
    </Button>
  );
}
