import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { UnreadNotesCard } from '../UnreadNotesCard';

/**
 * 업무 홈의 '안 읽은 쪽지' 카드는 보조 조회다. 셀 수 없으면 0건이 아니라 '조회 실패' 이고, 그 실패(첫 5xx 포함)가
 * 업무 홈 전체를 오류 화면으로 바꾸지 않는다 — 앱 기본은 최초 조회의 5xx 를 오류 경계로 올리지만 이 카드는 스스로 말한다.
 */
const harness = vi.hoisted(() => ({ getUnreadReceivedCount: vi.fn() }));
vi.mock('@/services/business/user/NoteService', () => ({
  noteService: { getUnreadReceivedCount: harness.getUnreadReceivedCount },
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', permissions: ['NOTE_READ'], authorizationVersion: 'v1' } }),
}));

async function renderCard() {
  await act(async () => {
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <ul><UnreadNotesCard /></ul>
      </QueryClientProvider>,
    );
  });
}

describe('업무 홈 안 읽은 쪽지 카드', () => {
  beforeEach(() => {
    harness.getUnreadReceivedCount.mockReset();
  });

  it('안 읽은 쪽지 수를 보이고 쪽지함으로 잇는다', async () => {
    harness.getUnreadReceivedCount.mockResolvedValue(4);
    await renderCard();

    await waitFor(() => expect(screen.getByText('안 읽은 쪽지').closest('li')).toHaveTextContent('4건'));
    expect(screen.getByRole('link', { name: /안 읽은 쪽지/ })).toHaveAttribute('href', '/note');
  });

  it('첫 조회가 5xx 로 실패해도 오류 경계로 올리지 않고 카드 안에서 조회 실패라고 말한다', async () => {
    harness.getUnreadReceivedCount.mockRejectedValue(Object.assign(new Error('HTTP 503'), { response: { status: 503 } }));
    await renderCard();

    await waitFor(() => expect(screen.getByText('안 읽은 쪽지').closest('li')).toHaveTextContent('조회 실패'));
    expect(screen.queryByText('0건')).toBeNull();
  });
});
