'use client';

import React, { useState, useCallback, useLayoutEffect, useRef } from 'react';
import { Upload, X, FileIcon, CheckCircle2, AlertCircle, Loader2, Hourglass } from 'lucide-react';
import { cn } from '@/lib/utils';
// [2026-09-20] framer-motion 을 걷었다 — 드롭존 확대·아이콘 바운스·첨부 행 진입 모션은 첨부 결과 도달만 늦춘다(카탈로그 §3).
import { useToast } from './toast';
import { SERVER_MAX_FILE_SIZE_MB, SERVER_UPLOAD_ACCEPT, formatMegabytes } from '@/lib/attachments/server-upload-limits';
import { selectInputFiles } from '@/lib/attachments/select-input-files';

/** FileService와 tb_file_detail.orgnl_file_nm의 원본 파일명 상한. */
const MAX_FILENAME_LENGTH = 300;

interface FileState {
  file: File;
  progress: number;
  status: 'uploading' | 'completed' | 'error' | 'pending';
  id: string;
}

type UploadFile = (file: File, onProgress: (progress: number) => void) => Promise<unknown>;

interface UploaderBaseProps {
  onFilesChange?: (files: File[]) => void;
  disabled?: boolean;
  maxFiles?: number;
  maxSizeMB?: number;
  accept?: string;
  /**
   * 네이티브 폼 제출에 싣는 이름(opt-in). 주면 그 이름의 숨긴 파일 입력이 첨부 목록과 같은 파일을 같은 순서로 갖는다. 주지 않으면
   * 첨부는 onFilesChange 로만 나간다 — 고르는 입력에는 이름이 없어 폼 제출에 실리지 않는다.
   */
  name?: string;
  className?: string;
}

/**
 * 자동 업로드는 실제로 올리는 함수(onUpload)가 있어야 한다 — 함수 없이 자동 모드를 켜면 올리지 않은 파일을 가짜 진행률로
 * '완료'라고 그리게 된다. 형식이 그 조합을 막고, 형식 밖에서 함수가 비어 오면 자동으로 올리지 않고 대기(폼 제출 때 올림)로 둔다.
 */
type StandardFileUploaderProps = UploaderBaseProps & (
  | { isAutoUpload: true; onUpload: UploadFile }
  | { isAutoUpload?: false; onUpload?: UploadFile }
);

// accept 속성(확장자/MIME)에 따른 파일 허용 여부 검사 (드래그&드롭은 브라우저 accept 필터를 우회하므로 수동 검증 필요)
function isFileTypeAccepted(file: File, accept: string): boolean {
  const normalized = (accept ?? '').trim();
  if (!normalized || normalized === '*' || normalized === '*/*') return true;

  const tokens = normalized.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) return true;

  const fileName = file.name.toLowerCase();
  const fileType = (file.type || '').toLowerCase();

  return tokens.some(token => {
    if (token === '*' || token === '*/*') return true;
    // 확장자 매칭 (예: .pdf)
    if (token.startsWith('.')) return fileName.endsWith(token);
    // MIME 그룹 매칭 (예: image/*)
    if (token.endsWith('/*')) return fileType.startsWith(token.slice(0, token.length - 1));
    // 정확한 MIME 매칭 (예: application/pdf)
    return fileType === token;
  });
}

/** 같은 파일인지 가르는 값. 브라우저는 고른 파일의 경로를 주지 않아 이름·크기·수정 시각으로 본다. */
function fileIdentity(file: File): string {
  return [file.name, file.size, file.lastModified].join('\n');
}

function clampProgress(progress: number): number {
  if (!Number.isFinite(progress)) return 0;
  return Math.min(100, Math.max(0, progress));
}

