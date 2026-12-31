import React, { useCallback, useId, useImperativeHandle, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'use-intl';
import { useQueryClient } from '@tanstack/react-query';
import { User, UserPlus, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { FormField } from '@/app/components/ui/standard-form';
import { RecipientPicker, type RecipientSelection } from '@/app/components/ui/recipient-picker';
import { useRecipientDepartmentSource } from '@/app/components/ui/recipient-department-source';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { useToast } from '@/app/components/ui/toast';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { failureMessage } from '@/lib/safe-error-log';
import { fileService } from '@/services/foundation/file/FileService';
import { noteService, type Note } from '@/services/business/user/NoteService';
import { noteComposeSchema } from './note-form-validation';
import {
  NOTE_HUB_UNREAD_COUNT_ROOT,
  invalidateNoteUnreadCount,
  noteListTabKey,
} from './note-query-keys';
import {
  INITIAL_NOTE_COMPOSE_FORM,
  NOTE_FORM_LABELS,
  UNKNOWN_USER,
  forwardedBody,
  forwardedSubject,
  noteFilesKey,
  type NoteComposeFormData,
  type NoteRecipient,
  type NoteTab,
} from './note-helpers';

const StandardModal = dynamic(
  () => import('@/app/components/ui/standard-modal').then((mod) => mod.StandardModal),
  { ssr: false },
);

export interface NoteComposeModalHandle {
  openNewCompose: () => void;
  openForwardCompose: (note: Note, tab: NoteTab) => void;
  openReplyCompose: (note: Note) => void;
}

interface NoteComposeModalProps {
  canUploadAttachments: boolean;
}

/** 열 때 채운 값. 답장·전달은 제목·본문·수신자를 미리 채우므로 빈 값이 아니라 이 값과 비교해야 연 직후를 미저장으로 보지 않는다. */
type ComposeBaseline = Pick<NoteComposeFormData, 'rcverId' | 'noteSj' | 'noteCn'>;

const EMPTY_COMPOSE_BASELINE: ComposeBaseline = {
  rcverId: INITIAL_NOTE_COMPOSE_FORM.rcverId,
  noteSj: INITIAL_NOTE_COMPOSE_FORM.noteSj,
  noteCn: INITIAL_NOTE_COMPOSE_FORM.noteCn,
};

export const NoteComposeModal = React.forwardRef<NoteComposeModalHandle, NoteComposeModalProps>(
  function NoteComposeModal({ canUploadAttachments }, ref) {
    const queryClient = useQueryClient();
    const user = useOptionalAuth()?.user;
    const { toast } = useToast();
    // 부서 탭은 조직·사용자 조회 권한이 있을 때만 보인다(메일·문자와 같은 출처).
    const departmentSource = useRecipientDepartmentSource();

    const [isWriteModalOpen, setWriteOpen] = useState(false);
    const [isPickerOpen, setPickerOpen] = useState(false);
    const [formData, setFormData] = useState<NoteComposeFormData>(INITIAL_NOTE_COMPOSE_FORM);
    const [baseline, setBaseline] = useState<ComposeBaseline>(EMPTY_COMPOSE_BASELINE);
    const [recipients, setRecipients] = useState<NoteRecipient[]>([]);
    const [pendingFiles, setPendingFiles] = useState<File[]>([]);
    const [uploaderKey, setUploaderKey] = useState(0);
    const uploadedSnRef = useRef<{ key: string; atchFileSn: number } | null>(null);
    const [isSending, setIsSending] = useState(false);
    const sendingRef = useRef(false);
    const recipientRequiredId = useId();
    const tForm = useTranslations('form');

    const validation = useManualFormValidation(noteComposeSchema, {
      labels: NOTE_FORM_LABELS,
      focusTargets: {
        rcverId: () => document.getElementById('note-recipient-picker-button'),
      },
    });

    const resetComposeAttachments = useCallback(() => {
      setPendingFiles([]);
      setUploaderKey((current) => current + 1);
      uploadedSnRef.current = null;
    }, []);

    /**
     * 선택된 수신자 목록을 폼 제출 값으로 옮긴다.
     *
     * ⚠ setState 업데이터 안에서 다른 setState 를 부르지 않는다. 업데이터는 순수해야 하며
     *   StrictMode 는 이를 두 번 실행한다 — 그 안에서 다른 상태를 밀면 갱신이 중복·유실될 수 있다.
     */
    const applyRecipients = useCallback((next: NoteRecipient[]) => {
      setRecipients(next);
      setFormData((current) => ({
        ...current,
        rcverId: next.map((r) => r.esntlId).join(','),
        rcverNm: next.map((r) => r.name).join(', '),
      }));
    }, []);

    useImperativeHandle(ref, () => ({
      openNewCompose: () => {
        setBaseline(EMPTY_COMPOSE_BASELINE);
        validation.setFormErrors({}, false);
        resetComposeAttachments();
        setWriteOpen(true);
      },
      openForwardCompose: (note, tab) => {
        const subject = forwardedSubject(note);
        const body = forwardedBody(note, tab);
        applyRecipients([]);
        setFormData((current) => ({ ...current, noteSj: subject, noteCn: body }));
        setBaseline({ rcverId: '', noteSj: subject, noteCn: body });
        resetComposeAttachments();
        validation.setFormErrors({}, false);
        setWriteOpen(true);
      },
      openReplyCompose: (note) => {
        const recipientId = note.dsptchUserId?.trim() ?? '';
        const recipientName = note.trnsmiterNm?.trim() || UNKNOWN_USER;
        const rawSubject = note.noteSj ?? '';
        const subject = rawSubject.startsWith('Re: ') ? rawSubject : `Re: ${rawSubject}`;
        // [2026-09-26 DIP V3] 원 발신자를 수신자 칩으로 넣는다.
        applyRecipients(recipientId ? [{ esntlId: recipientId, name: recipientName }] : []);
        setFormData((current) => ({ ...current, noteSj: subject, noteCn: '' }));
        setBaseline({ rcverId: recipientId, noteSj: subject, noteCn: '' });
        resetComposeAttachments();
        validation.setFormErrors({}, false);
        setWriteOpen(true);
      },
    }));

    const handleConfirmRecipients = (selectedList: RecipientSelection[]) => {
      const userRecipients = selectedList
        .filter((r): r is Extract<RecipientSelection, { kind: 'user' }> => r.kind === 'user')
        .map((r) => ({ esntlId: r.esntlId, name: r.name }));

      const existingIds = new Set(recipients.map((r) => r.esntlId));
      applyRecipients([...recipients, ...userRecipients.filter((r) => !existingIds.has(r.esntlId))]);
      validation.clearError('rcverId');
      setPickerOpen(false);
    };

    const removeRecipient = (esntlId: string) => {
      applyRecipients(recipients.filter((r) => r.esntlId !== esntlId));
    };

    const closeWriteModal = () => {
      if (sendingRef.current) return;
      setWriteOpen(false);
      // 칩(recipients)과 제출 값(formData.rcverId)은 같은 사실의 두 표현이다.
      setRecipients([]);
      setFormData(INITIAL_NOTE_COMPOSE_FORM);
      resetComposeAttachments();
      validation.setFormErrors({}, false);
    };

    // 열 때 채운 값에서 바뀌었거나 첨부를 더했으면 Esc·배경·X·취소 어느 경로로 닫아도 먼저 묻는다.
    //   보내기에 성공해 스스로 닫는 경로(handleSend)는 이 가드를 지나지 않는다.
    const isDirty = formData.rcverId !== baseline.rcverId
      || formData.noteSj !== baseline.noteSj
      || formData.noteCn !== baseline.noteCn
      || pendingFiles.length > 0;
    const requestCloseWriteModal = useDirtyCloseGuard(isDirty, closeWriteModal);

    const handleSend = async () => {
      if (sendingRef.current) return;
      const validated = validation.validate({
        rcverId: formData.rcverId,
        noteSj: formData.noteSj,
        noteCn: formData.noteCn,
      });
      if (!validated) return;

      sendingRef.current = true;
      setIsSending(true);
      try {
        let uploadedAtchFileSn: number | undefined;
        if (canUploadAttachments && pendingFiles.length > 0) {
          const key = noteFilesKey(pendingFiles);
          if (uploadedSnRef.current?.key === key) {
            uploadedAtchFileSn = uploadedSnRef.current.atchFileSn;
          } else {
            uploadedAtchFileSn = await fileService.uploadFiles(pendingFiles);
            uploadedSnRef.current = { key, atchFileSn: uploadedAtchFileSn };
          }
        }
        const payload = uploadedAtchFileSn !== undefined
          ? { ...validated, atchFileSn: uploadedAtchFileSn }
          : validated;
        await noteService.sendNote(payload);
        const sentToSelf = Boolean(user?.esntlId) && recipients.some((r) => r.esntlId === user?.esntlId);
        toast('쪽지가 성공적으로 전송되었습니다.', 'success');
        setWriteOpen(false);
        setFormData(INITIAL_NOTE_COMPOSE_FORM);
        setRecipients([]);
        resetComposeAttachments();
        validation.setFormErrors({}, false);
        void queryClient.invalidateQueries({ queryKey: noteListTabKey('sent') });
        if (sentToSelf) {
          void queryClient.invalidateQueries({ queryKey: noteListTabKey('received') });
          void queryClient.invalidateQueries({ queryKey: NOTE_HUB_UNREAD_COUNT_ROOT });
          void invalidateNoteUnreadCount(queryClient);
        }
      } catch (error) {
        const fieldErrors = extractFieldErrors(error);
        if (fieldErrors) validation.setFormErrors(fieldErrors);
        // [2026-10-01] 서버가 밝힌 사유(사용 중이 아닌 수신자 이름 등)를 그대로 보인다.
        else toast(failureMessage(error, '쪽지를 보내지 못했습니다.'), 'error');
      } finally {
        sendingRef.current = false;
        setIsSending(false);
      }
    };

    return (
      <>
        <StandardModal
          isOpen={isWriteModalOpen}
          onClose={requestCloseWriteModal}
          title="쪽지 쓰기"
          closeDisabled={isSending}
          footer={
            <>
              <Button variant="ghost" disabled={isSending} onClick={requestCloseWriteModal}>취소</Button>
              <Button disabled={isSending} aria-busy={isSending} onClick={handleSend}>
                {isSending ? '보내는 중…' : '보내기'}
              </Button>
            </>
          }
        >
          <div className="space-y-[var(--form-gap)]">
            <FormErrorSummary
              data-testid="note-form-error-summary"
              errors={validation.errors}
              labels={NOTE_FORM_LABELS}
              onNavigate={validation.focusError}
            />
            <FormField htmlFor="note-recipient-picker-button" label="받는 사람" required error={validation.errors.rcverId}>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    id="note-recipient-picker-button"
                    type="button"
                    aria-label="받는 사람 고르기"
                    disabled={isSending}
                    onClick={() => setPickerOpen(true)}
                    aria-invalid={validation.errors.rcverId ? 'true' : undefined}
                    // button 역할은 aria-required 를 가질 수 없어 필수 사실을 설명으로 전한다(라벨의 별표는 aria-hidden).
                    aria-describedby={validation.errors.rcverId
                      ? `${recipientRequiredId} note-recipient-picker-button-error`
                      : recipientRequiredId}
                    variant="outline"
                  >
                    <UserPlus size={14} aria-hidden="true" /> 받는 사람 고르기
                  </Button>
                  <span id={recipientRequiredId} hidden>{tForm('required')}</span>
                  {recipients.length === 0 && (
                    <span className="text-xs text-muted-foreground">사람 또는 부서에서 여러 명을 고를 수 있습니다.</span>
                  )}
                </div>

                {recipients.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 p-2">
                    {recipients.map((rec) => (
                      <Badge
                        key={rec.esntlId}
                        variant="secondary"
                        className="flex items-center gap-1.5 border border-border bg-card px-2 py-0.5 text-xs font-normal text-foreground"
                      >
                        <User size={12} className="text-muted-foreground" />
                        <span>{rec.name}</span>
                        <button
                          type="button"
                          disabled={isSending}
                          onClick={() => removeRecipient(rec.esntlId)}
                          className="ml-1 rounded-sm text-muted-foreground hover:text-destructive-emphasis focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                          aria-label={`${rec.name} 수신자 제거`}
                        >
                          <X size={12} />
                        </button>
                      </Badge>
                    ))}
                    <span className="text-xs text-muted-foreground ml-2">
                      총 {recipients.length}명 선택됨
                    </span>
                  </div>
                )}
              </div>
            </FormField>
            <FormField htmlFor="noteSj" label="제목" required error={validation.errors.noteSj}>
              <input
                id="noteSj"
                type="text"
                aria-required="true"
                maxLength={256}
                // 보내는 동안 잠그되 readOnly 로 둔다 — disabled 와 달리 서버 필드 오류 초점을 받을 수 있다.
                readOnly={isSending}
                {...validation.fieldProps('noteSj')}
                value={formData.noteSj}
                onChange={(e) => {
                  setFormData((current) => ({ ...current, noteSj: e.target.value }));
                  validation.clearError('noteSj');
                }}
                placeholder="쪽지 제목을 입력하세요."
                className="h-[var(--control-h)] w-full rounded-md border border-input bg-background px-3 text-[length:var(--font-size-body)] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </FormField>
            <FormField htmlFor="noteCn" label="내용" error={validation.errors.noteCn}>
              <textarea
                id="noteCn"
                maxLength={4000}
                readOnly={isSending}
                {...validation.fieldProps('noteCn')}
                value={formData.noteCn}
                onChange={(e) => {
                  setFormData((current) => ({ ...current, noteCn: e.target.value }));
                  validation.clearError('noteCn');
                }}
                className="min-h-[140px] w-full resize-y rounded-md border border-input bg-background p-3 text-[length:var(--font-size-body)] leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                placeholder="전할 내용을 입력하세요."
              />
            </FormField>
            {canUploadAttachments && (
              <div className="space-y-1.5">
                <span className="text-xs font-bold text-muted-foreground">첨부파일</span>
                <StandardFileUploader
                  key={uploaderKey}
                  onFilesChange={(files) => {
                    setPendingFiles(files);
                    uploadedSnRef.current = null;
                  }}
                  disabled={isSending}
                />
              </div>
            )}
          </div>
        </StandardModal>

        {isPickerOpen && (
          <RecipientPicker
            isOpen={isPickerOpen}
            onClose={() => setPickerOpen(false)}
            channel="notification"
            department={departmentSource}
            onConfirm={handleConfirmRecipients}
            title="쪽지 받는 사람 선택"
          />
        )}
      </>
    );
  },
);
