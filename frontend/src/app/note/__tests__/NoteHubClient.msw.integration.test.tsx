import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '@/mocks/server';
import { contractJson } from '@/test-utils/contract-response';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import {
  deleteNoteOperation,
  getNoteOperation,
  getReceivedNotesOperation,
  getSentNotesOperation,
  getUnreadReceivedCountOperation,
} from '@/types/generated-operations';

vi.mock('next/dynamic', () => ({
  default: () => function MockModal({ isOpen, title, footer, children }: React.PropsWithChildren<{ isOpen?: boolean; title?: string; footer?: React.ReactNode }>) {
    return isOpen ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null;
  },
}));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => null }));
vi.mock('@/app/components/ui/recipient-department-source', () => ({
  useRecipientDepartmentSource: () => ({ departments: [], loading: false }),
}));

const auth = vi.hoisted(() => ({ permissions: ['NOTE_READ', 'NOTE_SEND', 'NOTE_DELETE'] as string[] }));
vi.mock('@/contexts/AuthContext', () => {
  const hook = () => ({ user: { esntlId: 'USER_ME', permissions: auth.permissions, authorizationVersion: 'v1' } });
  return { useAuth: hook, useOptionalAuth: hook };
});

import NoteHubClient from '../NoteHubClient';
import { NoteCollaborationTab } from '../NoteCollaborationTab';
import { noteListTabKey } from '../note-query-keys';

function renderHub() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NoteHubClient />
    </QueryClientProvider>,
  );
}

