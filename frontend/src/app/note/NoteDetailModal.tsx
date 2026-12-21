import dynamic from 'next/dynamic';
import { Forward, Loader2, SendHorizonal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import type { Note } from '@/services/business/user/NoteService';
import {
  UNKNOWN_USER,
  recipientSummary,
  type NoteDetailTarget,
  type NoteTab,
} from './note-helpers';

const StandardModal = dynamic(
  () => import('@/app/components/ui/standard-modal').then((mod) => mod.StandardModal),
  { ssr: false },
);

interface NoteDetailModalProps {
  canSend: boolean;
  isOpen: boolean;
  tab: NoteTab;
  detailLoading: boolean;
  detailError: Error | null;
  detailTarget: NoteDetailTarget | null;
  selectedNote: Note | null;
  onClose: () => void;
  onRetry: (target: NoteDetailTarget) => void;
  onForward: (note: Note, tab: NoteTab) => void;
  onReply: (note: Note) => void;
}

export function NoteDetailModal({
  canSend,
  isOpen,
  tab,
  detailLoading,
  detailError,
  detailTarget,
  selectedNote,
  onClose,
  onRetry,
  onForward,
  onReply,
}: NoteDetailModalProps) {
  return (
    <StandardModal
      isOpen={isOpen}
      onClose={onClose}
      title="쪽지 상세 정보"
      maxWidth="md"
    >
      {detailLoading ? (
        <div role="status" className="flex min-h-[120px] items-center justify-center gap-2 text-[length:var(--font-size-body)] text-muted-foreground">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          쪽지 상세 정보를 불러오는 중입니다.
        </div>
      ) : detailError ? (
        <div role="alert" className="flex min-h-[120px] flex-col items-center justify-center gap-2 text-center">
          <p className="text-[length:var(--font-size-body)] font-medium text-destructive-emphasis">쪽지 상세 정보를 불러오지 못했습니다.</p>
          <p className="text-[length:var(--font-size-body)] text-muted-foreground">네트워크 상태를 확인한 뒤 다시 시도해 주세요.</p>
          <Button
            type="button"
            variant="outline"
            aria-label="쪽지 상세 다시 시도"
            onClick={() => { if (detailTarget) onRetry(detailTarget); }}
          >
            다시 시도
          </Button>
        </div>
      ) : selectedNote ? (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4 border-b border-border pb-3">
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold leading-snug text-foreground">{selectedNote.noteSj}</h3>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center rounded border border-border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {tab === 'received'
                    ? `발신: ${selectedNote.trnsmiterNm || UNKNOWN_USER}`
                    : `수신: ${recipientSummary(selectedNote.recipients)}`}
                </div>
                <div className="text-xs tabular-nums text-muted-foreground">{toSeoulDisplayDateTime(selectedNote.crtDt)}</div>
              </div>
            </div>
            {tab === 'received' && (
              <StatusBadge
                status={selectedNote.openYn === 'Y' ? 'C' : 'R'}
                labels={{ C: '읽음', R: '읽지 않음' }}
              />
            )}
          </div>
          <div className="min-h-[160px] whitespace-pre-wrap rounded-md border border-border bg-muted/40 p-3 text-[length:var(--font-size-body)] leading-relaxed text-foreground">
            {selectedNote.noteCn}
          </div>
          <AttachmentFileList atchFileSn={selectedNote.atchFileSn} />
          {/* [2026-09-26 DIP V3] 보낸 쪽지는 수신자별 읽음을 보여 준다 — 한 쪽지에 수신자가 여럿일 수 있다. */}
          {tab === 'sent' && (selectedNote.recipients?.length ?? 0) > 0 && (
            <section aria-label="수신자별 읽음" className="space-y-1">
              <h4 className="text-xs font-semibold text-muted-foreground">수신자</h4>
              <ul className="divide-y divide-border rounded-md border border-border">
                {selectedNote.recipients!.map((recipient) => (
                  <li key={recipient.noteRcptnSn} className="flex items-center justify-between px-3 py-1.5 text-[length:var(--font-size-body)]">
                    <span className="text-foreground">{recipient.rcverNm || UNKNOWN_USER}</span>
                    <span className="text-xs text-muted-foreground">{recipient.openYn === 'Y' ? '읽음' : '읽지 않음'}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose}>닫기</Button>
            {canSend && (
              <Button variant="outline" onClick={() => onForward(selectedNote, tab)}>
                <Forward size={14} aria-hidden="true" /> 전달
              </Button>
            )}
            {canSend && tab === 'received' && (
              <Button onClick={() => onReply(selectedNote)}>
                <SendHorizonal size={14} aria-hidden="true" /> 답장
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </StandardModal>
  );
}
