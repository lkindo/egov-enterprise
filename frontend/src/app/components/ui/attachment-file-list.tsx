'use client';

import { useQuery } from '@tanstack/react-query';
import { Download, Paperclip, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { fileService } from '@/services/foundation/file/FileService';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useToast } from '@/app/components/ui/toast';
import { cn } from '@/lib/utils';

/** 본문과 함께 읽은 첨부 하나. */
export interface KnownAttachment {
  fileSn?: number | null;
  fileName?: string | null;
  fileSize?: number | null;
}

export interface AttachmentFileListProps {
  atchFileSn?: number | null;
  /** 본문과 같은 때에 읽은 목록. 주면 따로 조회하지 않는다 — 읽은 내용을 확인하고 저장하는 화면이 다른 때의 목록을 보이지 않게 한다. */
  files?: readonly KnownAttachment[];
  clearable?: boolean;
  cleared?: boolean;
  onToggleClear?: () => void;
  /**
   * 새로 고른 파일이 이 묶음을 대신한다. 일반 첨부 API 에는 기존 묶음에 더하는 경로가 없어 저장하면 새 묶음으로 바뀌고,
   * 기존 묶음은 다른 곳에서 쓰지 않으면 지워진다 — 저장 전에 알리고, 함께 두려면 내려받아 다시 고르게 한다.
   * 이 동안에는 제거/유지 단추를 숨긴다: 새 파일이 남아 있으면 무엇을 눌러도 저장 결과는 교체 하나뿐이다.
   */
  replacing?: boolean;
  title?: string;
  className?: string;
}

export const ATTACHMENT_REPLACING_NOTICE = '새로 고른 파일로 바뀝니다. 저장하면 기존 첨부는 남지 않습니다.';
const ATTACHMENT_KEEP_HINT = '함께 두려면 기존 파일을 내려받아 다시 골라 주세요.';
const ATTACHMENT_UNDO_HINT = '바꾸지 않으려면 새로 고른 파일을 빼 주세요.';

export const attachmentFileListQueryKey = (atchFileSn: number) =>
  ['attachment-file-list', atchFileSn] as const;

function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentFileList({
  atchFileSn,
  files: known,
  clearable = false,
  cleared = false,
  onToggleClear,
  replacing = false,
  title = '첨부파일',
  className,
}: AttachmentFileListProps) {
  const user = useOptionalAuth()?.user;
  // 목록을 함께 받았으면 읽을 수 있는지는 그 응답을 만든 서버가 이미 판정했다.
  const canReadList = known !== undefined || canPermission(user, 'FILE_READ');
  const canDownload = canPermission(user, 'FILE_DOWNLOAD');
  const toastApi = useToast();

  const enabled = typeof atchFileSn === 'number' && atchFileSn > 0;
  const { data, isLoading: isFetchingList, isError: isListError, refetch } = useQuery({
    queryKey: attachmentFileListQueryKey(atchFileSn ?? 0),
    queryFn: ({ signal }) => fileService.getFileList(atchFileSn ?? 0, { signal, suppressErrorToast: true }),
    enabled: enabled && canReadList && known === undefined,
    retry: false,
    // 본문 옆의 보조 조회다 — 첫 5xx 도 오류 경계로 올리지 않고 아래 인라인 실패 문구와 다시 시도로 다룬다.
    throwOnError: false,
  });

  if (!enabled) return null;

  // 목록을 받았으면 같은 묶음을 조회한 다른 화면의 실패나 대기를 여기에 보이지 않는다.
  const isLoading = known === undefined && isFetchingList;
  const isError = known === undefined && isListError;
  const files = known?.map((file) => ({ atchFileSn: atchFileSn ?? 0, fileSn: file.fileSn ?? 0, orignlFileNm: file.fileName ?? undefined, fileMg: file.fileSize ?? undefined }))
    ?? (Array.isArray(data) ? data : []);
  if (canReadList && !clearable && !isLoading && !isError && files.length === 0) {
    return null;
  }

  const handleDownload = async (fileSn: number, fileName?: string) => {
    try {
      await fileService.downloadFile(atchFileSn, fileSn, fileName);
    } catch {
      const msg = '첨부파일을 내려받지 못했습니다.';
      if (typeof toastApi.error === 'function') {
        toastApi.error(msg);
      } else {
        toastApi.toast(msg, 'error');
      }
    }
  };

  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-muted/20 p-3 space-y-2',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
          <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{title}</span>
          {canReadList && files.length > 0 && (
            <Badge variant="secondary" className="text-[11px] font-medium">
              {files.length}개
            </Badge>
          )}
        </div>
        {clearable && onToggleClear && !replacing && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onToggleClear}
            className="px-2 text-xs"
          >
            {cleared ? (
              <>
                <RotateCcw className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                기존 첨부 유지
              </>
            ) : (
              <>
                <X className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                기존 첨부 제거
              </>
            )}
          </Button>
        )}
      </div>

      {!canReadList && (
        <p className="text-xs text-muted-foreground">
          {cleared
            ? '저장 시 기존 첨부가 연결 해제됩니다.'
            : '첨부파일 목록을 볼 수 있는 권한이 없습니다.'}
        </p>
      )}

      {canReadList && isLoading && (
        <p className="text-xs text-muted-foreground">첨부파일 목록을 불러오는 중입니다.</p>
      )}

      {canReadList && !isLoading && isError && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-destructive-emphasis">
            첨부파일 목록을 불러오지 못했습니다.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            className="px-2 text-xs shrink-0"
          >
            다시 시도
          </Button>
        </div>
      )}

      {canReadList && !isLoading && !isError && files.length === 0 && clearable && (
        <p className="text-xs text-muted-foreground">
          {cleared
            ? '저장 시 기존 첨부가 연결 해제됩니다.'
            : '기존 첨부 묶음이 연결되어 있습니다.'}
        </p>
      )}

      {canReadList && files.length > 0 && (
        <ul className="space-y-1.5">
          {files.map((file) => {
            const sizeLabel = formatFileSize(file.fileMg);
            return (
              <li
                key={`${file.atchFileSn}-${file.fileSn}`}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs',
                  cleared && 'opacity-50 line-through',
                )}
              >
                {/* 교체 대기 중에는 내려받기 단추가 기존 파일을 지킬 유일한 길이라, 행을 흐리게 하지 않고 이름에만 취소선을 긋는다. */}
                <div className={cn('min-w-0 flex-1 truncate font-medium text-foreground', replacing && !cleared && 'line-through')}>
                  {file.orignlFileNm || `첨부파일 ${file.fileSn}`}
                  {sizeLabel && (
                    <span className="ml-2 font-normal text-muted-foreground">
                      ({sizeLabel})
                    </span>
                  )}
                </div>
                {canDownload && !cleared && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleDownload(file.fileSn, file.orignlFileNm)}
                    className="px-2 text-xs shrink-0"
                  >
                    <Download className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                    내려받기
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canReadList && cleared && files.length > 0 && (
        <p className="text-xs text-muted-foreground">
          저장 시 기존 첨부가 연결 해제됩니다. 새 파일을 추가하면 새 첨부로 바뀝니다.
        </p>
      )}

      {replacing && !cleared && (
        <p role="status" className="rounded-md bg-warning/15 px-2 py-1 text-xs font-medium text-foreground">
          {ATTACHMENT_REPLACING_NOTICE}
          {canReadList && canDownload && files.length > 0 ? ` ${ATTACHMENT_KEEP_HINT}` : ''}
          {` ${ATTACHMENT_UNDO_HINT}`}
        </p>
      )}
    </div>
  );
}
