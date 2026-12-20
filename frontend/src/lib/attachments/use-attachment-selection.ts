'use client';

import { useRef, useState } from 'react';

function attachmentSelectionKey(files: File[]): string {
  return files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|');
}

/** 수정/등록 폼의 기존 첨부 삭제 토글, 새 파일 선택, 동일 파일 묶음 재업로드 방지 캐시를 함께 관리한다. */
export function useAttachmentSelection(existingAtchFileSn: number | undefined, isEdit: boolean) {
  const [attachmentSelection, setAttachmentSelection] = useState<{
    forSn: number | undefined;
    files: File[];
  }>({ forSn: existingAtchFileSn, files: [] });
  const pendingFiles = attachmentSelection.forSn === existingAtchFileSn ? attachmentSelection.files : [];

  const [clearedForSn, setClearedForSn] = useState<number | null>(null);
  const clearedExisting = typeof existingAtchFileSn === 'number' && clearedForSn === existingAtchFileSn;

  const uploadedSnRef = useRef<{ forSn: number | undefined; key: string; atchFileSn: number } | null>(null);

  // 새로 고른 파일은 기존 묶음에 더해지지 않고 그 묶음을 대신한다(일반 첨부 API 는 늘 새 묶음을 만든다).
  const replacesExistingAttachment =
    isEdit && typeof existingAtchFileSn === 'number' && existingAtchFileSn > 0 && !clearedExisting;

  const toggleClearExisting = () => {
    if (typeof existingAtchFileSn !== 'number') return;
    setClearedForSn((prev) => (prev === existingAtchFileSn ? null : existingAtchFileSn));
  };

  const handleFilesChange = (files: File[]) => {
    setAttachmentSelection({ forSn: existingAtchFileSn, files });
    uploadedSnRef.current = null;
  };

  const reset = (forSn: number | undefined = existingAtchFileSn) => {
    setAttachmentSelection({ forSn, files: [] });
    setClearedForSn(null);
    uploadedSnRef.current = null;
  };

  const resolveAtchFileSn = async (
    initialAtchFileSn: number | undefined,
    canUpload: boolean,
    uploadPendingFiles: () => Promise<number>,
  ): Promise<number | undefined> => {
    if (!canUpload || pendingFiles.length === 0) {
      return clearedExisting ? undefined : initialAtchFileSn;
    }
    const key = attachmentSelectionKey(pendingFiles);
    if (uploadedSnRef.current?.forSn === existingAtchFileSn && uploadedSnRef.current?.key === key) {
      return uploadedSnRef.current.atchFileSn;
    }
    const uploaded = await uploadPendingFiles();
    uploadedSnRef.current = { forSn: existingAtchFileSn, key, atchFileSn: uploaded };
    return uploaded;
  };

  return {
    pendingFiles,
    clearedExisting,
    replacesExistingAttachment,
    hasAttachmentChanges: pendingFiles.length > 0 || clearedExisting,
    toggleClearExisting,
    handleFilesChange,
    reset,
    resolveAtchFileSn,
  };
}
