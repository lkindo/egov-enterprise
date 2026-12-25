'use client';

import { StandardModal } from '@/app/components/ui/standard-modal';
import { Button } from '@/components/ui/button';

/** 이력에서 불러오려는 글에 쓰던 초안이 있을 때, 무엇으로 수정할지 한 번만 묻는다(ADR-0077). */
export function BoardRevisionDraftPrompt({ onCancel, onDraft, onRevision }: {
  onCancel: () => void;
  onDraft: () => void;
  onRevision: () => void;
}) {
  return (
    <StandardModal
      isOpen
      onClose={onCancel}
      title="수정하던 초안이 있습니다"
      footer={(
        <>
          <Button type="button" variant="outline" onClick={onCancel}>취소</Button>
          <Button type="button" variant="outline" onClick={onDraft}>초안으로 수정</Button>
          <Button type="button" onClick={onRevision}>이전 내용 불러오기</Button>
        </>
      )}
    >
      <p className="pt-2 text-sm text-muted-foreground">
        이 글을 수정하던 초안이 현재 탭에 있습니다. 이전 내용을 불러오면 초안은 사라집니다. 취소하면 초안을 그대로 두고 글로 돌아갑니다.
      </p>
    </StandardModal>
  );
}