describe('NoteHubClient MSW integration (real NoteService HTTP path)', () => {
  it('새로고침 중 상세를 열어도 목록의 변경분과 읽음 상태를 함께 받는다', async () => {
    const client = createAppQueryClient();
    const row = { noteSn: 11, noteRcptnSn: 201, noteSndngSn: 101, noteSj: '계속 볼 쪽지', crtDt: '2026-11-20T09:00:00' };
    const removed = { ...row, noteSn: 12, noteRcptnSn: 202, noteSj: '다른 창에서 지운 쪽지', openYn: 'Y' };
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    let requests = 0;
    let opened = false;
    server.use(
      http.get('*/api/v1/notes/received', async () => {
        const list = [...(opened ? [] : [removed]), { ...row, openYn: opened ? 'Y' : 'N' }];
        if (++requests === 2) await delayed;
        return contractJson(getReceivedNotesOperation, { list, total: list.length, page: 1, size: 20, totalPage: 1 });
      }),
      http.get('*/api/v1/notes/received/unread-count', () => contractJson(getUnreadReceivedCountOperation, opened ? 0 : 1)),
      http.get('*/api/v1/notes/11', () => {
        opened = true;
        return contractJson(getNoteOperation, { ...row, noteCn: '상세 본문', openYn: 'Y' });
      }),
    );
    render(<QueryClientProvider client={client}><NoteHubClient /></QueryClientProvider>);
    await screen.findByText('다른 창에서 지운 쪽지');
    const retainedRow = screen.getByText('계속 볼 쪽지').closest('tr');
    expect(retainedRow).toBeInTheDocument();
    void client.invalidateQueries({ queryKey: noteListTabKey('received') });
    await waitFor(() => expect(requests).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: '계속 볼 쪽지 쪽지 열기' }));
    await screen.findByText('상세 본문');
    release();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByText('다른 창에서 지운 쪽지')).toBeNull());
    expect(await screen.findByText('읽음')).toBeInTheDocument();
    expect(screen.getByText('계속 볼 쪽지').closest('tr')).toBe(retainedRow);
  });

  it('협업 허브에서 본 쪽지를 쪽지함에서 읽고 지우면 돌아와도 예전 상태가 보이지 않는다', async () => {
    const client = createAppQueryClient();
    const row = { noteSn: 11, noteRcptnSn: 201, noteSndngSn: 101, noteSj: '협업 안내', crtDt: '2026-11-20T09:00:00' };
    let opened = false;
    let deleted = false;
    server.use(
      http.get('*/api/v1/notes/received', ({ request }) => contractJson(getReceivedNotesOperation, {
        list: deleted ? [] : [{ ...row, openYn: opened ? 'Y' : 'N' }],
        total: deleted ? 0 : 1, page: 1, size: Number(new URL(request.url).searchParams.get('size')), totalPage: deleted ? 0 : 1,
      })),
      http.get('*/api/v1/notes/received/unread-count', () => contractJson(getUnreadReceivedCountOperation, opened ? 0 : 1)),
      http.get('*/api/v1/notes/11', () => {
        opened = true;
        return contractJson(getNoteOperation, { ...row, noteCn: '상세 본문', openYn: 'Y' });
      }),
      http.delete('*/api/v1/notes/relations/201', () => {
        deleted = true;
        return contractJson(deleteNoteOperation);
      }),
    );
    const view = (child: React.ReactNode) => <QueryClientProvider client={client}>{child}</QueryClientProvider>;
    const { rerender } = render(view(<NoteCollaborationTab />));
    await screen.findByText('협업 안내');
    expect(screen.getByText('읽지 않음')).toBeInTheDocument();
    rerender(view(<NoteHubClient />));
    fireEvent.click(await screen.findByRole('button', { name: '협업 안내 쪽지 열기' }));
    await screen.findByText('상세 본문');
    rerender(view(<NoteCollaborationTab />));
    expect(screen.getByText('협업 안내')).toBeInTheDocument();
    expect(screen.queryByText('읽지 않음')).toBeNull();
    rerender(view(<NoteHubClient />));
    fireEvent.click(await screen.findByRole('button', { name: '협업 안내 삭제' }));
    await waitFor(() => expect(deleted && !client.isFetching()).toBe(true));
    rerender(view(<NoteCollaborationTab />));
    expect(screen.queryByText('협업 안내')).toBeNull();
  });

  it('fetches received notes, switches to sent tab, views detail, and deletes through MSW', async () => {
    const received = [
      {
        noteSn: 11,
        noteSndngSn: 101,
        noteRcptnSn: 201,
        noteSj: '월간 점검 요청',
        noteCn: '서버 로그 점검 바랍니다.',
        trnsmiterNm: '김관리',
        crtDt: '2026-11-20T09:00:00',
        openYn: 'N',
      },
    ];
    let opened = false;
    let deletedRelationSn: string | null = null;

    server.use(
      http.get('*/api/v1/notes/received', () => contractJson(getReceivedNotesOperation, {
        list: deletedRelationSn === '201'
          ? []
          : [{ ...received[0], openYn: opened ? 'Y' : 'N' }],
        total: deletedRelationSn === '201' ? 0 : 1,
        page: 1,
        size: 20,
        totalPage: deletedRelationSn === '201' ? 0 : 1,
      })),
      http.get('*/api/v1/notes/received/unread-count', () => contractJson(getUnreadReceivedCountOperation,
        deletedRelationSn === '201' || opened ? 0 : 1)),
      http.get('*/api/v1/notes/sent', () => contractJson(getSentNotesOperation, {
        list: [
          {
            noteSn: 22,
            noteSndngSn: 302,
            noteSj: '보낸 안내',
            noteCn: '공지 확인 부탁드립니다.',
            crtDt: '2026-11-21T10:00:00',
            recipients: [{ noteRcptnSn: 401, rcverId: 'USER_LEE', rcverNm: '이담당', recptnSe: 'RECEIPT01', openYn: 'Y' }],
          },
        ],
        total: 1,
        page: 1,
        size: 20,
        totalPage: 1,
      })),
      http.get('*/api/v1/notes/11', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('type')).toBe('received');
        expect(url.searchParams.get('relationSn')).toBe('201');
        opened = true;
        return contractJson(getNoteOperation, {
          noteSn: 11,
          noteRcptnSn: 201,
          noteSj: '월간 점검 요청',
          noteCn: '서버 로그 점검 바랍니다.',
          dsptchUserId: 'USR_ADMIN',
          trnsmiterNm: '김관리',
          crtDt: '2026-11-20T09:00:00',
          openYn: 'Y',
        });
      }),
      http.delete('*/api/v1/notes/relations/:relationSn', ({ params, request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('type')).toBe('received');
        deletedRelationSn = String(params.relationSn);
        return contractJson(deleteNoteOperation);
      }),
    );

    renderHub();

    expect(await screen.findByText('월간 점검 요청')).toBeInTheDocument();
    expect(await screen.findByText('읽지 않음 1건')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /월간 점검 요청 쪽지 열기/ }));
    const dialog = await screen.findByRole('dialog', { name: '쪽지 상세 정보' });
    expect(await within(dialog).findByText('서버 로그 점검 바랍니다.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByText('읽지 않음 1건')).toBeNull());

    fireEvent.click(screen.getByRole('tab', { name: /보낸 쪽지함/ }));
    expect(await screen.findByText('보낸 안내')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /받은 쪽지함/ }));
    expect(await screen.findByText('월간 점검 요청')).toBeInTheDocument();
    expect(await screen.findByText('읽음')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /월간 점검 요청 삭제/ }));
    await waitFor(() => expect(deletedRelationSn).toBe('201'));
    await waitFor(() => expect(screen.queryByText('월간 점검 요청')).toBeNull());
  });

  it('NOTE_DELETE 권한이 없으면 삭제 버튼을 숨기고 삭제 API 를 호출하지 않는다', async () => {
    auth.permissions = ['NOTE_READ'];
    let deleteCalled = false;
    server.use(
      http.get('*/api/v1/notes/received', () => contractJson(getReceivedNotesOperation, {
        list: [{
          noteSn: 11, noteSndngSn: 101, noteRcptnSn: 201, noteSj: '열람 전용 쪽지',
          noteCn: '본문', trnsmiterNm: '김관리', crtDt: '2026-11-20T09:00:00', openYn: 'Y',
        }],
        total: 1, page: 1, size: 20, totalPage: 1,
      })),
      http.get('*/api/v1/notes/received/unread-count', () => contractJson(getUnreadReceivedCountOperation, 0)),
      http.delete('*/api/v1/notes/relations/:relationSn', () => {
        deleteCalled = true;
        return contractJson(deleteNoteOperation);
      }),
    );

    try {
      renderHub();
      expect(await screen.findByText('열람 전용 쪽지')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /열람 전용 쪽지 삭제/ })).toBeNull();
      expect(deleteCalled).toBe(false);
    } finally {
      auth.permissions = ['NOTE_READ', 'NOTE_SEND', 'NOTE_DELETE'];
    }
  });

  it('지운 쪽지는 목록을 다시 읽어 오기 전에 바로 빠지고, 삭제 전에 보낸 조회가 늦게 와도 되살아나지 않는다', async () => {
    const row = (noteSn: number, noteRcptnSn: number, noteSj: string) => ({
      noteSn, noteSndngSn: noteSn * 10, noteRcptnSn, noteSj, noteCn: '본문', trnsmiterNm: '김관리', crtDt: '2026-11-20T09:00:00', openYn: 'Y',
    });
    const both = [row(11, 201, '지울 쪽지'), row(12, 202, '남길 쪽지')];
    const gate = () => { let release: () => void = () => {}; const wait = new Promise<void>((resolve) => { release = resolve; }); return { wait, release }; };
    const staleRead = gate(); // 삭제 전에 보낸 새 검색어의 첫 조회 — 지운 행이 아직 들어 있다
    const freshRead = gate(); // 삭제 뒤의 조회
    let receivedCalls = 0;
    server.use(
      http.get('*/api/v1/notes/received', async () => {
        receivedCalls += 1;
        const call = receivedCalls;
        if (call === 2) await staleRead.wait;
        if (call >= 3) await freshRead.wait;
        const list = call >= 3 ? [both[1]] : both;
        return contractJson(getReceivedNotesOperation, { list, total: list.length, page: 1, size: 20, totalPage: 1 });
      }),
      http.get('*/api/v1/notes/received/unread-count', () => contractJson(getUnreadReceivedCountOperation, 0)),
      http.delete('*/api/v1/notes/relations/:relationSn', () => contractJson(deleteNoteOperation)),
    );

    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <NoteHubClient />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('지울 쪽지')).toBeInTheDocument();
    // 새 검색어의 첫 조회가 오는 동안 이전 목록이 자리표시로 남는다 — 그 행을 지운다.
    fireEvent.change(screen.getByLabelText('제목·내용'), { target: { value: '쪽지' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(receivedCalls).toBe(2));

    fireEvent.click(screen.getByRole('button', { name: /지울 쪽지 삭제/ }));
    await waitFor(() => expect(receivedCalls).toBe(3));
    expect(screen.queryByText('지울 쪽지')).toBeNull();
    expect(screen.getByText('남길 쪽지')).toBeInTheDocument();

    staleRead.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('지울 쪽지')).toBeNull();
    freshRead.release();
    await waitFor(() => expect(screen.getByText('남길 쪽지')).toBeInTheDocument());
    expect(screen.queryByText('지울 쪽지')).toBeNull();
  });

  it('다시 읽는 동안 이미 보인 목록을 비우지 않고, 처음 여는 다른 쪽지함에는 이 쪽지함의 행을 보이지 않는다', async () => {
    const page = (list: unknown[]) => ({ list, total: list.length, page: 1, size: 20, totalPage: list.length ? 1 : 0 });
    const gate = () => { let release: () => void = () => {}; const wait = new Promise<void>((resolve) => { release = resolve; }); return { wait, release }; };
    const receivedAgain = gate();
    const sentFirst = gate();
    const releaseReceived = receivedAgain.release;
    const releaseSent = sentFirst.release;
    let receivedCalls = 0;
    server.use(
      http.get('*/api/v1/notes/received', async () => {
        receivedCalls += 1;
        if (receivedCalls >= 2) await receivedAgain.wait;
        return contractJson(getReceivedNotesOperation, page([{
          noteSn: 11, noteSndngSn: 101, noteRcptnSn: 201, noteSj: '월간 점검 요청', noteCn: '본문',
          trnsmiterNm: '김관리', crtDt: '2026-11-20T09:00:00', openYn: 'N',
        }]));
      }),
      http.get('*/api/v1/notes/received/unread-count', () => contractJson(getUnreadReceivedCountOperation, 1)),
      http.get('*/api/v1/notes/sent', async () => {
        await sentFirst.wait;
        return contractJson(getSentNotesOperation, page([{
          noteSn: 22, noteSndngSn: 302, noteSj: '보낸 안내', noteCn: '본문', crtDt: '2026-11-21T10:00:00',
          recipients: [{ noteRcptnSn: 401, rcverId: 'USER_LEE', rcverNm: '이담당', recptnSe: 'RECEIPT01', openYn: 'Y' }],
        }]));
      }),
    );

    const client = createAppQueryClient();
    render(
      <QueryClientProvider client={client}>
        <NoteHubClient />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('월간 점검 요청')).toBeInTheDocument();

    // 처음 여는 보낸 쪽지함이 오는 동안 받은 쪽지함의 행을 그 이름 아래에 보이지 않는다.
    fireEvent.click(screen.getByRole('tab', { name: /보낸 쪽지함/ }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /보낸 쪽지함/ })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.queryByText('월간 점검 요청')).toBeNull();
    releaseSent();
    expect(await screen.findByText('보낸 안내')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /받은 쪽지함/ }));
    expect(await screen.findByText('월간 점검 요청')).toBeInTheDocument();

    // 읽음·삭제 뒤처럼 목록을 다시 읽는 동안 표를 비우지 않는다.
    act(() => { void client.invalidateQueries({ queryKey: ['notes', 'list'] }); });
    await waitFor(() => expect(receivedCalls).toBe(2));
    expect(screen.getByText('월간 점검 요청')).toBeInTheDocument();
    releaseReceived();
    await waitFor(() => expect(screen.getByText('월간 점검 요청')).toBeInTheDocument());
  });
});
