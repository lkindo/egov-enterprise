import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CollaborationHubChromeProvider } from '@/app/admin/collaboration/collaboration-hub-frame';
import { NoteCollaborationTab } from '../NoteCollaborationTab';

const mocks = vi.hoisted(() => ({
  getReceivedNotes: vi.fn(),
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  usePathname: () => '/admin/collaboration',
  useSearchParams: () => new URLSearchParams('tab=MESSAGES'),
}));
vi.mock('@/services/business/user/NoteService', () => ({
  noteService: { getReceivedNotes: mocks.getReceivedNotes },
}));

describe('NoteCollaborationTab 번호열/SN 제거·미열람 필터·0건 복구', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getReceivedNotes.mockResolvedValue({
      list: [{ noteSn: 77, noteSj: '허브 쪽지', openYn: 'N', trnsmiterNm: '김발신', crtDt: '2026-12-20T09:00:00' }],
      total: 1,
      totalPage: 1,
    });
  });

  it('번호 열과 내부 SN 을 제거하고 안 읽은 쪽지만 필터와 0건 복구를 제공한다', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CollaborationHubChromeProvider value={{ tabList: <div role="tablist" aria-label="협업 탭" />, hubLinks: null, activeTabId: 'MESSAGES' }}>
          <NoteCollaborationTab />
        </CollaborationHubChromeProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('허브 쪽지')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '번호' })).toBeNull();
    expect(screen.queryByText(/SN:/)).toBeNull();
    expect(within(screen.getByTestId('work-list-navigation')).getByRole('tablist', { name: '협업 탭' })).toBeInTheDocument();

    mocks.getReceivedNotes.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
    fireEvent.click(screen.getByRole('button', { name: '안 읽은 쪽지만' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '', unreadOnly: true }));
    expect(await screen.findByText('안 읽은 쪽지가 없습니다.')).toBeInTheDocument();

    const recovery = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(recovery).getByRole('button', { name: '전체 쪽지 보기' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '' }));
  });
});
