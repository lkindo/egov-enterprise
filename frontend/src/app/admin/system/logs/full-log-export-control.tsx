'use client';

import { useState, type ReactNode } from 'react';
import { FileDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { exportCapExceededMessage, isOverExportCap } from '@/app/components/patterns/full-result-export';

/**
 * 전체 로그 xlsx 다운로드 상한 확인 및 사유 모달 열림 상태 관리.
 */
export function useFullLogExportDialog({
  totalCount, userId, filterKey, canExport, blocked = totalCount === undefined, onError,
}: {
  totalCount: number | undefined;
  userId: string | undefined;
  /** 로그인 로그는 인계 조건이 바뀌었을 때 제출 단계에서 안내하고 반출을 거부한다. */
  filterKey?: string;
  canExport: boolean;
  blocked?: boolean;
  onError: (message: string) => void;
}) {
  const exportScope = JSON.stringify([userId, filterKey, canExport]);
  const [openScope, setOpenScope] = useState<string | null>(null);
  const exportOpen = openScope === exportScope && canExport;
  if (openScope !== null && !exportOpen) setOpenScope(null);

  const openExport = () => {
    if (!canExport || blocked) return;
    if (totalCount !== undefined && isOverExportCap(totalCount)) {
      onError(exportCapExceededMessage(totalCount));
      return;
    }
    setOpenScope(exportScope);
  };

  const closeExport = () => setOpenScope(null);
  return { exportScope, exportOpen, openExport, closeExport };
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
