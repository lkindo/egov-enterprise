import React, { useRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOTE_HUB_UNREAD_COUNT_ROOT,
  noteListTabKey,
  noteUnreadCountKey,
} from '../note-query-keys';

const mocks = vi.hoisted(() => ({
  sendNote: vi.fn(),
  toast: vi.fn(),
  pickerSelection: [] as Array<{ kind: 'user'; esntlId: string; name: string }>,
}));

vi.mock('next/dynamic', () => ({
  default: () => function MockModal({ isOpen, title, children, footer }: {
    isOpen: boolean; title: string; children: React.ReactNode; footer: React.ReactNode;
  }) {
    if (!isOpen) return null;
    return <div role="dialog" aria-label={title}>{children}{footer}</div>;
  },
}));
vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: 'me-login', esntlId: 'USR_ME', permissions: ['NOTE_SEND'] } }),
}));
vi.mock('@/services/business/user/NoteService', () => ({
  noteService: { sendNote: mocks.sendNote },
}));
vi.mock('@/app/components/ui/recipient-picker', () => ({
  RecipientPicker: ({ isOpen, onConfirm }: {
    isOpen: boolean; onConfirm: (selected: Array<{ kind: 'user'; esntlId: string; name: string }>) => void;
  }) => (isOpen ? <button type="button" onClick={() => onConfirm(mocks.pickerSelection)}>선택 완료</button> : null),
}));
vi.mock('@/app/components/ui/recipient-department-source', () => ({
  useRecipientDepartmentSource: () => undefined,
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));

import { NoteComposeModal, type NoteComposeModalHandle } from '../NoteComposeModal';

function Harness() {
  const ref = useRef<NoteComposeModalHandle>(null);
  return (
    <>
      <button type="button" onClick={() => ref.current?.openNewCompose()}>열기</button>
      <NoteComposeModal ref={ref} canUploadAttachments={false} />
    </>
  );
}

describe('NoteComposeModal 본인 발송 캐시 무효화', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sendNote.mockResolvedValue(undefined);
  });

  it.each([
    ['본인에게 보내면', [{ kind: 'user' as const, esntlId: 'USR_ME', name: '나' }], true],
    ['타인에게만 보내면', [{ kind: 'user' as const, esntlId: 'USR_OTHER', name: '타인' }], false],
  ])('%s 받은 쪽지함과 안 읽음 수 캐시를 적절히 무효화한다', async (_label, selection, expectReceivedInvalidated) => {
    mocks.pickerSelection = selection;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const sentKey = [...noteListTabKey('sent'), 1, 20, '', false];
    const receivedKey = [...noteListTabKey('received'), 1, 20, '', false];
    const hubUnreadKey = [...NOTE_HUB_UNREAD_COUNT_ROOT, 'USR_ME'];
    const homeUnreadKey = noteUnreadCountKey('me-login');
    client.setQueryData(sentKey, { list: [], total: 0 });
    client.setQueryData(receivedKey, { list: [], total: 0 });
    client.setQueryData(hubUnreadKey, 0);
    client.setQueryData(homeUnreadKey, 0);

    const user = userEvent.setup();
    render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);

    await user.click(screen.getByRole('button', { name: '열기' }));
    await user.click(screen.getByRole('button', { name: '받는 사람 고르기' }));
    await user.click(screen.getByRole('button', { name: '선택 완료' }));
    await user.type(screen.getByLabelText(/제목/), '테스트 쪽지');
    await user.click(screen.getByRole('button', { name: '보내기' }));

    await waitFor(() => expect(mocks.sendNote).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(client.getQueryState(sentKey)?.isInvalidated).toBe(true));
    expect(client.getQueryState(receivedKey)?.isInvalidated).toBe(expectReceivedInvalidated);
    expect(client.getQueryState(hubUnreadKey)?.isInvalidated).toBe(expectReceivedInvalidated);
    expect(client.getQueryState(homeUnreadKey)?.isInvalidated).toBe(expectReceivedInvalidated);
  });
});
