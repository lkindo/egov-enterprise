import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { Note } from '@/services/business/user/NoteService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 쪽지함 — 같은 쪽지함 안에서 쪽을 옮기는 동안의 갱신 표시.
 *
 * 쪽지함의 목록 조회는 같은 쪽지함 안에서만 직전 응답을 자리표시로 준다(다른 쪽지함으로 가면 자리표시 없이 골격이다). 화면이 그 상태를
 * 표에 넘겨야 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시 판정은 앱 조회 기본값의 keepPreviousPageData 를 거치므로 실제
 * 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({
  getReceivedNotes: vi.fn(),
  getUnreadReceivedCount: vi.fn(),
}));

vi.mock('next/dynamic', () => ({
  default: () => function MockModal({ isOpen, title, children }: React.PropsWithChildren<{ isOpen?: boolean; title?: string }>) {
    return isOpen ? <div role="dialog" aria-label={title}>{children}</div> : null;
  },
}));
vi.mock('@/services/business/user/NoteService', () => ({
  noteService: {
    getReceivedNotes: mocks.getReceivedNotes,
    getSentNotes: vi.fn(),
    getUnreadReceivedCount: mocks.getUnreadReceivedCount,
    getNote: vi.fn(),
    sendNote: vi.fn(),
    deleteNote: vi.fn(),
  },
}));
vi.mock('@/app/components/ui/recipient-department-source', () => ({
  useRecipientDepartmentSource: () => undefined,
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { default: NoteHubClient } = await import('../NoteHubClient');

const BUSY_TEXT = '받은 쪽지 목록 불러오는 중…';
const pageOf = (page: number, noteSj: string): PageResponse<Note> => ({
  list: [{
    noteSn: page, noteSndngSn: page * 10, noteRcptnSn: page * 100, noteSj, noteCn: '본문',
    trnsmiterNm: '김관리', crtDt: '2026-12-11T09:00:00', openYn: 'Y',
  }],
  total: 45,
  page,
  size: 20,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function renderHub() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <NoteHubClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '받은 쪽지 목록' });

describe('쪽지함 — 같은 쪽지함 안에서 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUnreadReceivedCount.mockResolvedValue(0);
  });

  it('받은 쪽지함의 다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<Note>>();
    mocks.getReceivedNotes.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 쪽지')) : nextPage.promise
    ));
    renderHub();
    expect(await screen.findByText('첫 쪽 쪽지')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 쪽지')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 쪽지'));
    expect(await screen.findByText('둘째 쪽 쪽지')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
