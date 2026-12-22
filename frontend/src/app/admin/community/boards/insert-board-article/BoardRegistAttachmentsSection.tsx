'use client';

import { Paperclip, Trash2 } from 'lucide-react';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { Button } from '@/components/ui/button';
import {
  BOARD_UPLOAD_ACCEPT,
  BOARD_UPLOAD_EXTENSIONS,
  formatMegabytes,
  type boardUploadLimits,
} from '@/lib/attachments/server-upload-limits';
import { SAVE_TOTAL_MAX_MB, type AttachmentItem } from './board-regist-form';

export function BoardRegistAttachmentsSection({
  existingAtchFileSn,
  isAttachmentError,
  attachments,
  onRetryAttachments,
  pendingDeleteKey,
  canDeleteAttachment,
  handleDeleteAttachment,
  uploadLimits,
  selectedMediaCount,
  getMaxFiles,
  onNewFilesChange,
}: {
  existingAtchFileSn: number | undefined;
  isAttachmentError: boolean;
  attachments: AttachmentItem[];
  onRetryAttachments: () => void;
  pendingDeleteKey: string | null;
  canDeleteAttachment: boolean;
  handleDeleteAttachment: (file: AttachmentItem) => Promise<void>;
  uploadLimits: ReturnType<typeof boardUploadLimits>;
  selectedMediaCount: number;
  getMaxFiles?: () => number;
  onNewFilesChange: (files: File[]) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Paperclip size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-[length:var(--font-size-body)] font-semibold text-foreground">첨부파일</h2>
      </div>

      {existingAtchFileSn && (
        isAttachmentError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2">
            <span className="text-[length:var(--font-size-body)]">기존 첨부파일 목록을 불러오지 못했습니다.</span>
            <Button type="button" variant="outline" size="sm" onClick={onRetryAttachments}>
              다시 시도
            </Button>
          </div>
        ) : attachments.length === 0 ? (
          <p className="text-[length:var(--font-size-body)] text-muted-foreground">등록된 첨부파일이 없습니다.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border" aria-label="기존 첨부파일">
            {attachments.map((file) => {
              const key = `${file.atchFileSn}-${file.fileSn}`;
              return (
                <li key={key} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="truncate text-[length:var(--font-size-body)]">{file.orignlFileNm}</span>
                  {canDeleteAttachment && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pendingDeleteKey !== null}
                      aria-busy={pendingDeleteKey === key}
                      onClick={() => void handleDeleteAttachment(file)}
                      aria-label={`${file.orignlFileNm} 삭제`}
                      className="gap-2 shrink-0"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      {pendingDeleteKey === key ? '삭제 중…' : '삭제'}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}

      {!canDeleteAttachment && attachments.length > 0 && (
        <p role="note" className="text-[length:var(--font-size-body)] text-muted-foreground">
          기존 첨부파일을 삭제할 권한이 없습니다.
        </p>
      )}
      {!uploadLimits.allowed ? (
        <p role="note" className="text-[length:var(--font-size-body)] text-muted-foreground">
          이 게시판은 파일 첨부를 받지 않습니다.
        </p>
      ) : uploadLimits.remaining === 0 ? (
        <p role="note" className="text-[length:var(--font-size-body)] text-muted-foreground">
          이 게시판의 첨부 파일 수({uploadLimits.boardMaxFiles}개)를 모두 채웠습니다.
          {canDeleteAttachment && ' 새 파일을 붙이려면 기존 첨부를 먼저 삭제하세요.'}
        </p>
      ) : (
        <div className="space-y-2">
          <StandardFileUploader
            onFilesChange={onNewFilesChange}
            maxFiles={Math.max(0, uploadLimits.remaining - selectedMediaCount)}
            getMaxFiles={getMaxFiles}
            maxSizeMB={uploadLimits.maxSizeMB}
            accept={BOARD_UPLOAD_ACCEPT}
          />
          <p className="text-xs text-muted-foreground">
            새로 붙인 파일은 게시글을 저장할 때 함께 올라갑니다.{existingAtchFileSn ? ' 기존 첨부에 추가됩니다.' : ''}
            {uploadLimits.boardMaxFiles !== null ? ` 이 게시판은 파일을 ${uploadLimits.boardMaxFiles}개까지(기존 첨부 포함) 받습니다.` : ''}
            {` 파일 하나당 ${formatMegabytes(uploadLimits.maxSizeMB)}까지, 형식은 ${BOARD_UPLOAD_EXTENSIONS.join(', ')} 입니다. 본문 이미지·영상도 첨부 수에 포함됩니다.`}
            {` 한 번 저장할 때 새로 올리는 파일은 본문 이미지·영상을 합쳐 모두 ${SAVE_TOTAL_MAX_MB}MB까지입니다.`}
          </p>
        </div>
      )}
    </div>
  );
}
