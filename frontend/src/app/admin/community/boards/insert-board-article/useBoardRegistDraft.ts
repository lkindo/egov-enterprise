'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { useAutoSaveDraft } from '@/hooks/use-auto-save-draft';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import type { BoardFormValues, BoardInitialData } from './board-regist-form';

export function useBoardRegistDraft({
  userKey,
  bbsId,
  activeRecordId,
  initialData,
  form,
  secretRequired,
  selectedMediaFiles,
  getSelectedMediaFiles,
  onRestoreFiles,
}: {
  userKey: string | number | null | undefined;
  bbsId: string;
  activeRecordId: number | undefined;
  initialData: BoardInitialData | null | undefined;
  form: UseFormReturn<BoardFormValues>;
  /** 게시판이 비밀글을 강제한다(비밀글 정책 REQUIRED) — 폼 값과 무관하게 비밀글로 저장되는 글이다. */
  secretRequired: boolean;
  selectedMediaFiles: File[];
  getSelectedMediaFiles?: () => File[];
  onRestoreFiles: (files: File[]) => void;
}) {
  const { toast } = useToast();
  const confirm = useConfirm();
  const draftPromptedRef = useRef(false);
  const [draftRestorePending, setDraftRestorePending] = useState(true);

  const draftScope = useMemo(() => (userKey ? {
    ownerId: String(userKey),
    boardId: bbsId,
    action: activeRecordId ? 'update' as const : 'create' as const,
    recordId: activeRecordId ? String(activeRecordId) : 'new',
  } : null), [activeRecordId, bbsId, userKey]);

  const { restoreDraft, clearDraft, hasDraft, lastSavedAt, peekDraft } = useAutoSaveDraft({
    scope: draftScope,
    enabled: !draftRestorePending,
    getData: () => ({
      title: form.getValues('pstTtl'),
      content: form.getValues('pstCn'),
      // 보관하는 것은 화면이 약속한 열람 범위다 — 비밀글을 강제하는 게시판의 글은 폼 값이 공개여도 비밀글이다.
      secret: secretRequired || form.getValues('scrtYn') === 'Y',
    }),
    getFiles: () => (getSelectedMediaFiles ? getSelectedMediaFiles() : selectedMediaFiles),
    onRestoreFiles,
    // 되살린 초안도 아직 저장하지 않은 입력으로 두어 미저장 보호가 감지하게 한다.
    onRestore: (data) => {
      form.setValue('pstTtl', data.title, { shouldDirty: true });
      form.setValue('pstCn', data.content, { shouldDirty: true });
      // 비밀글은 올리는 쪽으로만 되살린다 — 빠뜨리면 비밀로 쓰던 글이 폼 기본값(공개)으로 저장된다. 공개 초안으로 폼을 내리지는
      // 않는다: 초안을 쓴 뒤 저장된 글이 비밀글로 바뀌었을 수 있고, 공개로 돌리는 선택은 화면에서 다시 고르면 된다.
      if (data.secret) form.setValue('scrtYn', 'Y', { shouldDirty: true });
    },
  });

  useEffect(() => {
    if (!draftScope || draftPromptedRef.current) return;
    draftPromptedRef.current = true;
    const checkDraft = async () => {
      if (!hasDraft) return;
      const editing = Boolean(activeRecordId);
      if (editing) {
        const draft = peekDraft();
        if (!draft || (draft.title === (initialData?.pstTtl ?? '') && draft.content === (initialData?.pstCn ?? '')
          && !(draft.secret && !secretRequired && initialData?.scrtYn !== 'Y'))) return;
      } else if (form.getValues('pstTtl') || form.getValues('pstCn')) {
        return;
      }
      const restore = await confirm(editing ? {
        title: '수정하던 초안 복구',
        message: '이 글을 수정하던 초안이 현재 탭에 있습니다. 초안으로 바꾸시겠습니까? 바꾸지 않으면 저장된 글을 그대로 수정합니다.',
        confirmText: '초안으로 바꾸기',
        cancelText: '저장된 글로 수정',
      } : {
        title: '임시저장 데이터 복구',
        message: '현재 탭에서 작성하던 초안이 있습니다. 복구하시겠습니까?',
        confirmText: '복구',
        cancelText: '새로 작성',
      });
      if (restore && restoreDraft()) toast('임시저장 데이터를 복구했습니다.', 'success');
    };
    void checkDraft().finally(() => setDraftRestorePending(false));
  }, [confirm, hasDraft, restoreDraft, peekDraft, toast, activeRecordId, initialData, form, draftScope, secretRequired]);

  return { clearDraft, lastSavedAt };
}
