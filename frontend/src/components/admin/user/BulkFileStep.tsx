'use client';

import { useRef } from 'react';
import { FileDown, FileUp, RefreshCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';

const XLSX_ACCEPT = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 일괄 등록의 첫 단계 — 서식 내려받기와 파일 고르기. 고른 파일은 저장하지 않고 검사만 한다. */
export function BulkFileStep({ description, fileName, checking, disabled = false, error, onDownloadTemplate, onSelectFile }: {
  description: string;
  /** 지금 검사 결과를 보이는 파일. 없으면 아직 고르지 않았다. */
  fileName: string | null;
  checking: boolean;
  disabled?: boolean;
  error: string | null;
  onDownloadTemplate: () => void;
  onSelectFile: (file: File) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{description}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" onClick={onDownloadTemplate} disabled={disabled} className="gap-1.5">
          <FileDown size={16} aria-hidden="true" /> 서식 내려받기
        </Button>
        <Button type="button" variant={fileName ? 'outline' : 'default'} onClick={() => inputRef.current?.click()} disabled={disabled || checking} aria-busy={checking || undefined} className="gap-1.5">
          {checking
            ? <><RefreshCcw size={16} aria-hidden="true" className="animate-spin" /> 검사 중…</>
            : <><FileUp size={16} aria-hidden="true" /> {fileName ? '다른 파일 고르기' : '파일 고르기'}</>}
        </Button>
        {fileName && <span className="min-w-0 truncate text-sm">{fileName}</span>}
        <input
          ref={inputRef} type="file" accept={XLSX_ACCEPT} hidden aria-label="등록할 엑셀 파일"
          onChange={(event) => {
            const file = event.target.files?.[0];
            // 같은 파일을 고쳐 다시 골라도 change 가 오게 비운다.
            event.target.value = '';
            if (file) onSelectFile(file);
          }}
        />
      </div>
      {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive-emphasis">{error}</p>}
    </div>
  );
}