export function StandardFileUploader({
  onFilesChange,
  onUpload,
  isAutoUpload = false,
  disabled = false,
  maxFiles = 5,
  // [2026-09-27 DIP B5 F9] 기본값을 서버(FileService)가 받는 확장자·파일당 크기로 둔다. 종전 기본값은 모든 형식이라,
  //   고른 파일이 저장할 때 415 로 거부되는 것을 사용자가 뒤늦게 알았다.
  maxSizeMB = SERVER_MAX_FILE_SIZE_MB,
  accept = SERVER_UPLOAD_ACCEPT,
  name,
  className
}: StandardFileUploaderProps) {
  const toast = useToast();
  const [fileStates, setFileStates] = useState<FileState[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const pickerRef = useRef<HTMLInputElement>(null);
  const submitInputRef = useRef<HTMLInputElement>(null);
  // null 처럼 함수가 아닌 값도 올리는 함수가 없는 것이다 — undefined 만 거르면 자동 모드가 켜진 채 아무것도 올리지 않는다.
  const autoUpload = isAutoUpload && typeof onUpload === 'function';

  // 첨부 목록의 파일 구성을 바꾸는 유일한 자리다. 제출용 입력을 그때마다 목록과 같은 파일·순서로 다시 써서, 네이티브 폼 제출이
  //   화면 목록과 같은 파일을 싣는다. 고르는 입력은 여기에 끼지 않는다 — 고르는 일과 제출할 목록은 다른 입력이 맡는다.
  const commit = useCallback((next: FileState[]) => {
    setFileStates(next);
    selectInputFiles(submitInputRef.current, next.map(fs => fs.file));
  }, []);

  // 감싼 폼이 초기화되면 첨부 목록과 부모의 파일 상태도 비운다 — 브라우저는 제출용 입력만 비우므로, 두면 화면에는 남고 제출에는
  //   없는 목록이 된다. 취소된 초기화는 따르지 않는다: document 에서 들어 폼과 React 처리기가 취소한 뒤에 판정한다.
  useLayoutEffect(() => {
    if (fileStates.length === 0) return;
    const onFormReset = (event: Event) => {
      if (event.defaultPrevented || event.target !== pickerRef.current?.form) return;
      commit([]);
      onFilesChange?.([]);
    };
    document.addEventListener('reset', onFormReset);
    return () => document.removeEventListener('reset', onFormReset);
  }, [commit, fileStates.length, onFilesChange]);

  // 실제 비동기 업로드 수행 핸들러
  const performActualUpload = useCallback(async (fileState: FileState) => {
    if (!onUpload) return;
    
    setFileStates(prev => prev.map(f => 
      f.id === fileState.id ? { ...f, status: 'uploading', progress: 0 } : f
    ));

    try {
      await onUpload(fileState.file, (p) => {
        setFileStates(prev => prev.map(f => 
          f.id === fileState.id ? { ...f, progress: clampProgress(p) } : f
        ));
      });
      setFileStates(prev => prev.map(f => 
        f.id === fileState.id ? { ...f, progress: 100, status: 'completed' } : f
      ));
    } catch {
      setFileStates(prev => prev.map(f => 
        f.id === fileState.id ? { ...f, status: 'error' } : f
      ));
      toast.error(`${fileState.file.name} 업로드에 실패했습니다.`);
    }
  }, [onUpload, toast]);

  const handleFiles = useCallback((files: File[]) => {
    if (disabled) return;
    const validFiles = files.filter(file => {
      if (file.name.length > MAX_FILENAME_LENGTH) {
        toast.error('파일명은 확장자를 포함해 300자 이내로 지정해 주세요.');
        return false;
      }
      // 형식 검증: 드래그&드롭 파일은 input의 accept 필터를 우회하므로 여기서 직접 차단한다.
      const isTypeValid = isFileTypeAccepted(file, accept);
      if (!isTypeValid) {
        toast.error(`${file.name} 형식은 첨부할 수 없습니다.`);
        return false;
      }
      const isSizeValid = file.size <= maxSizeMB * 1024 * 1024;
      if (!isSizeValid) {
        toast.error(`${file.name} 크기가 ${formatMegabytes(maxSizeMB)}를 초과합니다.`);
        return false;
      }
      return true;
    });

    // 이미 붙은 파일은 다시 붙이지 않는다. 고르는 입력을 매번 비워 같은 파일도 다시 고를 수 있으므로 중복은 여기서 거른다.
    const attached = new Set(fileStates.map(fs => fileIdentity(fs.file)));
    const freshFiles = validFiles.filter(file => {
      const identity = fileIdentity(file);
      if (attached.has(identity)) {
        toast.error(`${file.name} 파일은 이미 첨부되어 있습니다.`);
        return false;
      }
      attached.add(identity);
      return true;
    });

    // 개수 초과: 남은 슬롯을 넘기면 조용히 버리지 않고 사용자에게 알린 뒤 슬롯만큼만 추가한다.
    const remainingSlots = maxFiles - fileStates.length;
    if (freshFiles.length > remainingSlots) {
      toast.error(`최대 ${maxFiles}개까지 첨부할 수 있습니다.`);
    }

    const newFileStates: FileState[] = freshFiles.map(file => {
      return {
        file,
        progress: 0,
        status: autoUpload ? ('uploading' as const) : ('pending' as const),
        id: Math.random().toString(36).substring(7)
      };
    }).slice(0, Math.max(0, remainingSlots));

    if (newFileStates.length > 0) {
      const updatedStates = [...fileStates, ...newFileStates];
      commit(updatedStates);
      onFilesChange?.(updatedStates.map(fs => fs.file));
      
      if (autoUpload) newFileStates.forEach(fs => { void performActualUpload(fs); });
      toast.success(`${newFileStates.length}개의 파일이 추가되었습니다.`);
    }
  }, [disabled, fileStates, maxFiles, maxSizeMB, accept, onFilesChange, autoUpload, performActualUpload, toast, commit]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    const picked = Array.from(e.target.files ?? []);
    // 고른 파일을 꺼낸 뒤 입력을 비운다. 비워 두어야 방금 지운 파일이나 이미 붙은 파일을 다시 골라도 change 가 난다.
    e.target.value = '';
    handleFiles(picked);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (disabled) return;
    if (e.dataTransfer.files) {
      handleFiles(Array.from(e.dataTransfer.files));
    }
  };

  const removeFile = (id: string) => {
    if (disabled) return;
    const updatedStates = fileStates.filter(fs => fs.id !== id);
    commit(updatedStates);
    onFilesChange?.(updatedStates.map(fs => fs.file));
  };

  return (
    <div className={cn("space-y-2", className)}>
      {/* Drop Zone */}
      <label
        aria-disabled={disabled || undefined}
        onDragOver={(e) => {
          e.preventDefault();
          if (disabled) return;
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={onDrop}
        className={cn(
          "relative flex w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed px-3 py-4 transition-colors focus-within:outline-none focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2",
          disabled
            ? "cursor-not-allowed border-border bg-muted/40 opacity-60"
            : isDragging
              ? "cursor-pointer border-primary bg-primary/10"
              : "cursor-pointer border-border bg-background hover:bg-muted"
        )}
      >
        <div className="flex flex-col items-center gap-1">
          <Upload size={20} aria-hidden="true" className={cn("shrink-0", isDragging ? "text-primary" : "text-muted-foreground")} />
          <p className="text-[length:var(--font-size-body)] font-medium text-foreground">
            {isDragging ? "여기에 파일을 놓으세요" : "클릭하거나 파일을 이곳에 드래그하세요"}
          </p>
          <p className="text-xs text-muted-foreground">
            최대 {maxFiles}개 파일 / {formatMegabytes(maxSizeMB)} 제한
          </p>
        </div>
        <input ref={pickerRef} type="file" aria-label="파일 첨부 선택" className="sr-only" multiple accept={accept} disabled={disabled} onChange={handleFileChange} />
      </label>
      {/* 네이티브 폼 제출용 입력. 고르는 입력과 따로 두고 commit 이 목록과 같게 쓴다 — 보이지도 초점을 받지도 않는다. */}
      {name ? <input ref={submitInputRef} name={name} type="file" multiple hidden aria-hidden="true" disabled={disabled} /> : null}

      {/* File List */}
      <div className="space-y-1">
        {fileStates.map((fs) => (
          <div
            key={fs.id}
            className="flex items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded",
                fs.status === 'completed' ? "bg-success/10 text-success-emphasis" : "bg-muted text-muted-foreground"
              )}>
                {fs.status === 'uploading' ? <Loader2 size={16} aria-hidden="true" className="animate-spin" /> :
                 fs.status === 'pending' ? <Hourglass size={16} aria-hidden="true" /> : <FileIcon size={16} aria-hidden="true" />}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-[length:var(--font-size-body)] font-medium text-foreground">
                    {fs.file.name}
                  </p>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {(fs.file.size / 1024 / 1024).toFixed(2)} MB
                  </span>
                </div>
                {fs.status === 'pending' ? (
                  <p className="text-xs leading-tight text-muted-foreground">
                    첨부 대기 중 (폼 제출 시 최종 업로드됨)
                  </p>
                ) : (
                  <div
                    role="progressbar"
                    aria-label={`${fs.file.name} 업로드 진행률`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(fs.progress)}
                    className="relative h-1 w-full overflow-hidden rounded bg-muted"
                  >
                    <div
                      style={{ width: `${fs.progress}%` }}
                      className={cn(
                        "absolute inset-y-0 left-0 rounded",
                        fs.status === 'completed' ? "bg-success"
                          : fs.status === 'error' ? "bg-destructive" : "bg-primary"
                      )}
                    />
                  </div>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {fs.status === 'completed' ? (
                <CheckCircle2 size={16} aria-hidden="true" className="text-success-emphasis" />
              ) : fs.status === 'error' ? (
                <AlertCircle size={16} aria-hidden="true" className="text-destructive-emphasis" />
              ) : null}
              <button
                type="button"
                aria-label={`${fs.file.name} 첨부 파일 삭제`}
                disabled={disabled}
                onClick={() => removeFile(fs.id)}
                className="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-emphasis focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-40"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
