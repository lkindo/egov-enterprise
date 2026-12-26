import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getReceivedNotes: vi.fn(),
  getSentNotes: vi.fn(),
  getUnreadReceivedCount: vi.fn(),
  getNote: vi.fn(),
}));

vi.mock('next/dynamic', () => ({
  default: () => function MockModal() { return null; },
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { esntlId: 'USER_ME', permissions: ['NOTE_READ', 'NOTE_SEND', 'NOTE_DELETE'], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/services/business/user/NoteService', () => ({
  noteService: {
    getReceivedNotes: mocks.getReceivedNotes,
    getSentNotes: mocks.getSentNotes,
    getUnreadReceivedCount: mocks.getUnreadReceivedCount,
    getNote: mocks.getNote,
    sendNote: vi.fn(),
    deleteNote: vi.fn(),
  },
}));
vi.mock('@/app/components/ui/recipient-department-source', () => ({
  useRecipientDepartmentSource: () => undefined,
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));

import NoteHubClient from '../NoteHubClient';

const rowOf = (sn: number, title: string) => ({
  noteSn: sn, noteSndngSn: sn * 10, noteRcptnSn: sn * 100, noteSj: title, noteCn: '본문',
  trnsmiterNm: '홍발신', crtDt: '2026-12-20T09:00:00', openYn: 'N',
});

const show = (staleTime = 0) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } })}>
    <NoteHubClient />
  </QueryClientProvider>,
);

describe('NoteHubClient 내비게이션·미열람 필터·알림 재진입 안전', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.clearAllMocks();
    mocks.getUnreadReceivedCount.mockResolvedValue(2);
    mocks.getReceivedNotes.mockResolvedValue({ list: [rowOf(1, '안 읽은 안내')], total: 40, totalPage: 2 });
    mocks.getSentNotes.mockResolvedValue({ list: [rowOf(2, '보낸 안내')], total: 1, totalPage: 1 });
    mocks.getNote.mockResolvedValue({ ...rowOf(1, '안 읽은 안내'), openYn: 'Y' });
  });

  it('탭과 미읽음 배지를 navigation 슬롯으로 분리하고 미열람 토글·0건 복구를 제공한다', async () => {
    show();
    await screen.findByText('안 읽은 안내');

    const nav = screen.getByTestId('work-list-navigation');
    expect(within(nav).getByRole('tablist', { name: '쪽지함 구분' })).toBeInTheDocument();
    expect(await within(nav).findByText('읽지 않음 2건')).toBeInTheDocument();

    mocks.getReceivedNotes.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
    fireEvent.click(screen.getByRole('button', { name: '안 읽은 쪽지만' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 20, unreadOnly: true }));
    expect(await screen.findByText('안 읽은 쪽지가 없습니다.')).toBeInTheDocument();

    const recovery = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(recovery).getByRole('button', { name: '전체 받은 쪽지 보기' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 20 }));

    fireEvent.click(screen.getByRole('tab', { name: /보낸 쪽지함/ }));
    expect(screen.queryByRole('group', { name: '읽음 상태' })).toBeNull();
  });

  it('미열람 필터에서 쪽지를 열람하면 unreadOnly 캐시를 무효화해 읽은 행이 목록에서 빠진다', async () => {
    mocks.getReceivedNotes.mockResolvedValueOnce({ list: [rowOf(1, '안 읽은 안내')], total: 40, totalPage: 2 });
    mocks.getReceivedNotes.mockResolvedValueOnce({ list: [rowOf(1, '안 읽은 안내')], total: 40, totalPage: 2 });
    mocks.getReceivedNotes.mockResolvedValueOnce({ list: [rowOf(2, '남은 안 읽은 안내')], total: 39, totalPage: 2 });

    show(60_000);
    await screen.findByText('안 읽은 안내');

    fireEvent.click(screen.getByRole('button', { name: '안 읽은 쪽지만' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 20, unreadOnly: true }));
    const callsBeforeOpen = mocks.getReceivedNotes.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '안 읽은 안내 쪽지 열기' }));
    await waitFor(() => expect(mocks.getNote).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.getReceivedNotes.mock.calls.length).toBeGreaterThan(callsBeforeOpen));
    expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 20, unreadOnly: true });
    expect(await screen.findByText('남은 안 읽은 안내')).toBeInTheDocument();
    expect(screen.queryByText('안 읽은 안내')).toBeNull();
  });

  it('안 읽은 쪽지만·2쪽·검색어·보낸 쪽지함 상태에서 재진입하면 pageUnit 만 유지하고 받은 쪽지함 1쪽 기본 조건으로 연다', async () => {
    mocks.getReceivedNotes.mockResolvedValue({ list: [rowOf(1, '안 읽은 안내')], total: 120, totalPage: 3 });
    window.sessionStorage.setItem('egov.list-session.v1:note-hub', JSON.stringify({ pageUnit: 50 }));
    const view = show();
    await screen.findByText('안 읽은 안내');
    expect(mocks.getReceivedNotes).toHaveBeenCalledWith({ page: 1, size: 50 });

    fireEvent.click(screen.getByRole('button', { name: '안 읽은 쪽지만' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 50, unreadOnly: true }));
    fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 2, size: 50, unreadOnly: true }));
    fireEvent.change(screen.getByRole('textbox', { name: '제목·내용' }), { target: { value: '회의' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenLastCalledWith({ page: 1, size: 50, searchWrd: '회의', unreadOnly: true }));
    fireEvent.click(screen.getByRole('tab', { name: /보낸 쪽지함/ }));
    await waitFor(() => expect(mocks.getSentNotes).toHaveBeenCalled());

    view.unmount();
    mocks.getReceivedNotes.mockClear();

    show();
    await waitFor(() => expect(mocks.getReceivedNotes).toHaveBeenCalledWith({ page: 1, size: 50 }));
    expect(screen.getByRole('tab', { name: /받은 쪽지함/ })).toHaveAttribute('aria-selected', 'true');
  });
});
